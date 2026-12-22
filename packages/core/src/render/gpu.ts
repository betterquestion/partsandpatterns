import { cascadeSplits, localShadowViews } from "./shadows.ts";
import { motionUniforms } from "./temporal.ts";
import { bindShader, uploadShader, type ShaderData, type ComputePassOptions } from "./shader.ts";
import { RenderGraph } from "./graph.ts";
export { RenderGraph, type RenderNode } from "./graph.ts";
import { defineResource, type Entity, type Handle } from "../ecs/index.ts";
import { Mat4, Vec3, type Color, type Vec2, type Vec4 } from "../math/index.ts";
import { getNativeHostGlobal, type NativeHostGpuBinding } from "../platform/index.ts";
import type { TonemappingMode } from "./components.ts";
import { isTransparent, type StandardMaterialData } from "./material.ts";
import { packInfluences } from "./skinning.ts";
import { createQuadMesh, packMeshVertices, type MeshData, type TextureData } from "./mesh.ts";

export interface ExtractedBloom {
  readonly intensity: number,
  readonly threshold: number
}

export interface ExtractedColorGrading {
  readonly exposure: number,
  readonly saturation: number
}

export interface ExtractedCamera {
  readonly msaa?: boolean,
  readonly environment?: Handle<TextureData>,
  readonly environmentIntensity?: number,
  readonly skybox?: boolean,
  readonly shadowDistance?: number,
  readonly target?: Handle<TextureData>,
  readonly entity?: Entity,
  readonly kind: "3d" | "2d",
  readonly order: number,
  readonly viewMatrix: Mat4,
  readonly projectionMatrix: Mat4,
  readonly viewProjectionMatrix: Mat4,
  readonly position: Vec3,
  readonly clearColor: Color,
  readonly layers?: number,
  readonly near?: number,
  readonly far?: number,
  readonly fovY?: number,
  readonly orthoScale?: number,
  readonly zoom?: number,
  readonly aspect?: number,
  readonly fog?: {
    readonly mode: import("./components.ts").FogMode,
    readonly color: Color,
    readonly start: number,
    readonly end: number,
    readonly density: number
  },
  readonly bloom?: ExtractedBloom,
  readonly colorGrading?: ExtractedColorGrading,
  readonly upscaling?: "bilinear" | "fsr1",
  readonly renderScale?: number,
  readonly fxaa?: boolean,
  readonly tonemapping?: TonemappingMode
}

export interface ExtractedMeshDraw {
  readonly entity?: Entity,
  readonly tint?: Color,
  readonly skinMatrices?: Float32Array,
  readonly materialHandle?: number,
  readonly meshHandle: Handle<MeshData>,
  readonly material: StandardMaterialData,
  readonly modelMatrix: Mat4,
  readonly worldPosition: Vec3,
  readonly worldBoundsCenter?: Vec3,
  readonly worldBoundsRadius?: number,
  readonly layers?: number,
  readonly castShadows: boolean,
  readonly receiveShadows: boolean
}

export interface ExtractedSpriteDraw {
  readonly blend?: "alpha" | "additive",
  readonly textureHandle: Handle<any>,
  readonly modelMatrix: Mat4,
  readonly z: number,
  readonly color: Color,
  readonly width: number,
  readonly height: number,
  readonly anchor?: Vec2,
  readonly uvRect?: Vec4,
  readonly flipX?: boolean,
  readonly flipY?: boolean,
  readonly layers?: number
}

export interface ExtractedDirectionalLight {
  readonly direction: Vec3,
  readonly color: Color,
  readonly illuminance: number,
  readonly shadows: boolean,
  readonly layers?: number
}

export interface ExtractedPointLight {
  readonly shadows?: boolean,
  readonly position: Vec3,
  readonly color: Color,
  readonly intensity: number,
  readonly range: number,
  readonly layers?: number
}

export interface ExtractedSpotLight {
  readonly position: Vec3,
  readonly direction: Vec3,
  readonly color: Color,
  readonly intensity: number,
  readonly range: number,
  readonly innerAngle: number,
  readonly outerAngle: number,
  readonly shadows: boolean,
  readonly layers?: number
}

export interface PackedMeshBatch {
  readonly count: number,
  /** `count * 20` floats: `[model[0..15], r, g, b, a]` per mesh (tint RGBA). */
  readonly floats: Float32Array,
  /** `count * 3` uint32s: `[meshId, materialIndex, flags]` per mesh (bit 0 = doubleSided, bit 1 = receiveShadows). */
  readonly meta: Uint32Array,
  readonly materialCount: number,
  /** `materialCount * 24` floats: standard material packet layout (20 floats + 4 raw uint32 map texture IDs). */
  readonly materialFloats: Float32Array,
  /** `materialCount * 2` uint32s: `[baseColorTexture, doubleSidedFlag]` per material. */
  readonly materialMeta: Uint32Array
}

export interface PackedSpriteBatch {
  readonly count: number,
  /** `count * 24` floats: `[model[0..15], r, g, b, a, u0, v0, u1, v1]` per sprite. */
  readonly floats: Float32Array,
  /** `count * 2` uint32s: `[texId, flags]` per sprite. */
  readonly meta: Uint32Array
}

export interface ExtractedCameraPass {
  readonly taa?: { historyWeight: number, sharpness: number },
  readonly temporal?: import("./temporal.ts").TemporalFrame,
  readonly camera: ExtractedCamera,
  readonly opaqueMeshes: ExtractedMeshDraw[],
  readonly transparentMeshes: ExtractedMeshDraw[],
  readonly sprites: ExtractedSpriteDraw[],
  readonly packedOpaqueMeshes?: PackedMeshBatch,
  readonly packedSprites?: PackedSpriteBatch,
  readonly shadowCasters?: ExtractedMeshDraw[]
}

export interface UiQuadBatch {
  readonly textureId: number,
  readonly vertices: Float32Array
}

export interface RenderFramePacket {
  readonly elapsed?: number,
  readonly cameras: ExtractedCamera[],
  readonly cameraPasses?: ExtractedCameraPass[],
  readonly opaqueMeshes: ExtractedMeshDraw[],
  readonly transparentMeshes: ExtractedMeshDraw[],
  readonly sprites: ExtractedSpriteDraw[],
  readonly packedVisibleMeshes?: number,
  readonly directionalLights: ExtractedDirectionalLight[],
  readonly pointLights: ExtractedPointLight[],
  readonly spotLights?: ExtractedSpotLight[],
  readonly ambientColor: Color,
  readonly ambientBrightness: number,
  gizmoVertices: Float32Array,
  uiBatches: UiQuadBatch[]
}

export interface RenderStatsData {
  drawCalls: number,
  triangles: number,
  visibleMeshes: number,
  visibleSprites: number,
  gizmoSegments: number
}

export const RenderStats = defineResource<RenderStatsData>("RenderStats", () => ({
  drawCalls: 0,
  triangles: 0,
  visibleMeshes: 0,
  visibleSprites: 0,
  gizmoSegments: 0
}));
export type RenderStats = Readonly<RenderStatsData>;

export interface RenderBackend {
  uploadShader?(handle: Handle<ShaderData>, shader: ShaderData): boolean,
  deleteShader?(handle: Handle<ShaderData>): void,
  uploadStorage?(handle: Handle<Uint8Array>, data: Uint8Array): boolean,
  deleteStorage?(handle: Handle<Uint8Array>): void,
  dispatchCompute?(options: ComputePassOptions): void,
  beginUploads?(): boolean,
  endUploads?(commit: boolean): boolean,
  readonly name: string,
  uploadMesh(handle: Handle<MeshData>, mesh: MeshData): boolean,
  uploadTexture(handle: Handle<TextureData>, texture: TextureData): boolean,
  deleteMesh?(handle: Handle<MeshData>): boolean | void,
  deleteTexture?(handle: Handle<TextureData>): boolean | void,
  /** Return false to discard temporal history after a skipped or incomplete submission. */
  renderFrame(packet: RenderFramePacket, stats: RenderStatsData): void | boolean
}

function floatsEqual(a: Float32Array, b: Float32Array): boolean {
  if(a.length !== b.length) return false;
  for(let i = 0; i < a.length; i++) {
    if(a[i] !== b[i]) return false;
  }
  return true;
}

function isValidMeshData(mesh: MeshData): boolean {
  if(!Number.isInteger(mesh.vertexCount) || mesh.vertexCount <= 0) return false;
  if(!Number.isInteger(mesh.indexCount) || mesh.indexCount <= 0) return false;
  if(mesh.positions.length < mesh.vertexCount * 3) return false;
  if(mesh.normals.length < mesh.vertexCount * 3) return false;
  if(mesh.uvs.length < mesh.vertexCount * 2) return false;
  if(mesh.indices.length < mesh.indexCount) return false;
  return true;
}

function isValidTextureData(texture: TextureData): boolean {
  if(!Number.isInteger(texture.width) || texture.width <= 0) return false;
  if(!Number.isInteger(texture.height) || texture.height <= 0) return false;
  if(texture.renderTarget) return texture.width <= 8192 && texture.height <= 8192;
  const byteSize = texture.width * texture.height * 4;
  if(!Number.isSafeInteger(byteSize) || byteSize > 0xffffffff) return false;
  return texture.pixels.length >= byteSize;
}

/** Headless no-op render backend that records draw statistics for unit testing. */
export class HeadlessRenderBackend implements RenderBackend {
  readonly name = "headless";
  readonly uploadedMeshes = new Map<number, MeshData>();
  readonly uploadedTextures = new Map<number, TextureData>();
  readonly deletedMeshes: number[] = [];
  readonly deletedTextures: number[] = [];
  lastPacket: RenderFramePacket | null = null;

  uploadMesh(handle: Handle<MeshData>, mesh: MeshData): boolean {
    if(!isValidMeshData(mesh)) return false;
    this.uploadedMeshes.set(handle, mesh);
    return true;
  }

  uploadTexture(handle: Handle<TextureData>, texture: TextureData): boolean {
    if(handle === 0 || !isValidTextureData(texture)) return false;
    this.uploadedTextures.set(handle, texture);
    return true;
  }

  deleteMesh(handle: Handle<MeshData>): boolean {
    const removed = this.uploadedMeshes.delete(handle);
    if(removed) this.deletedMeshes.push(handle);
    return removed;
  }

  deleteTexture(handle: Handle<TextureData>): boolean {
    const removed = this.uploadedTextures.delete(handle);
    if(removed) this.deletedTextures.push(handle);
    return removed;
  }

  renderFrame(packet: RenderFramePacket, stats: RenderStatsData): void {
    this.lastPacket = packet;
    let draws = 0;
    let tris = 0;
    const passes: readonly ExtractedCameraPass[] = packet.cameraPasses
      ? packet.cameraPasses
      : packet.cameras.length > 0
        ? packet.cameras.map(camera => ({
          camera,
          opaqueMeshes: packet.opaqueMeshes,
          transparentMeshes: packet.transparentMeshes,
          sprites: packet.sprites
        }))
        : [{
          camera: undefined as unknown as ExtractedCamera,
          opaqueMeshes: packet.opaqueMeshes,
          transparentMeshes: packet.transparentMeshes,
          sprites: packet.sprites
        }];

    let packedSprites = 0;
    for(let ci = 0; ci < passes.length; ci++) {
      const pass = passes[ci]!;
      if(pass.packedOpaqueMeshes && pass.packedOpaqueMeshes.count > 0) {
        const batch = pass.packedOpaqueMeshes;
        draws += batch.count;
        for(let i = 0; i < batch.count; i++) {
          const mesh = this.uploadedMeshes.get(batch.meta[i * 3]!);
          if(mesh) tris += Math.floor(mesh.indexCount / 3);
        }
      }
      for(const draw of pass.opaqueMeshes) {
        draws++;
        const mesh = this.uploadedMeshes.get(draw.meshHandle);
        if(mesh) tris += Math.floor(mesh.indexCount / 3) * (draw.material.custom?.instanceCount ?? 1);
      }
      for(const draw of pass.transparentMeshes) {
        draws++;
        const mesh = this.uploadedMeshes.get(draw.meshHandle);
        if(mesh) tris += Math.floor(mesh.indexCount / 3) * (draw.material.custom?.instanceCount ?? 1);
      }
      if(pass.packedSprites && pass.packedSprites.count > 0) {
        draws += pass.packedSprites.count;
        tris += pass.packedSprites.count * 2;
        packedSprites += pass.packedSprites.count;
      } else {
        draws += pass.sprites.length;
        tris += pass.sprites.length * 2;
      }
    }

    const gizmoVerts = Math.floor(packet.gizmoVertices.length / 7);
    if(gizmoVerts >= 2) draws++;
    for(const batch of packet.uiBatches) {
      if(batch.vertices.length >= 24) {
        draws++;
        tris += Math.floor(batch.vertices.length / 24);
      }
    }

    stats.drawCalls = draws;
    stats.triangles = tris;
    stats.visibleMeshes = packet.opaqueMeshes.length + packet.transparentMeshes.length + (packet.packedVisibleMeshes ?? 0);
    stats.visibleSprites = packedSprites > 0 ? packedSprites + packet.sprites.length : packet.sprites.length;
    stats.gizmoSegments = Math.floor(gizmoVerts / 2);
  }
}

export type { NativeHostGpuBinding };

function getNativeGpuBinding(): NativeHostGpuBinding | undefined {
  return getNativeHostGlobal()?.gpu;
}

export const GPU_DRAW_FLAG_DOUBLE_SIDED = 1 << 0;
export const GPU_DRAW_FLAG_ALPHA_BLEND = 1 << 1;
export const GPU_DRAW_FLAG_SHADOW_ONLY = 1 << 2;
export const GPU_DRAW_FLAG_ADDITIVE = 1 << 3;
const GPU_DRAW_FLAG_REACTIVE = 1 << 4;

export const GPU_LIGHTS_FLOAT_COUNT = 408;
export const GPU_MATERIAL_FLOAT_COUNT = 24;

const MAX_DIR_LIGHTS = 4;
const MAX_POINT_LIGHTS = 8;
const MAX_SPOT_LIGHTS = 8;

const scratchCameraPos = new Float32Array(4);
// Extended light uniform layout (408 floats / 1632 bytes):
// [0..3]:     cameraPos.xyz, 1
// [4..7]:     ambientColor.rgb, ambientBrightness
// [8..11]:    dirCount, pointCount, spotCount, shadowDirIndex (-1 if none)
// [12..15]:   exposure, saturation, tonemapMode (0=none,1=reinhard,2=aces), hdrOutput
// [16..31]:   dir_dir[4]          (xyz=dir, w=strength)
// [32..47]:   dir_color[4]        (rgb=color, w=0)
// [48..79]:   point_pos[8]        (xyz=pos, w=range)
// [80..111]:  point_color[8]      (rgb=color, w=intensity/800)
// [112..143]: spot_pos[8]         (xyz=pos, w=range)
// [144..175]: spot_dir_inner[8]   (xyz=dir, w=cos(innerAngle))
// [176..207]: spot_color_outer[8] (rgb=color*(intensity/800), w=cos(outerAngle))
// [208..227]: environment handle bits, intensity, skybox, MSAA and inverse view-projection
// [228..239]: atlas counts and light indices, cascade splits, camera forward.xyz and elapsed seconds
// [240..399]: three directional, six point and one spot projection (packed consecutively)
// [400..407]: fog RGB and mode (0 disables), start, end, density, padding
const scratchLights = new Float32Array(GPU_LIGHTS_FLOAT_COUNT);
// Material packet (20 uniform floats followed by 4 raw handle words):
// [0..3]:   baseColor.rgba
// [4..7]:   emissive.rgb, metallic
// [8..11]:  roughness, unlit, receiveShadows, uvClampMode
// [12..15]: uvRect (u0, v0, u1, v1 with flipX/flipY baked in)
// [16..19]: normal scale, AO strength, mask cutoff (-1 opaque, -2 blend), map bits set by backend
const lightWords = new Uint32Array(scratchLights.buffer);
const skyModel = new Float32Array(16);
const scratchMaterial = new Float32Array(GPU_MATERIAL_FLOAT_COUNT);
const mapIds = new Uint32Array(scratchMaterial.buffer, 20 * 4, 4);

const SPRITE_QUAD_MESH_ID = 0xfffffffe;
const scratchSpriteModel = new Float32Array(16);
const scratchMeshModel = new Float32Array(16);

function tonemapModeToCode(mode: TonemappingMode | undefined, kind: "3d" | "2d"): number {
  const effective = mode ?? (kind === "2d" ? "none" : "aces");
  if(effective === "none") return 0;
  if(effective === "reinhard") return 1;
  if(effective === "agx") return 3;
  return 2;
}

/**
 * Fits a directional light orthographic projection matrix around the active camera's view frustum
 * (clamped to `maxShadowDistance`), so shadows track the camera anywhere in world space.
 */
export function computeDirectionalShadowMatrix(
  camera: ExtractedCamera,
  direction: Vec3,
  maxShadowDistance = 45
): Mat4 {
  const lightDir = direction.lengthSq() > 1e-12 ? direction.normalize() : new Vec3(-0.4, -1, -0.5).normalize();
  const up: [number, number, number] = Math.abs(lightDir.y) > 0.98 ? [0, 0, 1] : [0, 1, 0];

  let subProj = camera.projectionMatrix;
  if(camera.kind === "3d") {
    const near = Math.max(0.001, camera.near ?? 0.1);
    const camFar = camera.far ?? 1000;
    const far = Math.min(camFar, Math.max(near + 0.001, maxShadowDistance));
    const aspect = camera.aspect && camera.aspect > 0 ? camera.aspect : 16 / 9;
    if(camera.fovY !== undefined) {
      subProj = Mat4.perspective(camera.fovY, aspect, near, far);
    } else if(camera.orthoScale !== undefined) {
      subProj = Mat4.orthographic(
        -camera.orthoScale * aspect,
        camera.orthoScale * aspect,
        -camera.orthoScale,
        camera.orthoScale,
        near,
        far
      );
    }
  }

  const invVP = subProj.multiply(camera.viewMatrix).invert();
  const corners: Vec3[] = [];
  if(invVP) {
    const d = invVP.data;
    for(let zi = 0; zi < 2; zi++) {
      const z = zi;
      for(let yi = 0; yi < 2; yi++) {
        const y = yi === 0 ? -1 : 1;
        for(let xi = 0; xi < 2; xi++) {
          const x = xi === 0 ? -1 : 1;
          const wx = d[0]! * x + d[4]! * y + d[8]! * z + d[12]!;
          const wy = d[1]! * x + d[5]! * y + d[9]! * z + d[13]!;
          const wz = d[2]! * x + d[6]! * y + d[10]! * z + d[14]!;
          const ww = d[3]! * x + d[7]! * y + d[11]! * z + d[15]!;
          const invW = Math.abs(ww) > 1e-6 ? 1 / ww : 1;
          corners.push(new Vec3(wx * invW, wy * invW, wz * invW));
        }
      }
    }
  }

  if(corners.length !== 8) {
    const eye = camera.position.sub(lightDir.scale(25));
    const lightView = Mat4.lookAt(eye, camera.position, up);
    const lightProj = Mat4.orthographic(-20, 20, -20, 20, 0.5, 60);
    return lightProj.multiply(lightView);
  }

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for(let i = 0; i < 8; i++) {
    const c = corners[i]!;
    cx += c.x;
    cy += c.y;
    cz += c.z;
  }
  const center = new Vec3(cx / 8, cy / 8, cz / 8);

  let maxRadius = 1;
  for(let i = 0; i < 8; i++) {
    const dist = corners[i]!.distance(center);
    if(dist > maxRadius) maxRadius = dist;
  }

  const pullback = Math.max(maxRadius * 2, 30);
  const eye = center.sub(lightDir.scale(pullback));
  const lightView = Mat4.lookAt(eye, center, up);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const lv = lightView.data;
  for(let i = 0; i < 8; i++) {
    const c = corners[i]!;
    const lx = lv[0]! * c.x + lv[4]! * c.y + lv[8]! * c.z + lv[12]!;
    const ly = lv[1]! * c.x + lv[5]! * c.y + lv[9]! * c.z + lv[13]!;
    const lz = lv[2]! * c.x + lv[6]! * c.y + lv[10]! * c.z + lv[14]!;
    if(lx < minX) minX = lx;
    if(lx > maxX) maxX = lx;
    if(ly < minY) minY = ly;
    if(ly > maxY) maxY = ly;
    if(lz < minZ) minZ = lz;
    if(lz > maxZ) maxZ = lz;
  }

  const xyPad = 1.0;
  minX -= xyPad;
  maxX += xyPad;
  minY -= xyPad;
  maxY += xyPad;

  const casterMargin = 20.0;
  const zNear = Math.max(0.5, -maxZ - casterMargin);
  const zFar = Math.max(zNear + 2.0, -minZ + 5.0);

  const lightProj = Mat4.orthographic(minX, maxX, minY, maxY, zNear, zFar);
  return lightProj.multiply(lightView);
}

/** Computes the sprite model matrix incorporating width, height, and local anchor pivot. */
export function buildSpriteModelMatrix(sp: ExtractedSpriteDraw, out = new Float32Array(16)): Float32Array {
  const m = sp.modelMatrix.data;
  const w = sp.width;
  const h = sp.height;
  const ax = sp.anchor ? sp.anchor.x : 0.5;
  const ay = sp.anchor ? sp.anchor.y : 0.5;
  const ox = (0.5 - ax) * w;
  const oy = (0.5 - ay) * h;

  const m0 = m[0]!, m1 = m[1]!, m2 = m[2]!, m3 = m[3]!;
  const m4 = m[4]!, m5 = m[5]!, m6 = m[6]!, m7 = m[7]!;

  out[0] = m0 * w;
  out[1] = m1 * w;
  out[2] = m2 * w;
  out[3] = m3 * w;
  out[4] = m4 * h;
  out[5] = m5 * h;
  out[6] = m6 * h;
  out[7] = m7 * h;
  out[8] = m[8]!;
  out[9] = m[9]!;
  out[10] = m[10]!;
  out[11] = m[11]!;
  out[12] = m[12]! + m0 * ox + m4 * oy;
  out[13] = m[13]! + m1 * ox + m5 * oy;
  out[14] = m[14]! + m2 * ox + m6 * oy;
  out[15] = m[15]!;
  return out;
}

/** Native SDL_GPU render backend bridging RenderFramePacket to `__partsAndPatternsHost.gpu`. */
export class NativeGpuRenderBackend implements RenderBackend {
  readonly name = "sdl-gpu";
  private readonly gpu: NativeHostGpuBinding;
  private readonly meshTris = new Map<number, number>();
  private spriteQuadUploaded = false;

  get supportsPackedMeshes(): boolean {
    return typeof this.gpu.drawMeshes === "function";
  }

  get supportsPackedSprites(): boolean {
    return typeof this.gpu.drawSprites === "function";
  }

  private ensureQuad() {
    if(!this.spriteQuadUploaded) {
      const quad = createQuadMesh(1, 1);
      this.spriteQuadUploaded = this.gpu.uploadMesh(SPRITE_QUAD_MESH_ID, packMeshVertices(quad), quad.indices);
    }
    return this.spriteQuadUploaded;
  }
  private batching = false;
  private readonly stagedTris = new Map<number, number>();

  beginUploads() {
    this.batching = !!this.gpu.endUploads && !!this.gpu.beginUploads?.();
    return this.batching;
  }

  endUploads(commit: boolean) {
    this.batching = false;
    const ok = !!this.gpu.endUploads?.(commit);
    if(ok) {
      for(const [handle, tris] of this.stagedTris) this.meshTris.set(handle, tris);
    }
    this.stagedTris.clear();
    return ok;
  }

  constructor(gpu: NativeHostGpuBinding) {
    this.gpu = gpu;
  }

  uploadMesh(handle: Handle<MeshData>, mesh: MeshData): boolean {
    if(!isValidMeshData(mesh)) return false;
    const packed = packMeshVertices(mesh);
    const ok = this.gpu.uploadMesh(handle, packed, mesh.indices, packInfluences(mesh));
    if(ok) {
      (this.batching ? this.stagedTris : this.meshTris).set(handle, Math.floor(mesh.indexCount / 3));
    }
    return ok;
  }

  uploadTexture(handle: Handle<TextureData>, texture: TextureData): boolean {
    if(handle === 0 || !isValidTextureData(texture)) return false;
    if(texture.renderTarget) return this.gpu.createRenderTexture?.(handle, texture.width, texture.height) ?? false;
    return this.gpu.uploadTexture(handle, texture.width, texture.height, texture.pixels);
  }

  deleteMesh(handle: Handle<MeshData>): boolean {
    this.meshTris.delete(handle);
    return this.gpu.deleteMesh ? this.gpu.deleteMesh(handle) : false;
  }

  deleteTexture(handle: Handle<TextureData>): boolean {
    if(handle === 0) return false;
    return this.gpu.deleteTexture ? this.gpu.deleteTexture(handle) : false;
  }

  uploadShader(handle: Handle<ShaderData>, shader: ShaderData) {
    if(!uploadShader(this.gpu, handle, shader)) throw new Error("GPU shader creation failed for " + handle);
    return true;
  }

  deleteShader(handle: Handle<ShaderData>) {
    this.gpu.deleteShader?.(handle);
  }

  uploadStorage(handle: Handle<Uint8Array>, data: Uint8Array) {
    if(!this.gpu.uploadStorage?.(handle, data)) throw new Error("GPU storage upload failed for " + handle);
    return true;
  }

  deleteStorage(handle: Handle<Uint8Array>) {
    this.gpu.deleteStorage?.(handle);
  }

  dispatchCompute(options: ComputePassOptions) {
    if(!bindShader(this.gpu, options)) throw new Error("GPU compute dispatch failed for " + options.name);
  }

  private packMaterial(
    mat: StandardMaterialData,
    receiveShadows: boolean,
    out: Float32Array,
    tint?: Color
  ): void {
    out[0] = mat.baseColor.r * (tint?.r ?? 1);
    out[1] = mat.baseColor.g * (tint?.g ?? 1);
    out[2] = mat.baseColor.b * (tint?.b ?? 1);
    out[3] = mat.baseColor.a * (tint?.a ?? 1);
    out[4] = mat.emissive.r;
    out[5] = mat.emissive.g;
    out[6] = mat.emissive.b;
    out[7] = mat.metallic;
    out[8] = mat.roughness;
    out[9] = mat.unlit ? 1 : 0;
    out[10] = receiveShadows ? 1 : 0;
    out[11] = 0; // wrap sampling
    out[12] = 0;
    out[13] = 0;
    out[14] = 1;
    out[15] = 1;
    out[16] = mat.normalScale ?? 1;
    out[17] = mat.occlusionStrength ?? 1;
    out[18] = mat.alphaMode === "mask" ? Math.max(0, mat.alphaCutoff ?? 0.5) : isTransparent(mat.alphaMode) ? -2 : -1;
    mapIds[0] = mat.normalTexture ?? 0;
    mapIds[1] = mat.metallicRoughnessTexture ?? 0;
    mapIds[2] = mat.occlusionTexture ?? 0;
    mapIds[3] = mat.emissiveTexture ?? 0;
  }

  renderFrame(packet: RenderFramePacket, stats: RenderStatsData): void | boolean {
    const passes: readonly ExtractedCameraPass[] = packet.cameraPasses
      ? packet.cameraPasses
      : packet.cameras.map(camera => ({
        camera,
        opaqueMeshes: packet.opaqueMeshes,
        transparentMeshes: packet.transparentMeshes,
        sprites: packet.sprites
      }));

    if(passes.length === 0) {
      stats.drawCalls = 0;
      stats.triangles = 0;
      stats.visibleMeshes = 0;
      stats.visibleSprites = 0;
      stats.gizmoSegments = 0;
      return;
    }

    let draws = 0;
    let tris = 0;
    let packedSpriteCount = 0;
    let frameBegun = false;
    let accepted = 0;
    const drawnOpaqueInPass = new Set<ExtractedMeshDraw>();
    const gpu = this.gpu;
    const meshTris = this.meshTris;
    function drawCustom(draw: ExtractedMeshDraw, temporal?: ExtractedCameraPass["temporal"], dynamicOnly = false) {
      const custom = draw.material.custom!;
      const previous = temporal?.previousModel(draw);
      const moved = !dynamicOnly || !previous || !floatsEqual(draw.modelMatrix.data, previous.data);
      const rigid = custom.motion === "rigid" && moved ? previous?.data : undefined;
      if(!bindShader(gpu, custom, draw.meshHandle, draw.modelMatrix.data, rigid)) return;
      draws++;
      tris += (meshTris.get(draw.meshHandle) ?? 0) * (custom.instanceCount ?? 1);

      if(!previous || !temporal || typeof custom.motion !== "object") return;
      const uniforms = motionUniforms(temporal, draw, previous);
      if(!uniforms) return;
      const binding = {
        ...custom.motion,
        uniforms,
        instanceCount: custom.instanceCount,
        cull: custom.cull,
        depthWrite: false
      };
      // The color draw is already queued. Missing companion resources leave
      // invalid velocity for this surface without dropping its scene color.
      bindShader(gpu, binding, draw.meshHandle, draw.modelMatrix.data, undefined, true);
    }

    for(let ci = 0; ci < passes.length; ci++) {
      const pass = passes[ci]!;
      const cam = pass.camera;
      const rasterVP = pass.temporal?.current.rasterViewProjection ?? cam.viewProjectionMatrix;
      if(cam.target && !this.gpu.setCameraTarget) continue;
      const camLayers = (cam.layers ?? 1) >>> 0;

      scratchCameraPos[0] = cam.position.x;
      scratchCameraPos[1] = cam.position.y;
      scratchCameraPos[2] = cam.position.z;
      scratchCameraPos[3] = 1;

      scratchLights.fill(0);
      if(cam.fog) {
        const { color, mode, start, end, density } = cam.fog;
        scratchLights[400] = color.r;
        scratchLights[401] = color.g;
        scratchLights[402] = color.b;
        scratchLights[403] = mode === "linear" ? 1 : mode === "exp" ? 2 : 3;
        scratchLights[404] = start;
        scratchLights[405] = end;
        scratchLights[406] = Math.max(0, density);
      }
      scratchLights[0] = cam.position.x;
      scratchLights[1] = cam.position.y;
      scratchLights[2] = cam.position.z;
      scratchLights[3] = 1;

      scratchLights[4] = packet.ambientColor.r;
      scratchLights[5] = packet.ambientColor.g;
      scratchLights[6] = packet.ambientColor.b;
      scratchLights[7] = packet.ambientBrightness;

      const exposure = cam.colorGrading?.exposure ?? 1.0;
      const saturation = cam.colorGrading?.saturation ?? 1.0;
      const tonemapCode = tonemapModeToCode(cam.tonemapping, cam.kind);
      const bloomIntensity = cam.bloom?.intensity ?? 0.0;
      const bloomThreshold = cam.bloom?.threshold ?? 1.0;

      scratchLights[12] = exposure;
      scratchLights[13] = saturation;
      scratchLights[14] = tonemapCode;
      scratchLights[15] = 0;

      // Pack directional lights matching camera layers (up to 4)
      let dirCount = 0;
      let shadowDirIndex = -1;
      let shadowDirLight: ExtractedDirectionalLight | null = null;
      for(let i = 0; i < packet.directionalLights.length && dirCount < MAX_DIR_LIGHTS; i++) {
        const dl = packet.directionalLights[i]!;
        const dlLayers = (dl.layers ?? 0xffffffff) >>> 0;
        if((dlLayers & camLayers) === 0) continue;
        const dOff = 16 + dirCount * 4;
        const cOff = 32 + dirCount * 4;
        scratchLights[dOff] = dl.direction.x;
        scratchLights[dOff + 1] = dl.direction.y;
        scratchLights[dOff + 2] = dl.direction.z;
        scratchLights[dOff + 3] = Math.min(10, Math.max(0, dl.illuminance / 10000));
        scratchLights[cOff] = dl.color.r;
        scratchLights[cOff + 1] = dl.color.g;
        scratchLights[cOff + 2] = dl.color.b;
        scratchLights[cOff + 3] = dl.shadows ? 1 : 0;
        if(dl.shadows && dl.illuminance > 0 && shadowDirIndex === -1) {
          shadowDirIndex = dirCount;
          shadowDirLight = dl;
        }
        dirCount++;
      }

      // Pack colored point lights matching camera layers (up to 8)
      let pointShadow: ExtractedPointLight | undefined;
      let spotShadow: ExtractedSpotLight | undefined;
      scratchLights[230] = -1;
      scratchLights[231] = -1;
      let ptCount = 0;
      for(let i = 0; i < packet.pointLights.length && ptCount < MAX_POINT_LIGHTS; i++) {
        const pt = packet.pointLights[i]!;
        const ptLayers = (pt.layers ?? 0xffffffff) >>> 0;
        if((ptLayers & camLayers) === 0) continue;
        const pOff = 48 + ptCount * 4;
        const cOff = 80 + ptCount * 4;
        scratchLights[pOff] = pt.position.x;
        scratchLights[pOff + 1] = pt.position.y;
        scratchLights[pOff + 2] = pt.position.z;
        scratchLights[pOff + 3] = pt.range;
        scratchLights[cOff] = pt.color.r;
        scratchLights[cOff + 1] = pt.color.g;
        scratchLights[cOff + 2] = pt.color.b;
        scratchLights[cOff + 3] = pt.intensity / 800;
        if(!pointShadow && pt.shadows && pt.intensity > 0 && pt.range > 0) {
          pointShadow = pt;
          scratchLights[230] = ptCount;
        }
        ptCount++;
      }

      // Pack colored spot lights matching camera layers (up to 8)
      let spotCount = 0;
      const spotLights = packet.spotLights ?? [];
      for(let i = 0; i < spotLights.length && spotCount < MAX_SPOT_LIGHTS; i++) {
        const sp = spotLights[i]!;
        const spLayers = (sp.layers ?? 0xffffffff) >>> 0;
        if((spLayers & camLayers) === 0) continue;
        const pOff = 112 + spotCount * 4;
        const dOff = 144 + spotCount * 4;
        const cOff = 176 + spotCount * 4;
        const outerAngle = Math.max(0.001, Math.min(Math.PI, sp.outerAngle));
        const innerAngle = Math.max(0, Math.min(outerAngle, sp.innerAngle));
        const radianceScale = Math.max(0, sp.intensity / 800);
        scratchLights[pOff] = sp.position.x;
        scratchLights[pOff + 1] = sp.position.y;
        scratchLights[pOff + 2] = sp.position.z;
        scratchLights[pOff + 3] = sp.range;
        scratchLights[dOff] = sp.direction.x;
        scratchLights[dOff + 1] = sp.direction.y;
        scratchLights[dOff + 2] = sp.direction.z;
        scratchLights[dOff + 3] = Math.cos(innerAngle);
        scratchLights[cOff] = sp.color.r * radianceScale;
        scratchLights[cOff + 1] = sp.color.g * radianceScale;
        scratchLights[cOff + 2] = sp.color.b * radianceScale;
        scratchLights[cOff + 3] = Math.cos(outerAngle);
        if(!spotShadow && sp.shadows && sp.intensity > 0 && sp.range > 0 && sp.outerAngle > 0 && sp.outerAngle < Math.PI / 2) {
          spotShadow = sp;
          scratchLights[231] = spotCount;
        }
        spotCount++;
      }

      scratchLights[8] = dirCount;
      scratchLights[9] = ptCount;
      scratchLights[10] = spotCount;
      scratchLights[11] = shadowDirIndex;

      const matrices: Mat4[] = [];
      if(shadowDirLight) {
        const splits = cascadeSplits(cam);
        scratchLights.set(splits, 232);
        const view = cam.viewMatrix.data;
        scratchLights.set([-view[2]!, -view[6]!, -view[10]!], 236);
        for(const [i, far] of splits.entries()) {
          const near = i === 0 ? cam.near : splits[i - 1];
          matrices.push(computeDirectionalShadowMatrix({ ...cam, near }, shadowDirLight.direction, far));
        }
      }
      if(pointShadow) matrices.push(...localShadowViews(pointShadow));
      if(spotShadow) matrices.push(...localShadowViews(spotShadow));
      scratchLights[228] = matrices.length;
      scratchLights[229] = Math.ceil(Math.sqrt(matrices.length));
      matrices.forEach((matrix, i) => scratchLights.set(matrix.data, 240 + 16 * i));
      const shadowsEnabled = matrices.length > 0;
      const lightViewProj = matrices[0] ?? Mat4.identity();
      if(cam.environment) {
        lightWords[208] = cam.environment;
        scratchLights[209] = Math.max(0, cam.environmentIntensity ?? 1);
        scratchLights[210] = cam.skybox === false ? 0 : 1;
        scratchLights.set((rasterVP.invert() ?? Mat4.identity()).data, 212);
      }
      scratchLights[211] = cam.msaa ? 1 : 0;
      scratchLights[239] = packet.elapsed ?? 0;

      let passBegun = false;
      if(!frameBegun) {
        passBegun = this.gpu.beginFrame(
          cam.clearColor.r,
          cam.clearColor.g,
          cam.clearColor.b,
          cam.clearColor.a,
          rasterVP.data,
          lightViewProj.data,
          scratchCameraPos,
          scratchLights
        );
        if(!passBegun) return false;
        frameBegun = true;
      } else if(this.gpu.beginCamera) {
        passBegun = this.gpu.beginCamera(
          false,
          cam.clearColor.r,
          cam.clearColor.g,
          cam.clearColor.b,
          cam.clearColor.a,
          rasterVP.data,
          lightViewProj.data,
          scratchCameraPos,
          scratchLights
        );
        if(!passBegun) continue;
      } else {
        // Native binding lacks multi-camera support
        break;
      }

      if(cam.target && !this.gpu.setCameraTarget!(cam.target)) continue;
      accepted++;
      const temporal = this.gpu.setTemporalView ? pass.temporal : undefined;
      const motion = temporal && (!!pass.taa || temporal.debugView === "motion");
      const dynamicMotionOnly = !!pass.taa && temporal?.debugView !== "motion";
      if(temporal && (pass.taa || temporal.debugView !== "off")) {
        const matrices = new Float32Array(pass.taa ? 54 : 32);
        matrices.set(temporal.current.viewProjection.data);
        if(temporal.previous) matrices.set(temporal.previous.viewProjection.data, 16);
        if(pass.taa) {
          new Uint32Array(matrices.buffer)[32] = cam.entity!;
          matrices[33] = temporal.previous ? 1 : 0;
          matrices[34] = pass.taa.historyWeight;
          matrices[35] = pass.taa.sharpness;
          const invCurrent = temporal.previous ? temporal.current.viewProjection.invert() : null;
          const reproject = invCurrent ? temporal.previous!.viewProjection.multiply(invCurrent) : Mat4.identity();
          matrices.set(reproject.data, 36);
          matrices[52] = 2 * temporal.current.jitterX / temporal.width;
          matrices[53] = -2 * temporal.current.jitterY / temporal.height;
        }
        this.gpu.setTemporalView!(!!motion, matrices, temporal.debugView === "reactive");
      }
      this.gpu.setPostFx?.(bloomIntensity, bloomThreshold, exposure, saturation, tonemapCode, pass.taa ? false : cam.fxaa ?? false, cam.renderScale ?? 1, cam.upscaling === "fsr1");

      if(cam.environment && cam.skybox !== false && this.ensureQuad()) {
        scratchMaterial.fill(0);
        scratchMaterial[9] = -1; // skybox
        scratchMaterial[18] = -1;
        this.gpu.drawMesh(SPRITE_QUAD_MESH_ID, skyModel, scratchMaterial, 0, false, GPU_DRAW_FLAG_DOUBLE_SIDED);
        draws++;
        tris += 2;
      }
      if(pass.packedOpaqueMeshes && pass.packedOpaqueMeshes.count > 0) {
        const batch = pass.packedOpaqueMeshes;
        if(this.gpu.drawMeshes) {
          tris += this.gpu.drawMeshes(
            batch.count,
            batch.floats,
            batch.meta,
            batch.materialCount,
            batch.materialFloats,
            batch.materialMeta,
            shadowsEnabled
          );
          draws += batch.count;
        } else {
          const pf = batch.floats;
          const pm = batch.meta;
          const mf = batch.materialFloats;
          const mm = batch.materialMeta;
          const matWords = new Uint32Array(mf.buffer, mf.byteOffset, mf.length);
          for(let i = 0; i < batch.count; i++) {
            const fOff = i * 20;
            const mOff = i * 3;
            const meshId = pm[mOff]!;
            const matIdx = pm[mOff + 1]!;
            const rawFlags = pm[mOff + 2]!;
            if(matIdx >= batch.materialCount) continue;
            for(let j = 0; j < 16; j++) scratchMeshModel[j] = pf[fOff + j]!;
            const mfOff = matIdx * 24;
            scratchMaterial[0] = mf[mfOff]! * pf[fOff + 16]!;
            scratchMaterial[1] = mf[mfOff + 1]! * pf[fOff + 17]!;
            scratchMaterial[2] = mf[mfOff + 2]! * pf[fOff + 18]!;
            scratchMaterial[3] = mf[mfOff + 3]! * pf[fOff + 19]!;
            for(let j = 4; j < 20; j++) scratchMaterial[j] = mf[mfOff + j]!;
            scratchMaterial[10] = shadowsEnabled && (rawFlags & 2) !== 0 ? 1 : 0;
            mapIds[0] = matWords[mfOff + 20]!;
            mapIds[1] = matWords[mfOff + 21]!;
            mapIds[2] = matWords[mfOff + 22]!;
            mapIds[3] = matWords[mfOff + 23]!;
            const drawFlags = (rawFlags & 1) ? GPU_DRAW_FLAG_DOUBLE_SIDED : 0;
            this.gpu.drawMesh(meshId, scratchMeshModel, scratchMaterial, mm[matIdx * 2]!, false, drawFlags);
            draws++;
            tris += this.meshTris.get(meshId) ?? 0;
          }
        }
      }
      drawnOpaqueInPass.clear();
      for(let i = 0; i < pass.opaqueMeshes.length; i++) {
        const d = pass.opaqueMeshes[i]!;
        drawnOpaqueInPass.add(d);
        if(d.material.custom) {
          drawCustom(d, motion ? temporal : undefined, dynamicMotionOnly);
          continue;
        }
        this.packMaterial(d.material, shadowsEnabled && d.receiveShadows, scratchMaterial, d.tint);
        const drawFlags = (d.material.doubleSided ? GPU_DRAW_FLAG_DOUBLE_SIDED : 0) |
          (d.material.reactive && (motion || temporal?.debugView === "reactive") ? GPU_DRAW_FLAG_REACTIVE : 0);
        const prevModel = motion ? temporal.previousModel(d) : undefined;
        const prevSkin = motion && d.skinMatrices ? temporal.previousSkin(d) : undefined;
        const submitMotion = prevModel !== undefined && (
          !dynamicMotionOnly ||
          !floatsEqual(d.modelMatrix.data, prevModel.data) ||
          (d.skinMatrices !== undefined && prevSkin !== undefined && !floatsEqual(d.skinMatrices, prevSkin))
        );
        this.gpu.drawMesh(
          d.meshHandle,
          d.modelMatrix.data,
          scratchMaterial,
          d.material.baseColorTexture ?? 0,
          shadowsEnabled && d.castShadows,
          drawFlags,
          d.skinMatrices,
          submitMotion ? prevModel.data : undefined,
          submitMotion ? prevSkin : undefined
        );
        draws++;
        tris += this.meshTris.get(d.meshHandle) ?? 0;
      }

      // Submit shadow casters outside the camera frustum as shadow-only draws so shadows never pop out
      if(shadowsEnabled && pass.shadowCasters) {
        for(let i = 0; i < pass.shadowCasters.length; i++) {
          const d = pass.shadowCasters[i]!;
          if(!d.castShadows || drawnOpaqueInPass.has(d)) continue;
          this.packMaterial(d.material, false, scratchMaterial, d.tint);
          const drawFlags = GPU_DRAW_FLAG_SHADOW_ONLY | (d.material.doubleSided ? GPU_DRAW_FLAG_DOUBLE_SIDED : 0);
          this.gpu.drawMesh(
            d.meshHandle,
            d.modelMatrix.data,
            scratchMaterial,
            d.material.baseColorTexture ?? 0,
            true,
            drawFlags,
            d.skinMatrices
          );
        }
      }

      for(let i = 0; i < pass.transparentMeshes.length; i++) {
        const d = pass.transparentMeshes[i]!;
        if(d.material.custom) {
          drawCustom(d);
          continue;
        }
        this.packMaterial(d.material, shadowsEnabled && d.receiveShadows, scratchMaterial, d.tint);
        const drawFlags = GPU_DRAW_FLAG_ALPHA_BLEND | (d.material.alphaMode === "additive" ? GPU_DRAW_FLAG_ADDITIVE : 0) | (d.material.doubleSided ? GPU_DRAW_FLAG_DOUBLE_SIDED : 0);
        this.gpu.drawMesh(
          d.meshHandle,
          d.modelMatrix.data,
          scratchMaterial,
          d.material.baseColorTexture ?? 0,
          false,
          drawFlags,
          d.skinMatrices
        );
        draws++;
        tris += this.meshTris.get(d.meshHandle) ?? 0;
      }

      if(pass.packedSprites && pass.packedSprites.count > 0) {
        if(this.ensureQuad()) {
          const batch = pass.packedSprites;
          if(this.gpu.drawSprites) {
            this.gpu.drawSprites(SPRITE_QUAD_MESH_ID, batch.count, batch.floats, batch.meta);
            draws += batch.count;
            tris += batch.count * 2;
            packedSpriteCount += batch.count;
          } else {
            const floats = batch.floats;
            const meta = batch.meta;
            scratchMaterial.fill(0, 16);
            scratchMaterial[4] = 0;
            scratchMaterial[5] = 0;
            scratchMaterial[6] = 0;
            scratchMaterial[7] = 0;
            scratchMaterial[8] = 1;
            scratchMaterial[9] = 1; // unlit
            scratchMaterial[10] = 0; // no shadows
            scratchMaterial[11] = 1; // clamp bilinear sampling to sprite uvRect
            scratchMaterial[18] = -2;
            for(let i = 0; i < batch.count; i++) {
              const fOff = i * 24;
              for(let j = 0; j < 16; j++) scratchSpriteModel[j] = floats[fOff + j]!;
              scratchMaterial[0] = floats[fOff + 16]!;
              scratchMaterial[1] = floats[fOff + 17]!;
              scratchMaterial[2] = floats[fOff + 18]!;
              scratchMaterial[3] = floats[fOff + 19]!;
              scratchMaterial[12] = floats[fOff + 20]!;
              scratchMaterial[13] = floats[fOff + 21]!;
              scratchMaterial[14] = floats[fOff + 22]!;
              scratchMaterial[15] = floats[fOff + 23]!;
              const mOff = i * 2;
              this.gpu.drawMesh(
                SPRITE_QUAD_MESH_ID,
                scratchSpriteModel,
                scratchMaterial,
                meta[mOff]!,
                false,
                meta[mOff + 1]!
              );
              draws++;
              tris += 2;
              packedSpriteCount++;
            }
          }
        }
      } else if(pass.sprites.length > 0) {
        if(this.ensureQuad()) {
          scratchMaterial.fill(0, 16);
          scratchMaterial[18] = -2;
          const spriteFlags = GPU_DRAW_FLAG_DOUBLE_SIDED | GPU_DRAW_FLAG_ALPHA_BLEND;
          for(let i = 0; i < pass.sprites.length; i++) {
            const sp = pass.sprites[i]!;
            buildSpriteModelMatrix(sp, scratchSpriteModel);

            const ru0 = sp.uvRect ? sp.uvRect.x : 0;
            const rv0 = sp.uvRect ? sp.uvRect.y : 0;
            const ru1 = sp.uvRect ? sp.uvRect.z : 1;
            const rv1 = sp.uvRect ? sp.uvRect.w : 1;
            const u0 = sp.flipX ? ru1 : ru0;
            const u1 = sp.flipX ? ru0 : ru1;
            const v0 = sp.flipY ? rv1 : rv0;
            const v1 = sp.flipY ? rv0 : rv1;

            scratchMaterial[0] = sp.color.r;
            scratchMaterial[1] = sp.color.g;
            scratchMaterial[2] = sp.color.b;
            scratchMaterial[3] = sp.color.a;
            scratchMaterial[4] = 0;
            scratchMaterial[5] = 0;
            scratchMaterial[6] = 0;
            scratchMaterial[7] = 0;
            scratchMaterial[8] = 1;
            scratchMaterial[9] = 1; // unlit
            scratchMaterial[10] = 0; // no shadows
            scratchMaterial[11] = 1; // clamp bilinear sampling to sprite uvRect
            scratchMaterial[12] = u0;
            scratchMaterial[13] = v0;
            scratchMaterial[14] = u1;
            scratchMaterial[15] = v1;

            this.gpu.drawMesh(
              SPRITE_QUAD_MESH_ID,
              scratchSpriteModel,
              scratchMaterial,
              sp.textureHandle ?? 0,
              false,
              spriteFlags | (sp.blend === "additive" ? GPU_DRAW_FLAG_ADDITIVE : 0)
            );
            draws++;
            tris += 2;
          }
        }
      }
    }

    if(!frameBegun) return false;
    const gizmoVerts = Math.floor(packet.gizmoVertices.length / 7);
    if(gizmoVerts >= 2) {
      this.gpu.drawGizmoLines(packet.gizmoVertices);
      draws++;
    }

    if(this.gpu.drawUiQuads && packet.uiBatches.length > 0) {
      for(let i = 0; i < packet.uiBatches.length; i++) {
        const b = packet.uiBatches[i]!;
        if(b.vertices.length >= 24) {
          this.gpu.drawUiQuads(b.vertices, b.textureId);
          draws++;
          tris += Math.floor(b.vertices.length / 24);
        }
      }
    }

    const saved = this.gpu.endFrame();
    if(saved === false) return false;
    draws -= saved ?? 0;

    stats.drawCalls = draws;
    stats.triangles = tris;
    stats.visibleMeshes = packet.opaqueMeshes.length + packet.transparentMeshes.length + (packet.packedVisibleMeshes ?? 0);
    stats.visibleSprites = packedSpriteCount > 0 ? packedSpriteCount + packet.sprites.length : packet.sprites.length;
    stats.gizmoSegments = Math.floor(gizmoVerts / 2);
    return accepted === passes.length;
  }
}

export function createDefaultRenderBackend(): RenderBackend {
  const gpu = getNativeGpuBinding();
  if(gpu && gpu.isAvailable()) {
    return new NativeGpuRenderBackend(gpu);
  }
  return new HeadlessRenderBackend();
}

export const RenderBackendResource = defineResource<RenderBackend, RenderBackend>("RenderBackend", () => createDefaultRenderBackend());
export const RenderGraphResource = defineResource<RenderGraph, RenderGraph>("RenderGraph", () => new RenderGraph());

export interface GizmoVertexSource {
  drainVertices(): Float32Array
}

export const GizmoSourceResource = defineResource<GizmoVertexSource, GizmoVertexSource>("GizmoSource", () => ({
  drainVertices() { return new Float32Array(0); }
}));

export interface UiOverlaySource {
  drainBatches(): UiQuadBatch[]
}

export const UiOverlaySourceResource = defineResource<UiOverlaySource, UiOverlaySource>("UiOverlaySource", () => ({
  drainBatches() { return []; }
}));
