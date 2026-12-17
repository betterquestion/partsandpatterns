import type { Entity } from "../ecs/index.ts";
import type { Mat4 } from "../math/index.ts";
import type { ExtractedCamera, ExtractedMeshDraw } from "./gpu.ts";

interface Sample {
  readonly viewProjection: Mat4,
  readonly rasterViewProjection: Mat4,
  readonly jitterX: number,
  readonly jitterY: number,
  readonly exposure: number,
  readonly index: number
}

export interface TemporalFrame {
  readonly debugView: "off" | "depth" | "motion",
  readonly width: number,
  readonly height: number,
  readonly outputWidth: number,
  readonly outputHeight: number,
  readonly current: Sample,
  readonly previous?: Sample,
  previousModel(draw: ExtractedMeshDraw): Mat4 | undefined,
  previousSkin(draw: ExtractedMeshDraw): Float32Array | undefined
}

interface History {
  sample: Sample,
  models: Map<Entity, { mesh: number, matrix: Mat4, skin?: Float32Array }>,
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

  capture(
    entity: Entity,
    cam: ExtractedCamera,
    settings: { debugView: TemporalFrame["debugView"], jitterScale: number, sequenceLength: number, reset: number },
    outputWidth: number,
    outputHeight: number,
    opaque: ExtractedMeshDraw[],
    transparent: ExtractedMeshDraw[]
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
      jitterX,
      jitterY,
      viewProjection,
      exposure: cam.colorGrading?.exposure ?? 1,
      rasterViewProjection: jitterScale ? jittered(viewProjection, 2 * jitterX / width, -2 * jitterY / height) : viewProjection
    };

    // Draw records are pooled and sorted independently for every camera.
    const models: History["models"] = new Map();
    for(const draws of [opaque, transparent]) {
      for(const draw of draws) {
        if(draw.entity === undefined) continue;
        models.set(draw.entity, {
          mesh: draw.meshHandle,
          matrix: draw.modelMatrix.clone(),
          // Animation updates the same palette in place before the next extraction.
          skin: draw.skinMatrices?.slice()
        });
      }
    }
    function previousDraw(draw: ExtractedMeshDraw) {
      const model = draw.entity === undefined ? undefined : prior?.models.get(draw.entity);
      if(model?.mesh !== draw.meshHandle || model.skin?.length !== draw.skinMatrices?.length) return undefined;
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
      previousSkin(draw) {
        return previousDraw(draw)?.skin;
      }
    };
  }

  finishFrame(submitted: boolean) {
    this.frames.clear();
    if(!submitted) this.pending.clear();
    [this.frames, this.pending] = [this.pending, this.frames];
  }
}
