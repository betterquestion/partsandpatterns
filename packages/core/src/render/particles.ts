import {
  bool,
  color,
  Component,
  defineResource,
  f32,
  handle,
  i32,
  managed,
  vec3,
  vec4,
  type Entity,
  type Handle
} from "../ecs/index.ts";
import { Color, Mat4, Vec2, Vec4 } from "../math/index.ts";
import { GlobalTransform, Transform } from "../transform/index.ts";
import { Visibility } from "./components.ts";
import {
  GPU_DRAW_FLAG_ADDITIVE,
  GPU_DRAW_FLAG_ALPHA_BLEND,
  GPU_DRAW_FLAG_DOUBLE_SIDED,
  type ExtractedCamera,
  type ExtractedSpriteDraw
} from "./gpu.ts";
import type { TextureData } from "./mesh.ts";

export type ParticleSpaceMode = "2d" | "3d";
export type ParticleSimulationSpace = "world" | "local";
export type ParticleBillboardMode = "camera" | "y-axis" | "none";

export interface ParticleKeyframe<T> {
  /** Normalized lifetime in [0, 1]. */
  readonly t: number,
  readonly value: T
}

export interface ParticleBurst {
  readonly time: number,
  readonly count: number,
  readonly cycles?: number,
  readonly interval?: number
}

export type ParticleEmissionShape =
  | { readonly kind: "point" }
  | { readonly kind: "circle", readonly radius: number, readonly surfaceOnly?: boolean }
  | { readonly kind: "sphere", readonly radius: number, readonly surfaceOnly?: boolean }
  | { readonly kind: "box", readonly halfExtents: readonly [number, number, number] }
  | { readonly kind: "cone", readonly angle: number, readonly radius?: number };

export interface ParticleStatsData {
  activeEmitters: number,
  activeParticles: number
}

export const ParticleStats = defineResource<ParticleStatsData>("ParticleStats", () => ({
  activeEmitters: 0,
  activeParticles: 0
}));
export type ParticleStats = Readonly<ParticleStatsData>;

export const ParticleEmitter = Component.Struct(
  "ParticleEmitter",
  {
    mode: managed<ParticleSpaceMode>(() => "3d"),
    simulationSpace: managed<ParticleSimulationSpace>(() => "world"),
    billboard: managed<ParticleBillboardMode>(() => "camera"),
    blend: managed<"alpha" | "additive">(() => "alpha"),
    playing: bool(true),
    loop: bool(true),
    duration: f32(5),
    maxParticles: i32(256),
    rate: f32(20),
    bursts: managed<readonly ParticleBurst[]>(() => []),
    pendingBurst: i32(0),
    lifetimeMin: f32(0.5),
    lifetimeMax: f32(1.5),
    speedMin: f32(1),
    speedMax: f32(3),
    sizeMin: f32(0.2),
    sizeMax: f32(0.4),
    rotationMin: f32(0),
    rotationMax: f32(0),
    angularVelocityMin: f32(0),
    angularVelocityMax: f32(0),
    shape: managed<ParticleEmissionShape>(() => ({ kind: "point" })),
    gravity: vec3(0, -9.8, 0),
    drag: f32(0),
    startColor: color(1, 1, 1, 1),
    endColor: color(1, 1, 1, 0),
    colorOverLifetime: managed<ReadonlyArray<ParticleKeyframe<Color>> | null>(() => null),
    sizeOverLifetime: managed<ReadonlyArray<ParticleKeyframe<number>> | null>(() => null),
    texture: handle<TextureData>(),
    uvRect: vec4(0, 0, 1, 1),
    seed: i32(0)
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

/** Evaluates a sorted keyframe curve of numbers at normalized time t in [0, 1]. */
export function sampleNumberCurve(
  keys: ReadonlyArray<ParticleKeyframe<number>> | null | undefined,
  t: number,
  fallback = 1
): number {
  if(!keys || keys.length === 0) return fallback;
  if(keys.length === 1 || t <= keys[0]!.t) return keys[0]!.value;
  const last = keys[keys.length - 1]!;
  if(t >= last.t) return last.value;
  for(let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if(t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      const u = span > 1e-6 ? (t - a.t) / span : 0;
      return a.value + (b.value - a.value) * u;
    }
  }
  return last.value;
}

/** Evaluates a sorted keyframe curve of colors at normalized time t in [0, 1]. */
export function sampleColorCurve(
  keys: ReadonlyArray<ParticleKeyframe<Color>> | null | undefined,
  t: number,
  startColor: Color,
  endColor: Color
): Color {
  if(!keys || keys.length === 0) {
    const u = Math.max(0, Math.min(1, t));
    return Color.linear(
      startColor.r + (endColor.r - startColor.r) * u,
      startColor.g + (endColor.g - startColor.g) * u,
      startColor.b + (endColor.b - startColor.b) * u,
      startColor.a + (endColor.a - startColor.a) * u
    );
  }
  if(keys.length === 1 || t <= keys[0]!.t) return keys[0]!.value;
  const last = keys[keys.length - 1]!;
  if(t >= last.t) return last.value;
  for(let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if(t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      const u = span > 1e-6 ? (t - a.t) / span : 0;
      return Color.linear(
        a.value.r + (b.value.r - a.value.r) * u,
        a.value.g + (b.value.g - a.value.g) * u,
        a.value.b + (b.value.b - a.value.b) * u,
        a.value.a + (b.value.a - a.value.a) * u
      );
    }
  }
  return last.value;
}

export interface ParticleEmitterSnapshot {
  readonly mode: ParticleSpaceMode,
  readonly simulationSpace: ParticleSimulationSpace,
  readonly billboard: ParticleBillboardMode,
  readonly blend?: "alpha" | "additive",
  readonly playing: boolean,
  readonly loop: boolean,
  readonly duration: number,
  readonly maxParticles: number,
  readonly rate: number,
  readonly bursts: readonly ParticleBurst[],
  readonly pendingBurst: number,
  readonly lifetimeMin: number,
  readonly lifetimeMax: number,
  readonly speedMin: number,
  readonly speedMax: number,
  readonly sizeMin: number,
  readonly sizeMax: number,
  readonly rotationMin: number,
  readonly rotationMax: number,
  readonly angularVelocityMin: number,
  readonly angularVelocityMax: number,
  readonly shape: ParticleEmissionShape,
  readonly gravityX: number,
  readonly gravityY: number,
  readonly gravityZ: number,
  readonly drag: number,
  readonly startColor: Color,
  readonly endColor: Color,
  readonly colorOverLifetime: ReadonlyArray<ParticleKeyframe<Color>> | null,
  readonly sizeOverLifetime: ReadonlyArray<ParticleKeyframe<number>> | null,
  readonly texture: Handle<TextureData>,
  readonly uvRect: Vec4,
  readonly seed: number,
  readonly worldMatrix: Mat4,
  readonly layers: number
}

const CENTER_ANCHOR = new Vec2(0.5, 0.5);

/** Struct-of-Arrays particle pool for a single ParticleEmitter entity. */
export class ParticlePool {
  capacity: number;
  count = 0;
  elapsed = 0;
  emitAccumulator = 0;
  rngState: number;
  burstFired: number[] = [];

  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  vz: Float32Array;
  age: Float32Array;
  lifetime: Float32Array;
  baseSize: Float32Array;
  rotation: Float32Array;
  angularVelocity: Float32Array;

  constructor(capacity: number, seed: number) {
    this.capacity = Math.max(1, capacity);
    this.rngState = (seed !== 0 ? seed : 0x9e3779b9) >>> 0;
    this.px = new Float32Array(this.capacity);
    this.py = new Float32Array(this.capacity);
    this.pz = new Float32Array(this.capacity);
    this.vx = new Float32Array(this.capacity);
    this.vy = new Float32Array(this.capacity);
    this.vz = new Float32Array(this.capacity);
    this.age = new Float32Array(this.capacity);
    this.lifetime = new Float32Array(this.capacity);
    this.baseSize = new Float32Array(this.capacity);
    this.rotation = new Float32Array(this.capacity);
    this.angularVelocity = new Float32Array(this.capacity);
  }

  ensureCapacity(nextCapacity: number): void {
    const cap = Math.max(1, Math.trunc(nextCapacity));
    if(cap === this.capacity) return;
    const keep = Math.min(this.count, cap);
    function resize(arr: Float32Array): Float32Array {
      const next = new Float32Array(cap);
      next.set(arr.subarray(0, keep));
      return next;
    }
    this.px = resize(this.px);
    this.py = resize(this.py);
    this.pz = resize(this.pz);
    this.vx = resize(this.vx);
    this.vy = resize(this.vy);
    this.vz = resize(this.vz);
    this.age = resize(this.age);
    this.lifetime = resize(this.lifetime);
    this.baseSize = resize(this.baseSize);
    this.rotation = resize(this.rotation);
    this.angularVelocity = resize(this.angularVelocity);
    this.capacity = cap;
    this.count = keep;
  }

  private rand(): number {
    // xorshift32
    let x = this.rngState || 0x9e3779b9;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState & 0x00ffffff) / 0x01000000;
  }

  private randRange(min: number, max: number): number {
    if(max <= min) return min;
    return min + this.rand() * (max - min);
  }

  private spawnOne(cfg: ParticleEmitterSnapshot): void {
    if(this.count >= this.capacity) return;
    const idx = this.count++;
    const is2D = cfg.mode === "2d";

    // Local emission offset & direction
    let ox = 0, oy = 0, oz = 0;
    let dx = 0, dy = 1, dz = 0;
    const shape = cfg.shape;

    if(shape.kind === "point") {
      if(is2D) {
        const theta = this.rand() * Math.PI * 2;
        dx = Math.cos(theta);
        dy = Math.sin(theta);
        dz = 0;
      } else {
        const theta = this.rand() * Math.PI * 2;
        const cosPhi = this.rand() * 2 - 1;
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        dx = sinPhi * Math.cos(theta);
        dy = cosPhi;
        dz = sinPhi * Math.sin(theta);
      }
    } else if(shape.kind === "circle") {
      const theta = this.rand() * Math.PI * 2;
      const r = shape.surfaceOnly ? shape.radius : shape.radius * Math.sqrt(this.rand());
      const cx = Math.cos(theta);
      const cy = Math.sin(theta);
      ox = cx * r;
      oy = cy * r;
      dx = cx;
      dy = cy;
      dz = 0;
    } else if(shape.kind === "sphere") {
      const theta = this.rand() * Math.PI * 2;
      const cosPhi = this.rand() * 2 - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      dx = sinPhi * Math.cos(theta);
      dy = cosPhi;
      dz = is2D ? 0 : sinPhi * Math.sin(theta);
      const r = shape.surfaceOnly ? shape.radius : shape.radius * Math.cbrt(this.rand());
      ox = dx * r;
      oy = dy * r;
      oz = dz * r;
    } else if(shape.kind === "box") {
      const [hx, hy, hz] = shape.halfExtents;
      ox = (this.rand() * 2 - 1) * hx;
      oy = (this.rand() * 2 - 1) * hy;
      oz = is2D ? 0 : (this.rand() * 2 - 1) * hz;
      dx = 0;
      dy = 1;
      dz = 0;
    } else if(shape.kind === "cone") {
      const maxAngle = Math.max(0, Math.min(Math.PI, shape.angle));
      const radius = shape.radius ?? 0;
      if(is2D) {
        const a = (this.rand() * 2 - 1) * maxAngle;
        dx = Math.sin(a);
        dy = Math.cos(a);
        dz = 0;
        ox = (this.rand() * 2 - 1) * radius;
      } else {
        const theta = this.rand() * Math.PI * 2;
        const cosMin = Math.cos(maxAngle);
        const cosPhi = cosMin + this.rand() * (1 - cosMin);
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        dx = sinPhi * Math.cos(theta);
        dy = cosPhi;
        dz = sinPhi * Math.sin(theta);
        if(radius > 0) {
          const rr = radius * Math.sqrt(this.rand());
          ox = Math.cos(theta) * rr;
          oz = Math.sin(theta) * rr;
        }
      }
    }

    const speed = this.randRange(cfg.speedMin, cfg.speedMax);
    let vx = dx * speed;
    let vy = dy * speed;
    let vz = is2D ? 0 : dz * speed;

    if(cfg.simulationSpace === "world") {
      const m = cfg.worldMatrix.data;
      const wx = m[0]! * ox + m[4]! * oy + m[8]! * oz + m[12]!;
      const wy = m[1]! * ox + m[5]! * oy + m[9]! * oz + m[13]!;
      const wz = m[2]! * ox + m[6]! * oy + m[10]! * oz + m[14]!;
      const wvx = m[0]! * vx + m[4]! * vy + m[8]! * vz;
      const wvy = m[1]! * vx + m[5]! * vy + m[9]! * vz;
      const wvz = m[2]! * vx + m[6]! * vy + m[10]! * vz;
      ox = wx;
      oy = wy;
      oz = wz;
      vx = wvx;
      vy = wvy;
      vz = is2D ? 0 : wvz;
    }

    this.px[idx] = ox;
    this.py[idx] = oy;
    this.pz[idx] = oz;
    this.vx[idx] = vx;
    this.vy[idx] = vy;
    this.vz[idx] = vz;
    this.age[idx] = 0;
    this.lifetime[idx] = Math.max(0.001, this.randRange(cfg.lifetimeMin, cfg.lifetimeMax));
    this.baseSize[idx] = Math.max(0.001, this.randRange(cfg.sizeMin, cfg.sizeMax));
    this.rotation[idx] = this.randRange(cfg.rotationMin, cfg.rotationMax);
    this.angularVelocity[idx] = this.randRange(cfg.angularVelocityMin, cfg.angularVelocityMax);
  }

  step(cfg: ParticleEmitterSnapshot, dt: number): void {
    if(dt <= 0) return;
    this.ensureCapacity(cfg.maxParticles);

    // 1. Advance existing particles and remove expired ones via swap-remove
    const dragFactor = cfg.drag > 0 ? Math.exp(-cfg.drag * dt) : 1;
    const gx = cfg.gravityX * dt;
    const gy = cfg.gravityY * dt;
    const gz = cfg.mode === "2d" ? 0 : cfg.gravityZ * dt;

    let i = 0;
    while(i < this.count) {
      const nextAge = this.age[i]! + dt;
      if(nextAge >= this.lifetime[i]!) {
        const last = --this.count;
        if(i < last) {
          this.px[i] = this.px[last]!;
          this.py[i] = this.py[last]!;
          this.pz[i] = this.pz[last]!;
          this.vx[i] = this.vx[last]!;
          this.vy[i] = this.vy[last]!;
          this.vz[i] = this.vz[last]!;
          this.age[i] = this.age[last]!;
          this.lifetime[i] = this.lifetime[last]!;
          this.baseSize[i] = this.baseSize[last]!;
          this.rotation[i] = this.rotation[last]!;
          this.angularVelocity[i] = this.angularVelocity[last]!;
        }
        continue;
      }
      this.age[i] = nextAge;
      const nvx = (this.vx[i]! + gx) * dragFactor;
      const nvy = (this.vy[i]! + gy) * dragFactor;
      const nvz = (this.vz[i]! + gz) * dragFactor;
      this.vx[i] = nvx;
      this.vy[i] = nvy;
      this.vz[i] = nvz;
      this.px[i] = this.px[i]! + nvx * dt;
      this.py[i] = this.py[i]! + nvy * dt;
      this.pz[i] = this.pz[i]! + nvz * dt;
      this.rotation[i] = this.rotation[i]! + this.angularVelocity[i]! * dt;
      i++;
    }

    // 2. Spawn new particles from pendingBurst, scheduled bursts, and continuous rate
    const pending = Math.max(0, Math.trunc(cfg.pendingBurst));
    for(let b = 0; b < pending; b++) {
      this.spawnOne(cfg);
    }

    if(!cfg.playing) return;

    const prevElapsed = this.elapsed;
    const dur = Math.max(0.001, cfg.duration);
    const nextElapsed = prevElapsed + dt;

    const canEmit = cfg.loop || prevElapsed < dur;
    if(canEmit) {
      const emitDt = cfg.loop ? dt : Math.max(0, Math.min(dur, nextElapsed) - prevElapsed);
      if(cfg.rate > 0 && emitDt > 0) {
        this.emitAccumulator += cfg.rate * emitDt;
        const toSpawn = Math.floor(this.emitAccumulator);
        this.emitAccumulator -= toSpawn;
        for(let s = 0; s < toSpawn; s++) {
          this.spawnOne(cfg);
        }
      }

      // Scheduled bursts
      if(cfg.bursts.length > 0) {
        if(this.burstFired.length !== cfg.bursts.length) {
          this.burstFired = Array.from({ length: cfg.bursts.length }, () => 0);
        }
        const cycleTime = cfg.loop ? (nextElapsed % dur) : nextElapsed;
        const looped = cfg.loop && Math.floor(nextElapsed / dur) > Math.floor(prevElapsed / dur);
        if(looped) this.burstFired.fill(0);

        for(let bi = 0; bi < cfg.bursts.length; bi++) {
          const burst = cfg.bursts[bi]!;
          const maxCycles = burst.cycles ?? 1;
          const interval = Math.max(0.001, burst.interval ?? 0.1);
          let fired = this.burstFired[bi]!;
          while(fired < maxCycles && cycleTime >= burst.time + fired * interval) {
            const c = Math.max(0, Math.trunc(burst.count));
            for(let k = 0; k < c; k++) this.spawnOne(cfg);
            fired++;
          }
          this.burstFired[bi] = fired;
        }
      }
    }

    this.elapsed = nextElapsed;
  }

  /**
   * Emits particle quads as ExtractedSpriteDraw entries oriented for the given camera
   * (or XY-aligned when camera is null / 2D / billboard === "none").
   */
  extractDraws(
    cfg: ParticleEmitterSnapshot,
    camera: ExtractedCamera | null,
    out: ExtractedSpriteDraw[]
  ): void {
    if(this.count === 0) return;

    // Extract camera right/up/forward basis from viewMatrix (inverse rotation is upper-left transpose)
    let rx = 1, ry = 0, rz = 0;
    let ux = 0, uy = 1, uz = 0;
    let fx = 0, fy = 0, fz = 1;
    const useCameraBillboard = cfg.mode === "3d" && cfg.billboard === "camera" && camera !== null;
    const useYAxisBillboard = cfg.mode === "3d" && cfg.billboard === "y-axis" && camera !== null;

    if(useCameraBillboard && camera) {
      const vm = camera.viewMatrix.data;
      // Row 0 of viewMatrix = camera right in world space; Row 1 = camera up; Row 2 = camera +Z (toward viewer)
      rx = vm[0]!; ry = vm[4]!; rz = vm[8]!;
      ux = vm[1]!; uy = vm[5]!; uz = vm[9]!;
      fx = vm[2]!; fy = vm[6]!; fz = vm[10]!;
    }

    const isLocal = cfg.simulationSpace === "local";
    const wm = cfg.worldMatrix.data;

    for(let i = 0; i < this.count; i++) {
      const t = Math.max(0, Math.min(1, this.age[i]! / this.lifetime[i]!));
      const sizeScale = sampleNumberCurve(cfg.sizeOverLifetime, t, 1);
      const size = Math.max(0, this.baseSize[i]! * sizeScale);
      if(size <= 1e-5) continue;

      const col = sampleColorCurve(cfg.colorOverLifetime, t, cfg.startColor, cfg.endColor);
      if(col.a <= 1e-4) continue;

      let px = this.px[i]!;
      let py = this.py[i]!;
      let pz = this.pz[i]!;
      if(isLocal) {
        const wx = wm[0]! * px + wm[4]! * py + wm[8]! * pz + wm[12]!;
        const wy = wm[1]! * px + wm[5]! * py + wm[9]! * pz + wm[13]!;
        const wz = wm[2]! * px + wm[6]! * py + wm[10]! * pz + wm[14]!;
        px = wx; py = wy; pz = wz;
      }

      const rot = this.rotation[i]!;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);

      let bRx = rx, bRy = ry, bRz = rz;
      let bUx = ux, bUy = uy, bUz = uz;
      let bFx = fx, bFy = fy, bFz = fz;

      if(useYAxisBillboard && camera) {
        let toCamX = camera.position.x - px;
        let toCamZ = camera.position.z - pz;
        const len = Math.hypot(toCamX, toCamZ);
        if(len > 1e-5) {
          toCamX /= len;
          toCamZ /= len;
        } else {
          toCamX = 0;
          toCamZ = 1;
        }
        bFx = toCamX; bFy = 0; bFz = toCamZ;
        bUx = 0; bUy = 1; bUz = 0;
        // right = up x forward = (toCamZ, 0, -toCamX)
        bRx = toCamZ; bRy = 0; bRz = -toCamX;
      }

      // Apply in-plane Z rotation around billboard normal
      const r0x = bRx * cosR + bUx * sinR;
      const r0y = bRy * cosR + bUy * sinR;
      const r0z = bRz * cosR + bUz * sinR;
      const u0x = -bRx * sinR + bUx * cosR;
      const u0y = -bRy * sinR + bUy * cosR;
      const u0z = -bRz * sinR + bUz * cosR;

      const mData = new Float32Array(16);
      mData[0] = r0x; mData[1] = r0y; mData[2] = r0z; mData[3] = 0;
      mData[4] = u0x; mData[5] = u0y; mData[6] = u0z; mData[7] = 0;
      mData[8] = bFx; mData[9] = bFy; mData[10] = bFz; mData[11] = 0;
      mData[12] = px; mData[13] = py; mData[14] = pz; mData[15] = 1;
      const mat = new Mat4(mData);

      out.push({
        textureHandle: cfg.texture,
        blend: cfg.blend,
        modelMatrix: mat,
        z: pz,
        color: col,
        width: size,
        height: size,
        anchor: CENTER_ANCHOR,
        uvRect: cfg.uvRect,
        flipX: false,
        flipY: false,
        layers: cfg.layers
      });
    }
  }

  /**
   * Appends particle quads directly into packed sprite buffers (24 floats + 2 uint32 meta + 1 sortKey per item),
   * matching `extractDraws` math and skipping particles with size <= 1e-5 or alpha <= 1e-4 without heap allocations.
   */
  extractPackedDraws(
    cfg: ParticleEmitterSnapshot,
    camera: ExtractedCamera,
    outOffset: number,
    outFloats: Float32Array,
    outMeta: Uint32Array,
    outSortKeys: Float32Array
  ): number {
    if(this.count === 0) return outOffset;

    const outCap = Math.min(
      Math.floor(outFloats.length / 24),
      Math.floor(outMeta.length / 2),
      outSortKeys.length
    );
    if(outOffset >= outCap) return outOffset;

    let rx = 1, ry = 0, rz = 0;
    let ux = 0, uy = 1, uz = 0;
    let fx = 0, fy = 0, fz = 1;
    const useCameraBillboard = cfg.mode === "3d" && cfg.billboard === "camera";
    const useYAxisBillboard = cfg.mode === "3d" && cfg.billboard === "y-axis";

    if(useCameraBillboard) {
      const vm = camera.viewMatrix.data;
      rx = vm[0]!; ry = vm[4]!; rz = vm[8]!;
      ux = vm[1]!; uy = vm[5]!; uz = vm[9]!;
      fx = vm[2]!; fy = vm[6]!; fz = vm[10]!;
    }

    const isLocal = cfg.simulationSpace === "local";
    const wm = cfg.worldMatrix.data;
    const is3d = camera.kind === "3d";
    const cpx = is3d ? camera.position.x : 0;
    const cpy = is3d ? camera.position.y : 0;
    const cpz = is3d ? camera.position.z : 0;
    const texHandle = (cfg.texture ?? 0) >>> 0;
    const drawFlags = GPU_DRAW_FLAG_DOUBLE_SIDED
      | GPU_DRAW_FLAG_ALPHA_BLEND
      | (cfg.blend === "additive" ? GPU_DRAW_FLAG_ADDITIVE : 0);
    const uvX = cfg.uvRect.x;
    const uvY = cfg.uvRect.y;
    const uvZ = cfg.uvRect.z;
    const uvW = cfg.uvRect.w;
    const colorKeys = cfg.colorOverLifetime;
    const hasColorKeys = colorKeys !== null && colorKeys.length > 0;
    const startColor = cfg.startColor;
    const endColor = cfg.endColor;
    const sizeKeys = cfg.sizeOverLifetime;

    let outIdx = outOffset;
    for(let i = 0; i < this.count; i++) {
      if(outIdx >= outCap) break;

      const t = Math.max(0, Math.min(1, this.age[i]! / this.lifetime[i]!));
      const sizeScale = sampleNumberCurve(sizeKeys, t, 1);
      const size = Math.max(0, this.baseSize[i]! * sizeScale);
      if(size <= 1e-5) continue;

      let cr: number, cg: number, cb: number, ca: number;
      if(!hasColorKeys) {
        cr = startColor.r + (endColor.r - startColor.r) * t;
        cg = startColor.g + (endColor.g - startColor.g) * t;
        cb = startColor.b + (endColor.b - startColor.b) * t;
        ca = startColor.a + (endColor.a - startColor.a) * t;
      } else if(colorKeys.length === 1 || t <= colorKeys[0]!.t) {
        const v = colorKeys[0]!.value;
        cr = v.r; cg = v.g; cb = v.b; ca = v.a;
      } else {
        const last = colorKeys[colorKeys.length - 1]!.value;
        if(t >= colorKeys[colorKeys.length - 1]!.t) {
          cr = last.r; cg = last.g; cb = last.b; ca = last.a;
        } else {
          cr = last.r; cg = last.g; cb = last.b; ca = last.a;
          for(let k = 0; k < colorKeys.length - 1; k++) {
            const a = colorKeys[k]!;
            const b = colorKeys[k + 1]!;
            if(t >= a.t && t <= b.t) {
              const span = b.t - a.t;
              const u = span > 1e-6 ? (t - a.t) / span : 0;
              cr = a.value.r + (b.value.r - a.value.r) * u;
              cg = a.value.g + (b.value.g - a.value.g) * u;
              cb = a.value.b + (b.value.b - a.value.b) * u;
              ca = a.value.a + (b.value.a - a.value.a) * u;
              break;
            }
          }
        }
      }
      if(ca <= 1e-4) continue;

      let px = this.px[i]!;
      let py = this.py[i]!;
      let pz = this.pz[i]!;
      if(isLocal) {
        const wx = wm[0]! * px + wm[4]! * py + wm[8]! * pz + wm[12]!;
        const wy = wm[1]! * px + wm[5]! * py + wm[9]! * pz + wm[13]!;
        const wz = wm[2]! * px + wm[6]! * py + wm[10]! * pz + wm[14]!;
        px = wx; py = wy; pz = wz;
      }

      const rot = this.rotation[i]!;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);

      let bRx = rx, bRy = ry, bRz = rz;
      let bUx = ux, bUy = uy, bUz = uz;
      let bFx = fx, bFy = fy, bFz = fz;

      if(useYAxisBillboard) {
        let toCamX = camera.position.x - px;
        let toCamZ = camera.position.z - pz;
        const len = Math.hypot(toCamX, toCamZ);
        if(len > 1e-5) {
          toCamX /= len;
          toCamZ /= len;
        } else {
          toCamX = 0;
          toCamZ = 1;
        }
        bFx = toCamX; bFy = 0; bFz = toCamZ;
        bUx = 0; bUy = 1; bUz = 0;
        bRx = toCamZ; bRy = 0; bRz = -toCamX;
      }

      const r0x = bRx * cosR + bUx * sinR;
      const r0y = bRy * cosR + bUy * sinR;
      const r0z = bRz * cosR + bUz * sinR;
      const u0x = -bRx * sinR + bUx * cosR;
      const u0y = -bRy * sinR + bUy * cosR;
      const u0z = -bRz * sinR + bUz * cosR;

      const fOff = outIdx * 24;
      outFloats[fOff] = r0x * size;
      outFloats[fOff + 1] = r0y * size;
      outFloats[fOff + 2] = r0z * size;
      outFloats[fOff + 3] = 0;
      outFloats[fOff + 4] = u0x * size;
      outFloats[fOff + 5] = u0y * size;
      outFloats[fOff + 6] = u0z * size;
      outFloats[fOff + 7] = 0;
      outFloats[fOff + 8] = bFx;
      outFloats[fOff + 9] = bFy;
      outFloats[fOff + 10] = bFz;
      outFloats[fOff + 11] = 0;
      outFloats[fOff + 12] = px;
      outFloats[fOff + 13] = py;
      outFloats[fOff + 14] = pz;
      outFloats[fOff + 15] = 1;
      outFloats[fOff + 16] = cr;
      outFloats[fOff + 17] = cg;
      outFloats[fOff + 18] = cb;
      outFloats[fOff + 19] = ca;
      outFloats[fOff + 20] = uvX;
      outFloats[fOff + 21] = uvY;
      outFloats[fOff + 22] = uvZ;
      outFloats[fOff + 23] = uvW;

      const mOff = outIdx * 2;
      outMeta[mOff] = texHandle;
      outMeta[mOff + 1] = drawFlags;

      if(is3d) {
        const dx = px - cpx;
        const dy = py - cpy;
        const dz = pz - cpz;
        outSortKeys[outIdx] = -(dx * dx + dy * dy + dz * dz);
      } else {
        outSortKeys[outIdx] = pz;
      }
      outIdx++;
    }

    return outIdx;
  }
}

export interface ParticleSimulationState {
  readonly pools: Map<Entity, ParticlePool>
}

/** White, straight-alpha mask so tint and opacity remain emitter-controlled. */
export function createParticleTexture(): TextureData {
  const size = 64;
  const pixels = new Uint8Array(size * size * 4).fill(255);
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const radius = Math.hypot(2 * x + 1 - size, 2 * y + 1 - size) / (size - 1);
      const t = Math.max(0, 1 - radius);
      pixels[(y * size + x) * 4 + 3] = Math.round(255 * t * t * (3 - 2 * t));
    }
  }
  return { width: size, height: size, pixels };
}
