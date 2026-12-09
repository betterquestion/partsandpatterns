import { defineResource, type Handle } from "../ecs/index.ts";
import { Mat4, type Color, type Vec3 } from "../math/index.ts";
import { getNativeHostGlobal } from "../platform/index.ts";
import type { StandardMaterialData } from "./material.ts";
import { createQuadMesh, packMeshVertices, type MeshData, type TextureData } from "./mesh.ts";

export interface ExtractedCamera {
  readonly kind: "3d" | "2d",
  readonly order: number,
  readonly viewMatrix: Mat4,
  readonly projectionMatrix: Mat4,
  readonly viewProjectionMatrix: Mat4,
  readonly position: Vec3,
  readonly clearColor: Color
}

export interface ExtractedMeshDraw {
  readonly meshHandle: Handle<MeshData>,
  readonly material: StandardMaterialData,
  readonly modelMatrix: Mat4,
  readonly worldPosition: Vec3,
  readonly castShadows: boolean,
  readonly receiveShadows: boolean
}

export interface ExtractedSpriteDraw {
  readonly textureHandle: Handle<any>,
  readonly modelMatrix: Mat4,
  readonly z: number,
  readonly color: Color,
  readonly width: number,
  readonly height: number
}

export interface ExtractedDirectionalLight {
  readonly direction: Vec3,
  readonly color: Color,
  readonly illuminance: number,
  readonly shadows: boolean
}

export interface ExtractedPointLight {
  readonly position: Vec3,
  readonly color: Color,
  readonly intensity: number,
  readonly range: number
}

export interface UiQuadBatch {
  readonly textureId: number,
  readonly vertices: Float32Array
}

export interface RenderFramePacket {
  readonly cameras: ExtractedCamera[],
  readonly opaqueMeshes: ExtractedMeshDraw[],
  readonly transparentMeshes: ExtractedMeshDraw[],
  readonly sprites: ExtractedSpriteDraw[],
  readonly directionalLights: ExtractedDirectionalLight[],
  readonly pointLights: ExtractedPointLight[],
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
  readonly name: string,
  uploadMesh(handle: Handle<MeshData>, mesh: MeshData): void,
  uploadTexture(handle: Handle<TextureData>, texture: TextureData): void,
  renderFrame(packet: RenderFramePacket, stats: RenderStatsData): void
}

export interface RenderNode {
  readonly name: string,
  run(packet: RenderFramePacket, backend: RenderBackend, stats: RenderStatsData): void
}

export class RenderGraph {
  private readonly nodes: RenderNode[] = [];

  addNode(node: RenderNode): this {
    this.nodes.push(node);
    return this;
  }

  insertBefore(targetName: string, node: RenderNode): this {
    const idx = this.nodes.findIndex(n => n.name === targetName);
    if(idx === -1) {
      this.nodes.push(node);
    } else {
      this.nodes.splice(idx, 0, node);
    }
    return this;
  }

  nodeNames(): readonly string[] {
    return this.nodes.map(n => n.name);
  }

  execute(packet: RenderFramePacket, backend: RenderBackend, stats: RenderStatsData): void {
    for(let i = 0; i < this.nodes.length; i++) {
      this.nodes[i]!.run(packet, backend, stats);
    }
  }
}

/** Headless no-op render backend that records draw statistics for unit testing. */
export class HeadlessRenderBackend implements RenderBackend {
  readonly name = "headless";
  readonly uploadedMeshes = new Map<number, MeshData>();
  readonly uploadedTextures = new Map<number, TextureData>();
  lastPacket: RenderFramePacket | null = null;

  uploadMesh(handle: Handle<MeshData>, mesh: MeshData): void {
    this.uploadedMeshes.set(handle, mesh);
  }

  uploadTexture(handle: Handle<TextureData>, texture: TextureData): void {
    this.uploadedTextures.set(handle, texture);
  }

  renderFrame(packet: RenderFramePacket, stats: RenderStatsData): void {
    this.lastPacket = packet;
    let draws = 0;
    let tris = 0;
    const camCount = Math.max(1, packet.cameras.length);
    for(const draw of packet.opaqueMeshes) {
      draws++;
      const mesh = this.uploadedMeshes.get(draw.meshHandle);
      if(mesh) tris += Math.floor(mesh.indexCount / 3);
    }
    for(const draw of packet.transparentMeshes) {
      draws++;
      const mesh = this.uploadedMeshes.get(draw.meshHandle);
      if(mesh) tris += Math.floor(mesh.indexCount / 3);
    }
    draws += packet.sprites.length;
    tris += packet.sprites.length * 2;
    const gizmoVerts = Math.floor(packet.gizmoVertices.length / 7);
    if(gizmoVerts >= 2) draws++;
    for(const batch of packet.uiBatches) {
      if(batch.vertices.length >= 24) {
        draws++;
        tris += Math.floor(batch.vertices.length / 24);
      }
    }

    stats.drawCalls = draws * camCount;
    stats.triangles = tris * camCount;
    stats.visibleMeshes = packet.opaqueMeshes.length + packet.transparentMeshes.length;
    stats.visibleSprites = packet.sprites.length;
    stats.gizmoSegments = Math.floor(gizmoVerts / 2);
  }
}

export interface NativeHostGpuBinding {
  isAvailable(): boolean,
  uploadMesh(meshId: number, vertices: Float32Array, indices: Uint32Array): boolean,
  uploadTexture(texId: number, width: number, height: number, pixels: Uint8Array): boolean,
  beginFrame(
    clearR: number,
    clearG: number,
    clearB: number,
    clearA: number,
    viewProj: Float32Array,
    lightViewProj: Float32Array,
    cameraPos: Float32Array,
    lights: Float32Array
  ): boolean,
  drawMesh(
    meshId: number,
    model: Float32Array,
    material: Float32Array,
    baseTexId?: number,
    castShadows?: boolean
  ): void,
  drawGizmoLines(vertices: Float32Array): void,
  drawUiQuads?(vertices: Float32Array, texId?: number): void,
  endFrame(): void
}

function getNativeGpuBinding(): NativeHostGpuBinding | undefined {
  const host = getNativeHostGlobal() as (ReturnType<typeof getNativeHostGlobal> & { gpu?: NativeHostGpuBinding }) | undefined;
  return host?.gpu;
}

const scratchCameraPos = new Float32Array(4);
// Light uniform layout (16 floats / 64 bytes):
// [0..3]: dirLightDir.xyz, dirIlluminance
// [4..7]: dirLightColor.rgb, ambientBrightness
// [8..11]: ambientColor.rgb, pointIntensity
// [12..15]: pointLightPos.xyz, pointRange
const scratchLights = new Float32Array(16);
// Material uniform layout (12 floats / 48 bytes):
// [0..3]: baseColor.rgba
// [4..7]: emissive.rgb, metallic
// [8..11]: roughness, unlit, 0, 0
const scratchMaterial = new Float32Array(12);

const SPRITE_QUAD_MESH_ID = 0xfffffffe;
const scratchSpriteModel = new Float32Array(16);

/** Native SDL_GPU render backend bridging RenderFramePacket to `__partsAndPatternsHost.gpu`. */
export class NativeGpuRenderBackend implements RenderBackend {
  readonly name = "sdl-gpu";
  private readonly gpu: NativeHostGpuBinding;
  private readonly meshTris = new Map<number, number>();
  private spriteQuadUploaded = false;

  constructor(gpu: NativeHostGpuBinding) {
    this.gpu = gpu;
  }

  uploadMesh(handle: Handle<MeshData>, mesh: MeshData): void {
    const packed = packMeshVertices(mesh);
    this.gpu.uploadMesh(handle, packed, mesh.indices);
    this.meshTris.set(handle, Math.floor(mesh.indexCount / 3));
  }

  uploadTexture(handle: Handle<TextureData>, texture: TextureData): void {
    this.gpu.uploadTexture(handle, texture.width, texture.height, texture.pixels);
  }

  renderFrame(packet: RenderFramePacket, stats: RenderStatsData): void {
    const cam = packet.cameras[0];
    if(!cam) return;

    scratchCameraPos[0] = cam.position.x;
    scratchCameraPos[1] = cam.position.y;
    scratchCameraPos[2] = cam.position.z;
    scratchCameraPos[3] = 1;

    scratchLights.fill(0);
    const dir = packet.directionalLights[0];
    const shadowsEnabled = Boolean(dir && dir.shadows);
    let lightViewProj = Mat4.identity();
    if(dir) {
      scratchLights[0] = dir.direction.x;
      scratchLights[1] = dir.direction.y;
      scratchLights[2] = dir.direction.z;
      scratchLights[3] = Math.min(10, dir.illuminance / 10000);
      scratchLights[4] = dir.color.r;
      scratchLights[5] = dir.color.g;
      scratchLights[6] = dir.color.b;

      if(dir.shadows) {
        const lightPos = dir.direction.scale(-14);
        const up: [number, number, number] = Math.abs(dir.direction.y) > 0.98 ? [0, 0, 1] : [0, 1, 0];
        const lightView = Mat4.lookAt(lightPos, [0, 0, 0], up);
        const lightProj = Mat4.orthographic(-10, 10, -10, 10, 0.5, 40);
        lightViewProj = lightProj.multiply(lightView);
      }
    } else {
      scratchLights[0] = -0.4;
      scratchLights[1] = -1.0;
      scratchLights[2] = -0.5;
      scratchLights[3] = 1.0;
      scratchLights[4] = 1.0;
      scratchLights[5] = 1.0;
      scratchLights[6] = 1.0;
    }
    scratchLights[7] = packet.ambientBrightness;
    scratchLights[8] = packet.ambientColor.r;
    scratchLights[9] = packet.ambientColor.g;
    scratchLights[10] = packet.ambientColor.b;

    const pt = packet.pointLights[0];
    if(pt) {
      scratchLights[11] = pt.intensity / 800;
      scratchLights[12] = pt.position.x;
      scratchLights[13] = pt.position.y;
      scratchLights[14] = pt.position.z;
      scratchLights[15] = pt.range;
    }

    const begun = this.gpu.beginFrame(
      cam.clearColor.r,
      cam.clearColor.g,
      cam.clearColor.b,
      cam.clearColor.a,
      cam.viewProjectionMatrix.data,
      lightViewProj.data,
      scratchCameraPos,
      scratchLights
    );
    if(!begun) return;

    let draws = 0;
    let tris = 0;

    for(let i = 0; i < packet.opaqueMeshes.length; i++) {
      const d = packet.opaqueMeshes[i]!;
      scratchMaterial[0] = d.material.baseColor.r;
      scratchMaterial[1] = d.material.baseColor.g;
      scratchMaterial[2] = d.material.baseColor.b;
      scratchMaterial[3] = d.material.baseColor.a;
      scratchMaterial[4] = d.material.emissive.r;
      scratchMaterial[5] = d.material.emissive.g;
      scratchMaterial[6] = d.material.emissive.b;
      scratchMaterial[7] = d.material.metallic;
      scratchMaterial[8] = d.material.roughness;
      scratchMaterial[9] = d.material.unlit ? 1 : 0;
      scratchMaterial[10] = shadowsEnabled && d.receiveShadows ? 1 : 0;
      scratchMaterial[11] = 0;

      this.gpu.drawMesh(d.meshHandle, d.modelMatrix.data, scratchMaterial, d.material.baseColorTexture ?? 0, shadowsEnabled && d.castShadows);
      draws++;
      tris += this.meshTris.get(d.meshHandle) ?? 0;
    }

    for(let i = 0; i < packet.transparentMeshes.length; i++) {
      const d = packet.transparentMeshes[i]!;
      scratchMaterial[0] = d.material.baseColor.r;
      scratchMaterial[1] = d.material.baseColor.g;
      scratchMaterial[2] = d.material.baseColor.b;
      scratchMaterial[3] = d.material.baseColor.a;
      scratchMaterial[4] = d.material.emissive.r;
      scratchMaterial[5] = d.material.emissive.g;
      scratchMaterial[6] = d.material.emissive.b;
      scratchMaterial[7] = d.material.metallic;
      scratchMaterial[8] = d.material.roughness;
      scratchMaterial[9] = d.material.unlit ? 1 : 0;
      scratchMaterial[10] = shadowsEnabled && d.receiveShadows ? 1 : 0;
      scratchMaterial[11] = 0;

      this.gpu.drawMesh(d.meshHandle, d.modelMatrix.data, scratchMaterial, d.material.baseColorTexture ?? 0, false);
      draws++;
      tris += this.meshTris.get(d.meshHandle) ?? 0;
    }

    if(packet.sprites.length > 0) {
      if(!this.spriteQuadUploaded) {
        const quad = createQuadMesh(1, 1);
        this.gpu.uploadMesh(SPRITE_QUAD_MESH_ID, packMeshVertices(quad), quad.indices);
        this.spriteQuadUploaded = true;
      }
      for(let i = 0; i < packet.sprites.length; i++) {
        const sp = packet.sprites[i]!;
        scratchSpriteModel.set(sp.modelMatrix.data);
        // Scale local X/Y basis by sprite width/height
        scratchSpriteModel[0] = scratchSpriteModel[0]! * sp.width;
        scratchSpriteModel[1] = scratchSpriteModel[1]! * sp.width;
        scratchSpriteModel[2] = scratchSpriteModel[2]! * sp.width;
        scratchSpriteModel[4] = scratchSpriteModel[4]! * sp.height;
        scratchSpriteModel[5] = scratchSpriteModel[5]! * sp.height;
        scratchSpriteModel[6] = scratchSpriteModel[6]! * sp.height;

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
        scratchMaterial[10] = 0;
        scratchMaterial[11] = 0;

        this.gpu.drawMesh(SPRITE_QUAD_MESH_ID, scratchSpriteModel, scratchMaterial, sp.textureHandle ?? 0);
        draws++;
        tris += 2;
      }
    }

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

    this.gpu.endFrame();

    stats.drawCalls = draws;
    stats.triangles = tris;
    stats.visibleMeshes = packet.opaqueMeshes.length + packet.transparentMeshes.length;
    stats.visibleSprites = packet.sprites.length;
    stats.gizmoSegments = Math.floor(gizmoVerts / 2);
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
