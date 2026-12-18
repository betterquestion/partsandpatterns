import type { Entity } from "../ecs/index.ts";
import { Mat4 } from "../math/index.ts";
import type { ExtractedCamera, ExtractedMeshDraw } from "./gpu.ts";

interface Sample {
  readonly viewProjection: Mat4,
  readonly rasterViewProjection: Mat4,
  readonly jitterX: number,
  readonly jitterY: number,
  readonly elapsed: number,
  readonly exposure: number,
  readonly index: number
}

export interface TemporalFrame {
  readonly debugView: "off" | "depth" | "motion" | "reactive",
  readonly width: number,
  readonly height: number,
  readonly outputWidth: number,
  readonly outputHeight: number,
  readonly current: Sample,
  readonly previous?: Sample,
  previousModel(draw: ExtractedMeshDraw): Mat4 | undefined,
  previousUniforms(draw: ExtractedMeshDraw): Uint8Array | undefined,
  previousSkin(draw: ExtractedMeshDraw): Float32Array | undefined
}

interface ModelRecord {
  mesh: number,
  matrix: Mat4,
  skin?: Float32Array,
  skinBuffer?: Float32Array,
  shader?: number,
  instances: number,
  motion?: number | "rigid" | "off",
  uniforms?: Uint8Array,
  uniformBuffer?: Uint8Array
}

interface History {
  sample: Sample,
  models: Map<Entity, ModelRecord>,
  target: number | undefined,
  outputWidth: number,
  outputHeight: number,
  scale: number,
  jitterScale: number,
  sequenceLength: number,
  reset: number,
  orthographic: boolean
}

function halton(index: number, base: number) {
  let value = 0;
  for(let weight = 1 / base; index > 0; weight /= base) {
    value += index % base * weight;
    index = Math.floor(index / base);
  }
  return value - 0.5;
}

// Translate in clip space by a multiple of w for both projection types.
function jittered(matrix: Mat4, x: number, y: number) {
  const result = matrix.clone();
  const m = result.data;
  for(let i = 0; i < 16; i += 4) {
    m[i] = m[i]! + x * m[i + 3]!;
    m[i + 1] = m[i + 1]! + y * m[i + 3]!;
  }
  return result;
}

export class TemporalHistory {
  private frames = new Map<Entity, History>();
  private pending = new Map<Entity, History>();
  private previous = new Map<Entity, History>();
  private recordPool: ModelRecord[] = [];
  private mapPool: Array<Map<Entity, ModelRecord>> = [];

  private recycleHistory(map: Map<Entity, History>) {
    for(const history of map.values()) {
      for(const record of history.models.values()) {
        record.skin = undefined;
        record.uniforms = undefined;
        record.shader = undefined;
        record.motion = undefined;
        this.recordPool.push(record);
      }
      history.models.clear();
      this.mapPool.push(history.models);
    }
    map.clear();
  }

  private allocRecord(draw: ExtractedMeshDraw): ModelRecord {
    const record = this.recordPool.pop() ?? {
      mesh: 0,
      matrix: Mat4.identity(),
      instances: 1
    };
    const custom = draw.material.custom;
    const data = custom?.uniforms;
    record.shader = custom?.shader;
    record.motion = typeof custom?.motion === "object" ? custom.motion.shader : custom?.motion;
    record.instances = custom?.instanceCount ?? 1;
    record.mesh = draw.meshHandle;
    record.matrix.data.set(draw.modelMatrix.data);

    if(typeof custom?.motion === "object" && data) {
      const length = data.byteLength;
      if(!record.uniformBuffer || record.uniformBuffer.byteLength < length) {
        record.uniformBuffer = new Uint8Array(length);
      }
      record.uniformBuffer.set(new Uint8Array(data.buffer, data.byteOffset, length));
      record.uniforms = record.uniformBuffer.subarray(0, length);
    } else {
      record.uniforms = undefined;
    }

    // Animation updates the same palette in place before the next extraction.
    const skin = draw.skinMatrices;
    if(skin) {
      if(!record.skinBuffer || record.skinBuffer.length < skin.length) {
        record.skinBuffer = new Float32Array(skin.length);
      }
      record.skinBuffer.set(skin);
      record.skin = record.skinBuffer.subarray(0, skin.length);
    } else {
      record.skin = undefined;
    }
    return record;
  }

  capture(
    entity: Entity,
    cam: ExtractedCamera,
    settings: { debugView: TemporalFrame["debugView"], jitterScale: number, sequenceLength: number, reset: number },
    outputWidth: number,
    outputHeight: number,
    opaque: ExtractedMeshDraw[],
    transparent: ExtractedMeshDraw[],
    elapsed: number
  ): TemporalFrame {
    const scale = !cam.target && cam.renderScale && cam.renderScale > 0 && cam.renderScale <= 1 ? cam.renderScale : 1;
    const width = Math.max(1, Math.round(outputWidth * scale));
    const height = Math.max(1, Math.round(outputHeight * scale));
    const jitterScale = Number.isFinite(settings.jitterScale) ? Math.max(0, settings.jitterScale) : 0;
    const sequenceLength = Math.max(1, settings.sequenceLength);
    const orthographic = cam.orthoScale !== undefined;
    const last = this.frames.get(entity);
    const prior = last && last.target === cam.target && last.scale === scale &&
      last.outputWidth === outputWidth && last.outputHeight === outputHeight &&
      last.orthographic === orthographic && last.reset === settings.reset &&
      last.sequenceLength === sequenceLength && last.jitterScale === jitterScale ? last : undefined;
    const index = prior ? (prior.sample.index + 1) % sequenceLength : 0;
    const jitterX = halton(index + 1, 2) * jitterScale;
    const jitterY = halton(index + 1, 3) * jitterScale;
    const viewProjection = cam.viewProjectionMatrix;
    const current = {
      index,
      elapsed,
      jitterX,
      jitterY,
      viewProjection,
      exposure: cam.colorGrading?.exposure ?? 1,
      rasterViewProjection: jitterScale ? jittered(viewProjection, 2 * jitterX / width, -2 * jitterY / height) : viewProjection
    };

    // Draw records are pooled and sorted independently for every camera.
    const models = this.mapPool.pop() ?? new Map<Entity, ModelRecord>();
    for(let i = 0; i < opaque.length; i++) {
      const draw = opaque[i]!;
      if(draw.entity !== undefined) models.set(draw.entity, this.allocRecord(draw));
    }
    // Transparent draws only need motion history when backed by a custom motion shader.
    for(let i = 0; i < transparent.length; i++) {
      const draw = transparent[i]!;
      if(draw.entity !== undefined && draw.material.custom?.motion) {
        models.set(draw.entity, this.allocRecord(draw));
      }
    }
    function previousDraw(draw: ExtractedMeshDraw) {
      const model = draw.entity === undefined ? undefined : prior?.models.get(draw.entity);
      if(model?.mesh !== draw.meshHandle || model.skin?.length !== draw.skinMatrices?.length) return undefined;
      const custom = draw.material.custom;
      const motion = typeof custom?.motion === "object" ? custom.motion.shader : custom?.motion;
      if(model.motion !== motion || model.shader !== custom?.shader || model.instances !== (custom?.instanceCount ?? 1)) return undefined;
      return model;
    }
    this.pending.set(entity, {
      sample: current,
      models,
      target: cam.target,
      outputWidth,
      outputHeight,
      scale,
      jitterScale,
      sequenceLength,
      reset: settings.reset,
      orthographic
    });
    return {
      debugView: settings.debugView,
      width,
      height,
      outputWidth,
      outputHeight,
      current,
      previous: prior?.sample,
      previousModel(draw) {
        return previousDraw(draw)?.matrix;
      },
      previousUniforms(draw) {
        return previousDraw(draw)?.uniforms;
      },
      previousSkin(draw) {
        return previousDraw(draw)?.skin;
      }
    };
  }

  finishFrame(submitted: boolean) {
    this.recycleHistory(this.previous);
    if(!submitted) {
      this.recycleHistory(this.pending);
      this.recycleHistory(this.frames);
      return;
    }
    const recycled = this.previous;
    this.previous = this.frames;
    this.frames = this.pending;
    this.pending = recycled;
  }
}

// WGSL material block for a companion vertex shader. Each material snapshot
// starts on a vec4 boundary, including when the source is a typed array slice.
export function motionUniforms(frame: TemporalFrame, draw: ExtractedMeshDraw, previousModel: Mat4) {
  if(!frame.previous) return undefined;
  const current = draw.material.custom?.uniforms;
  const previous = frame.previousUniforms(draw);
  const length = current?.byteLength ?? 0;
  if(length !== (previous?.byteLength ?? 0)) return undefined;
  const stride = Math.ceil(length / 16) * 16;
  if(208 + stride * 2 > 4096) throw new RangeError("Custom motion uniforms exceed 4096 bytes");
  const bytes = new Uint8Array(208 + stride * 2);
  const floats = new Float32Array(bytes.buffer);
  floats.set(frame.current.viewProjection.data);
  floats.set(frame.previous.viewProjection.data, 16);
  floats.set(previousModel.data, 32);
  floats.set([frame.current.elapsed, frame.previous.elapsed, frame.width, frame.height], 48);
  if(current && previous) {
    bytes.set(new Uint8Array(current.buffer, current.byteOffset, length), 208);
    bytes.set(previous, 208 + stride);
  }
  return bytes;
}
