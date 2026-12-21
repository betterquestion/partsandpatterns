import { skinRadius } from "./skinning.ts";
import type { Handle } from "../ecs/index.ts";
import type { Frustum } from "../math/index.ts";
import type { ExtractedCamera } from "./gpu.ts";
import type { MeshData } from "./mesh.ts";

export class SpriteScratch {
  planes = new Float32Array(24);
  camMode = new Float32Array(4);
  floats = new Float32Array(0);
  meta = new Uint32Array(0);
  sortKeys = new Float32Array(0);
  used = 0;

  reset(): void {
    this.used = 0;
  }

  prepareCamera(camera: ExtractedCamera, frustum: Frustum): void {
    let offset = 0;
    for(const plane of frustum.planes) {
      this.planes[offset++] = plane.normal.x;
      this.planes[offset++] = plane.normal.y;
      this.planes[offset++] = plane.normal.z;
      this.planes[offset++] = plane.distance;
    }
    this.camMode[0] = camera.kind === "3d" ? 1 : 0;
    this.camMode[1] = camera.position.x;
    this.camMode[2] = camera.position.y;
    this.camMode[3] = camera.position.z;
  }

  /** Ensures backing capacity for a pass of up to `maxCount` sprites and returns its base index. */
  ensurePass(maxCount: number): number {
    const base = this.used;
    const needed = base + maxCount;
    if(this.floats.length < needed * 24) {
      const cap = Math.max(needed, (this.floats.length / 24) * 2, 64);
      // Earlier camera passes hold subarrays pinned to the previous backing buffer.
      this.floats = new Float32Array(cap * 24);
      this.meta = new Uint32Array(cap * 2);
    }
    if(this.sortKeys.length < maxCount) {
      const cap = Math.max(maxCount, this.sortKeys.length * 2, 64);
      this.sortKeys = new Float32Array(cap);
    }
    return base;
  }

  commit(count: number): void {
    this.used += count;
  }
}

/**
 * Conservative frustum test for a transformed sprite quad centered using its anchor pivot.
 * Matches the native `extractSprites` culling math exactly.
 */
export function spriteIntersectsFrustum(
  matrices: ArrayLike<number>,
  mOff: number,
  w: number,
  h: number,
  ax: number,
  ay: number,
  planes: ArrayLike<number>,
  pOff = 0
): boolean {
  const ox = (0.5 - ax) * w;
  const oy = (0.5 - ay) * h;
  const m0 = matrices[mOff]!, m1 = matrices[mOff + 1]!, m2 = matrices[mOff + 2]!;
  const m4 = matrices[mOff + 4]!, m5 = matrices[mOff + 5]!, m6 = matrices[mOff + 6]!;
  const cx = matrices[mOff + 12]! + m0 * ox + m4 * oy;
  const cy = matrices[mOff + 13]! + m1 * ox + m5 * oy;
  const cz = matrices[mOff + 14]! + m2 * ox + m6 * oy;
  const hw = 0.5 * w;
  const hh = 0.5 * h;
  const ux = m0 * hw, uy = m1 * hw, uz = m2 * hw;
  const vx = m4 * hh, vy = m5 * hh, vz = m6 * hh;
  const ex = Math.abs(ux) + Math.abs(vx);
  const ey = Math.abs(uy) + Math.abs(vy);
  const ez = Math.abs(uz) + Math.abs(vz);
  for(let i = 0; i < 24; i += 4) {
    const nx = planes[pOff + i]!;
    const ny = planes[pOff + i + 1]!;
    const nz = planes[pOff + i + 2]!;
    const d = planes[pOff + i + 3]!;
    if(nx * cx + ny * cy + nz * cz + d < -(ex * Math.abs(nx) + ey * Math.abs(ny) + ez * Math.abs(nz))) {
      return false;
    }
  }
  return true;
}

export class MeshScratch {
  planes = new Float32Array(0);
  cameraLayers = new Uint32Array(0);
  bounds = new Float32Array(0);
  rows = new Uint32Array(0);

  prepare(cameras: ExtractedCamera[], frustums: Frustum[]) {
    if(this.cameraLayers.length !== cameras.length) {
      this.cameraLayers = new Uint32Array(cameras.length);
      this.planes = new Float32Array(cameras.length * 24);
    }
    let offset = 0;
    for(let i = 0; i < cameras.length; i++) {
      this.cameraLayers[i] = cameras[i]!.layers ?? 1;
      for(const plane of frustums[i]!.planes) {
        this.planes[offset++] = plane.normal.x;
        this.planes[offset++] = plane.normal.y;
        this.planes[offset++] = plane.normal.z;
        this.planes[offset++] = plane.distance;
      }
    }
  }

  // Asset metadata lives in JS. Resolve each run once, including stale handles.
  gather(count: number, ids: Uint32Array, layers: Uint32Array | undefined, meshes: { get(id: Handle<MeshData>): MeshData | undefined }, poses?: Array<Float32Array | null>) {
    if(this.bounds.length < count * 4) {
      this.bounds = new Float32Array(count * 8);
      this.rows = new Uint32Array(count * 4);
    }
    let previous = -1, x = 0, y = 0, z = 0, radius = -1;
    for(let i = 0; i < count; i++) {
      const id = ids[i]!;
      if(id !== previous) {
        previous = id;
        const mesh = meshes.get(id as Handle<MeshData>);
        if(mesh) {
          const { min, max } = mesh.bounds;
          x = mesh.boundsCenter?.x ?? (min.x + max.x) * 0.5;
          y = mesh.boundsCenter?.y ?? (min.y + max.y) * 0.5;
          z = mesh.boundsCenter?.z ?? (min.z + max.z) * 0.5;
          radius = mesh.boundsRadius ?? Math.hypot(max.x - min.x, max.y - min.y, max.z - min.z) * 0.5;
        } else {
          radius = -1;
        }
      }
      this.bounds[4 * i] = x;
      this.bounds[4 * i + 1] = y;
      this.bounds[4 * i + 2] = z;
      const pose = poses?.[i];
      this.bounds[4 * i + 3] = pose && radius >= 0 ? skinRadius(pose, x, y, z, radius) : radius;
      this.rows[2 * i] = layers?.[i] ?? 1;
    }
  }
}
