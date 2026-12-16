import { defineAssetType } from "../assets/index.ts";
import { Aabb3D, Vec3 } from "../math/index.ts";

/** Relative XYZ deltas in vertex order, including three components for tangents. */
export interface MorphTarget {
  readonly positions?: Float32Array,
  readonly normals?: Float32Array,
  readonly tangents?: Float32Array
}

export interface MeshData {
  readonly morphTargets?: readonly MorphTarget[],
  readonly positions: Float32Array,
  readonly normals: Float32Array,
  readonly uvs: Float32Array,
  readonly tangents?: Float32Array,
  readonly joints?: Uint16Array,
  readonly weights?: Float32Array,
  readonly indices: Uint32Array,
  readonly vertexCount: number,
  readonly indexCount: number,
  readonly bounds: Aabb3D,
  readonly boundsCenter?: Vec3,
  readonly boundsRadius?: number
}

export interface TextureData {
  readonly width: number,
  readonly height: number,
  readonly pixels: Uint8Array,
  readonly renderTarget?: true
}

/** Linear GPU color attachment with matching depth. Add it to Assets(Texture). */
export function RenderTexture(width: number, height: number): TextureData {
  if(!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192) {
    throw new RangeError("RenderTexture dimensions must be integers from 1 through 8192");
  }
  return { width, height, renderTarget: true, pixels: new Uint8Array(0) };
}

export const Mesh = defineAssetType<MeshData>("Mesh");
export const Texture = defineAssetType<TextureData>("Texture");

/** Packs MeshData into interleaved [px, py, pz, nx, ny, nz, u, v] (8 floats / 32 bytes per vertex). */
export function packMeshVertices(mesh: MeshData): Float32Array {
  if(!Number.isInteger(mesh.vertexCount) || mesh.vertexCount < 0) {
    throw new RangeError(`packMeshVertices: invalid vertexCount (${mesh.vertexCount})`);
  }
  const minVec3 = mesh.vertexCount * 3;
  const minVec2 = mesh.vertexCount * 2;
  if(mesh.positions.length < minVec3) {
    throw new RangeError(`packMeshVertices: positions length ${mesh.positions.length} < vertexCount * 3 (${minVec3})`);
  }
  if(mesh.normals.length < minVec3) {
    throw new RangeError(`packMeshVertices: normals length ${mesh.normals.length} < vertexCount * 3 (${minVec3})`);
  }
  if(mesh.uvs.length < minVec2) {
    throw new RangeError(`packMeshVertices: uvs length ${mesh.uvs.length} < vertexCount * 2 (${minVec2})`);
  }
  const out = new Float32Array(mesh.vertexCount * 8);
  for(let i = 0; i < mesh.vertexCount; i++) {
    const p = i * 3;
    const u = i * 2;
    const o = i * 8;
    out[o] = mesh.positions[p]!;
    out[o + 1] = mesh.positions[p + 1]!;
    out[o + 2] = mesh.positions[p + 2]!;
    out[o + 3] = mesh.normals[p]!;
    out[o + 4] = mesh.normals[p + 1]!;
    out[o + 5] = mesh.normals[p + 2]!;
    out[o + 6] = mesh.uvs[u]!;
    out[o + 7] = mesh.uvs[u + 1]!;
  }
  return out;
}

export function computeMeshBounds(positions: Float32Array): Aabb3D {
  if(positions.length < 3) {
    return new Aabb3D([0, 0, 0], [0, 0, 0]);
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for(let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if(x < minX) minX = x;
    if(y < minY) minY = y;
    if(z < minZ) minZ = z;
    if(x > maxX) maxX = x;
    if(y > maxY) maxY = y;
    if(z > maxZ) maxZ = z;
  }
  return new Aabb3D(new Vec3(minX, minY, minZ), new Vec3(maxX, maxY, maxZ));
}

export function createMeshData(
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
  indices: Uint32Array,
  tangents?: Float32Array
): MeshData {
  const bounds = computeMeshBounds(positions);
  const cx = (bounds.min.x + bounds.max.x) * 0.5;
  const cy = (bounds.min.y + bounds.max.y) * 0.5;
  const cz = (bounds.min.z + bounds.max.z) * 0.5;
  const hx = (bounds.max.x - bounds.min.x) * 0.5;
  const hy = (bounds.max.y - bounds.min.y) * 0.5;
  const hz = (bounds.max.z - bounds.min.z) * 0.5;
  return {
    positions,
    normals,
    uvs,
    ...(tangents ? { tangents } : {}),
    indices,
    vertexCount: Math.floor(positions.length / 3),
    indexCount: indices.length,
    bounds,
    boundsCenter: new Vec3(cx, cy, cz),
    boundsRadius: Math.sqrt(hx * hx + hy * hy + hz * hz)
  };
}

/** Procedural unit cube centered at the origin with outward face normals and UVs. */
/* oxlint-disable style/list-style */
export function createCubeMesh(size = 1): MeshData {
  const h = size * 0.5;
  const positions = new Float32Array([
    // +Z front
    -h, -h, h, h, -h, h, h, h, h, -h, h, h,
    // -Z back
    h, -h, -h, -h, -h, -h, -h, h, -h, h, h, -h,
    // +X right
    h, -h, h, h, -h, -h, h, h, -h, h, h, h,
    // -X left
    -h, -h, -h, -h, -h, h, -h, h, h, -h, h, -h,
    // +Y top
    -h, h, h, h, h, h, h, h, -h, -h, h, -h,
    // -Y bottom
    -h, -h, -h, h, -h, -h, h, -h, h, -h, -h, h
  ]);
  const normals = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0
  ]);
  const uvs = new Float32Array([
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19,
    20, 21, 22, 20, 22, 23
  ]);
  return createMeshData(positions, normals, uvs, indices);
}

/** Procedural XZ ground plane centered at the origin with +Y normal. */
export function createPlaneMesh(width = 1, depth = 1): MeshData {
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const positions = new Float32Array([
    -hw, 0, hd,
    hw, 0, hd,
    hw, 0, -hd,
    -hw, 0, -hd
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0
  ]);
  const uvs = new Float32Array([
    0, 1,
    1, 1,
    1, 0,
    0, 0
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return createMeshData(positions, normals, uvs, indices);
}

/** Procedural XY quad centered at the origin with +Z normal (for 2D Sprites). */
export function createQuadMesh(width = 1, height = 1): MeshData {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const positions = new Float32Array([
    -hw, -hh, 0,
    hw, -hh, 0,
    hw, hh, 0,
    -hw, hh, 0
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1
  ]);
  const uvs = new Float32Array([
    0, 1,
    1, 1,
    1, 0,
    0, 0
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return createMeshData(positions, normals, uvs, indices);
}
/* oxlint-enable style/list-style */

/** Procedural RGBA8 checkerboard texture. */
export function createCheckerboardTexture(
  size = 256,
  cells = 8,
  colorA: readonly [number, number, number, number] = [44, 56, 78, 255],
  colorB: readonly [number, number, number, number] = [28, 37, 54, 255]
): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const cellSize = Math.max(1, Math.floor(size / cells));
  for(let y = 0; y < size; y++) {
    const cy = Math.floor(y / cellSize);
    for(let x = 0; x < size; x++) {
      const cx = Math.floor(x / cellSize);
      const c = ((cx + cy) & 1) === 0 ? colorA : colorB;
      const idx = (y * size + x) * 4;
      pixels[idx] = c[0];
      pixels[idx + 1] = c[1];
      pixels[idx + 2] = c[2];
      pixels[idx + 3] = c[3];
    }
  }
  return { width: size, height: size, pixels };
}

/** Procedural UV sphere centered at the origin. */
export function createSphereMesh(radius = 0.5, segments = 24, rings = 16): MeshData {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  for(let r = 0; r <= rings; r++) {
    const v = r / rings;
    const phi = v * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);

    for(let s = 0; s <= segments; s++) {
      const u = s / segments;
      const theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * sinPhi;
      const ny = cosPhi;
      const nz = Math.sin(theta) * sinPhi;

      pos.push(nx * radius, ny * radius, nz * radius);
      norm.push(nx, ny, nz);
      uv.push(u, v);
    }
  }

  const stride = segments + 1;
  for(let r = 0; r < rings; r++) {
    for(let s = 0; s < segments; s++) {
      const a = r * stride + s;
      const b = a + stride;
      idx.push(a, a + 1, b);
      idx.push(b, a + 1, b + 1);
    }
  }

  return createMeshData(
    new Float32Array(pos),
    new Float32Array(norm),
    new Float32Array(uv),
    new Uint32Array(idx)
  );
}
