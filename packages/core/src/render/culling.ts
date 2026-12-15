import { skinRadius } from "./skinning.ts";
import type { Handle } from "../ecs/index.ts";
import type { Frustum } from "../math/index.ts";
import type { ExtractedCamera } from "./gpu.ts";
import type { MeshData } from "./mesh.ts";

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
