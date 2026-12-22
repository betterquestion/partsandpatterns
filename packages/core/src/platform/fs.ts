import type { CursorModeValue } from "./generated/abi.ts";

export interface PlatformFilesystem {
  readAssetBytes(path: string): Promise<Uint8Array>,
  readAssetText(path: string): Promise<string>,
  assetExists(path: string): Promise<boolean>,
  readSaveBytes(path: string): Promise<Uint8Array>,
  writeSaveBytes(path: string, data: Uint8Array): Promise<void>,
  readSaveText(path: string): Promise<string>,
  writeSaveText(path: string, text: string): Promise<void>
}

const WINDOWS_DRIVE_PREFIX_RE = /^[a-zA-Z]:/;

export function assertSafePath(path: string): string {
  if(path.includes("\0")) {
    throw new RangeError(`Invalid or unsafe sandbox path: "${path}"`);
  }
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if(
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    WINDOWS_DRIVE_PREFIX_RE.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw new RangeError(`Invalid or unsafe sandbox path: "${path}"`);
  }
  return normalized;
}

const utf8Encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
const utf8Decoder = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;

/** RFC 3629 UTF-8 encoder fallback for runtimes without global `TextEncoder` (e.g. quickjs-ng). */
export function encodeUtf8Fallback(text: string): Uint8Array {
  const bytes: number[] = [];
  for(let i = 0; i < text.length; i++) {
    let codePoint = text.charCodeAt(i);
    if(codePoint >= 0xd800 && codePoint <= 0xdbff) {
      if(i + 1 < text.length) {
        const low = text.charCodeAt(i + 1);
        if(low >= 0xdc00 && low <= 0xdfff) {
          codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
          i++;
        } else {
          codePoint = 0xfffd;
        }
      } else {
        codePoint = 0xfffd;
      }
    } else if(codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      codePoint = 0xfffd;
    }

    if(codePoint < 0x80) {
      bytes.push(codePoint);
    } else if(codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if(codePoint < 0x10000) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

/** RFC 3629 / WHATWG UTF-8 decoder fallback for runtimes without global `TextDecoder` (e.g. quickjs-ng). */
export function decodeUtf8Fallback(bytes: Uint8Array): string {
  const len = bytes.length;
  let i = 0;
  // Strip leading UTF-8 BOM (0xEF 0xBB 0xBF) to match WHATWG TextDecoder("utf-8")
  if(len >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }

  const chunks: string[] = [];
  const units: number[] = [];

  function flushUnits(): void {
    if(units.length === 0) return;
    chunks.push(String.fromCharCode(...units));
    units.length = 0;
  }

  function pushCodePoint(cp: number): void {
    if(cp <= 0xffff) {
      units.push(cp);
    } else {
      const adj = cp - 0x10000;
      units.push(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    }
    if(units.length >= 4096) {
      flushUnits();
    }
  }

  while(i < len) {
    const b0 = bytes[i]!;
    if(b0 < 0x80) {
      pushCodePoint(b0);
      i++;
    } else if(b0 >= 0xc2 && b0 <= 0xdf) {
      if(i + 1 < len) {
        const b1 = bytes[i + 1]!;
        if((b1 & 0xc0) === 0x80) {
          pushCodePoint(((b0 & 0x1f) << 6) | (b1 & 0x3f));
          i += 2;
          continue;
        }
      }
      pushCodePoint(0xfffd);
      i++;
    } else if(b0 >= 0xe0 && b0 <= 0xef) {
      const lower = b0 === 0xe0 ? 0xa0 : 0x80;
      const upper = b0 === 0xed ? 0x9f : 0xbf;
      if(i + 1 < len) {
        const b1 = bytes[i + 1]!;
        if(b1 >= lower && b1 <= upper) {
          if(i + 2 < len) {
            const b2 = bytes[i + 2]!;
            if((b2 & 0xc0) === 0x80) {
              pushCodePoint(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
              i += 3;
              continue;
            }
          }
          // Maximal subpart: b0 + valid b1 replaced by one U+FFFD
          pushCodePoint(0xfffd);
          i += 2;
          continue;
        }
      }
      pushCodePoint(0xfffd);
      i++;
    } else if(b0 >= 0xf0 && b0 <= 0xf4) {
      const lower = b0 === 0xf0 ? 0x90 : 0x80;
      const upper = b0 === 0xf4 ? 0x8f : 0xbf;
      if(i + 1 < len) {
        const b1 = bytes[i + 1]!;
        if(b1 >= lower && b1 <= upper) {
          if(i + 2 < len) {
            const b2 = bytes[i + 2]!;
            if((b2 & 0xc0) === 0x80) {
              if(i + 3 < len) {
                const b3 = bytes[i + 3]!;
                if((b3 & 0xc0) === 0x80) {
                  pushCodePoint(
                    ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)
                  );
                  i += 4;
                  continue;
                }
              }
              pushCodePoint(0xfffd);
              i += 3;
              continue;
            }
          }
          pushCodePoint(0xfffd);
          i += 2;
          continue;
        }
      }
      pushCodePoint(0xfffd);
      i++;
    } else {
      pushCodePoint(0xfffd);
      i++;
    }
  }

  flushUnits();
  return chunks.join("");
}

export function encodeUtf8(text: string): Uint8Array {
  if(utf8Encoder) return utf8Encoder.encode(text);
  return encodeUtf8Fallback(text);
}

export function decodeUtf8(bytes: Uint8Array): string {
  if(utf8Decoder) return utf8Decoder.decode(bytes);
  return decodeUtf8Fallback(bytes);
}

/** In-memory sandboxed filesystem for headless unit tests and mocks. */
export class MemoryFilesystem implements PlatformFilesystem {
  private readonly assets = new Map<string, Uint8Array>();
  private readonly saves = new Map<string, Uint8Array>();

  constructor(initialAssets?: Record<string, string | Uint8Array>) {
    if(initialAssets) {
      for(const [k, v] of Object.entries(initialAssets)) {
        this.setAsset(k, v);
      }
    }
  }

  setAsset(path: string, content: string | Uint8Array): void {
    const safe = assertSafePath(path);
    this.assets.set(safe, typeof content === "string" ? encodeUtf8(content) : new Uint8Array(content));
  }

  deleteAsset(path: string): boolean {
    return this.assets.delete(assertSafePath(path));
  }

  async readAssetBytes(path: string): Promise<Uint8Array> {
    const safe = assertSafePath(path);
    const data = this.assets.get(safe);
    if(!data) throw new Error(`Asset not found: "${safe}"`);
    return new Uint8Array(data);
  }

  async readAssetText(path: string): Promise<string> {
    return decodeUtf8(await this.readAssetBytes(path));
  }

  async assetExists(path: string): Promise<boolean> {
    const safe = assertSafePath(path);
    return this.assets.has(safe);
  }

  async readSaveBytes(path: string): Promise<Uint8Array> {
    const safe = assertSafePath(path);
    const data = this.saves.get(safe);
    if(!data) throw new Error(`Save file not found: "${safe}"`);
    return new Uint8Array(data);
  }

  async writeSaveBytes(path: string, data: Uint8Array): Promise<void> {
    const safe = assertSafePath(path);
    this.saves.set(safe, new Uint8Array(data));
  }

  async readSaveText(path: string): Promise<string> {
    return decodeUtf8(await this.readSaveBytes(path));
  }

  async writeSaveText(path: string, text: string): Promise<void> {
    await this.writeSaveBytes(path, encodeUtf8(text));
  }
}

export interface NativeHostFsBinding {
  readAssetBytes(path: string): Uint8Array,
  readAssetText(path: string): string,
  readAssetBytesAsync?(path: string): Promise<Uint8Array>,
  assetExists(path: string): boolean,
  readSaveBytes(path: string): Uint8Array,
  writeSaveBytes(path: string, data: Uint8Array): void
}

export interface NativeHostHttpRequestInit {
  readonly headers?: Record<string, string>,
  readonly body?: Uint8Array | string,
  readonly timeoutMs?: number,
  readonly connectTimeoutMs?: number,
  readonly maxResponseBytes?: number
}

export interface NativeHostHttpCompletion {
  readonly requestId: number,
  readonly status?: number,
  readonly statusText?: string,
  readonly headers?: Record<string, string>,
  readonly body?: Uint8Array,
  readonly error?: string
}

export interface NativeHostHttpBinding {
  request(method: string, url: string, options?: NativeHostHttpRequestInit): number,
  poll(): readonly NativeHostHttpCompletion[],
  cancel(requestId: number): void
}

export interface NativeHostAddonsBinding {
  has(name: string): boolean,
  list(): readonly string[],
  invoke(
    name: string,
    op: number,
    inBuf?: ArrayBuffer | ArrayBufferView | null,
    outBuf?: ArrayBuffer | ArrayBufferView | null
  ): number
}

export interface NativeGpuProfile {
  readonly frame: number,
  readonly passes: ReadonlyArray<{ name: string, durationMs: number }>
}

export interface NativeHostGpuBinding {
  shaderFormat?(): "spirv" | "msl" | "dxil",
  uploadShader?(info: Uint32Array, code: Uint8Array, vertex: Uint8Array): boolean,
  uploadStorage?(id: number, data: Uint8Array): boolean,
  deleteShader?(id: number): void,
  deleteStorage?(id: number): void,
  drawCustom?(bindings: Uint32Array, uniforms: Uint8Array, model: Float32Array, previous?: Float32Array): boolean,
  dispatchCompute?(bindings: Uint32Array, uniforms: Uint8Array): boolean,
  beginUploads?(): boolean,
  endUploads?(commit: boolean): boolean,
  profileFrame?(frame: number): void,
  pollProfile?(wait: boolean): NativeGpuProfile | null,
  isAvailable(): boolean,
  uploadMesh(meshId: number, vertices: Float32Array, indices: Uint32Array, influences?: Float32Array): boolean,
  uploadTexture(texId: number, width: number, height: number, pixels: Uint8Array): boolean,
  deleteMesh?(meshId: number): boolean,
  createRenderTexture?(texId: number, width: number, height: number): boolean,
  setCameraTarget?(texId: number): boolean,
  deleteTexture?(texId: number): boolean,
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
  beginCamera?(
    clearColorTarget: boolean,
    clearR: number,
    clearG: number,
    clearB: number,
    clearA: number,
    viewProj: Float32Array,
    lightViewProj: Float32Array,
    cameraPos: Float32Array,
    lights: Float32Array
  ): boolean,
  setTemporalView?(motion: boolean, matrices: Float32Array, reactive?: boolean): void,
  setPostFx?(
    bloomIntensity: number,
    bloomThreshold: number,
    exposure: number,
    saturation: number,
    tonemapMode: number,
    fxaa?: boolean,
    renderScale?: number,
    fsr1?: boolean
  ): void,
  drawMesh(
    meshId: number,
    model: Float32Array,
    material: Float32Array,
    baseTexId?: number,
    castShadows?: boolean,
    drawFlags?: number,
    skinMatrices?: Float32Array,
    previousModel?: Float32Array,
    previousSkin?: Float32Array
  ): void,
  drawMeshes?(
    count: number,
    packedFloats: Float32Array,
    packedMeta: Uint32Array,
    materialCount: number,
    materialFloats: Float32Array,
    materialMeta: Uint32Array,
    shadowsEnabled: boolean
  ): number,
  drawSprites?(meshId: number, count: number, floats: Float32Array, meta: Uint32Array): void,
  drawGizmoLines(vertices: Float32Array): void,
  drawUiQuads?(vertices: Float32Array, texId?: number): void,
  endFrame(): void | number | false
}

export interface NativeHostImageBinding {
  decode(data: Uint8Array): { readonly width: number, readonly height: number, readonly pixels: Uint8Array }
}

export interface NativeHostGltfParsedMesh {
  readonly morphTargets?: ReadonlyArray<{
    readonly positions?: Float32Array,
    readonly normals?: Float32Array,
    readonly tangents?: Float32Array
  }>,
  readonly positions: Float32Array,
  readonly normals: Float32Array,
  readonly uvs: Float32Array,
  readonly tangents?: Float32Array,
  readonly indices: Uint32Array,
  readonly materialIndex?: number
}

export interface NativeHostGltfMaterial {
  readonly name: string,
  readonly baseColorFactor: readonly [number, number, number, number],
  readonly emissiveFactor: readonly [number, number, number],
  readonly metallicFactor: number,
  readonly roughnessFactor: number,
  readonly alphaMode: "opaque" | "mask" | "blend",
  readonly alphaCutoff: number,
  readonly normalScale: number,
  readonly occlusionStrength: number,
  readonly doubleSided: boolean,
  readonly unlit: boolean,
  readonly baseColorImageIndex: number,
  readonly metallicRoughnessImageIndex: number,
  readonly normalImageIndex: number,
  readonly occlusionImageIndex: number,
  readonly emissiveImageIndex: number
}

export interface NativeHostGltfImage {
  readonly name: string,
  readonly uri: string | null,
  readonly mimeType: string | null,
  readonly bytes: Uint8Array | null
}

export interface NativeHostGltfNode {
  readonly name: string,
  readonly parentIndex: number,
  readonly meshIndex: number,
  readonly translation: readonly [number, number, number],
  readonly rotation: readonly [number, number, number, number],
  readonly scale: readonly [number, number, number],
  readonly children: readonly number[]
}

export interface NativeHostGltfSceneDef {
  readonly name: string,
  readonly rootNodes: readonly number[]
}

export interface NativeHostGltfParsedScene {
  readonly defaultSceneIndex: number,
  readonly meshes: ReadonlyArray<{
    readonly name: string,
    readonly primitives: readonly NativeHostGltfParsedMesh[]
  }>,
  readonly materials: readonly NativeHostGltfMaterial[],
  readonly images: readonly NativeHostGltfImage[],
  readonly nodes: readonly NativeHostGltfNode[],
  readonly scenes: readonly NativeHostGltfSceneDef[]
}

export interface NativeHostGltfBinding {
  parseMesh(
    data: Uint8Array,
    meshIndex?: number,
    primitiveIndex?: number,
    externalBuffers?: Record<string, Uint8Array>
  ): NativeHostGltfParsedMesh,
  parseScene(
    data: Uint8Array,
    externalBuffers?: Record<string, Uint8Array>
  ): NativeHostGltfParsedScene
}

export interface NativeHostFontInfo {
  readonly familyName: string,
  readonly styleName: string,
  readonly hasHarfBuzz: boolean
}

export interface NativeHostFontMetrics {
  readonly ascent: number,
  readonly descent: number,
  readonly height: number,
  readonly lineSkip: number
}

export interface NativeHostTextMeasure {
  readonly width: number,
  readonly height: number,
  readonly ascent: number,
  readonly descent: number,
  readonly lineSkip: number
}

export interface NativeHostTextRaster {
  readonly width: number,
  readonly height: number,
  readonly logicalWidth: number,
  readonly logicalHeight: number,
  readonly pixels: Uint8Array
}

export interface NativeHostFontBinding {
  isAvailable(): boolean,
  hasHarfBuzz(): boolean,
  loadFont(fontId: number, bytes: Uint8Array): NativeHostFontInfo,
  freeFont(fontId: number): boolean,
  getMetrics(fontId: number, fontSize: number, dpiScale?: number, style?: number): NativeHostFontMetrics | null,
  measureText(
    fontId: number,
    text: string,
    fontSize: number,
    dpiScale?: number,
    style?: number,
    wrapWidth?: number
  ): NativeHostTextMeasure | null,
  renderText(
    fontId: number,
    text: string,
    fontSize: number,
    dpiScale?: number,
    style?: number,
    align?: number,
    wrapWidth?: number
  ): NativeHostTextRaster
}

export interface NativeHostAudioBinding {
  isAvailable(): boolean,
  freeClip?(clipId: number): boolean,
  uploadClip(clipId: number, samples: Float32Array, sampleRate: number, channels: number): boolean,
  decodeWav(bytes: Uint8Array): { sampleRate: number, channels: number, samples: Float32Array },
  play(voiceId: number, clipId: number, volume: number, pitch: number, pan: number, loop: boolean): boolean,
  updateVoice(voiceId: number, volume: number, pitch: number, pan: number, loop?: boolean): void,
  pauseVoice?(voiceId: number): void,
  resumeVoice?(voiceId: number): boolean,
  isPlaying(voiceId: number): boolean,
  stop(voiceId: number): void,
  setPaused(paused: boolean): void
}

export interface NativeHostWindowMetrics {
  readonly logicalWidth: number,
  readonly logicalHeight: number,
  readonly pixelWidth: number,
  readonly pixelHeight: number,
  readonly dpiScale: number,
  readonly displayScale?: number
}

export interface NativeHostCapabilityReport {
  readonly name: string,
  readonly supported: boolean,
  readonly reason?: string,
  readonly detail?: string
}

export interface NativeHostRuntimeInfo {
  readonly os: string,
  readonly arch: string,
  readonly gpuBackend: string,
  readonly gpuDevice?: string,
  readonly gpuDriver?: string,
  readonly shaderFormats: number,
  readonly fp16: boolean
}

export interface NativeHostCModuleExport {
  readonly moduleId: string,
  readonly name: string
}

export interface NativeHostCModulesBinding {
  bind(moduleId: string, name: string): (...args: unknown[]) => unknown,
  has(moduleId: string, name: string): boolean,
  list(): readonly NativeHostCModuleExport[]
}

export interface NativeHostCapabilitiesBinding {
  has(name: string): boolean,
  inspect(name: string): NativeHostCapabilityReport | null,
  list(): readonly NativeHostCapabilityReport[],
  runtime(): NativeHostRuntimeInfo
}

export interface NativeHostGlobal {
  readonly propagateTransforms?: (position: Float32Array, rotation: Float32Array, scale: Float32Array, global: Float32Array, parents: Float32Array, changed: Uint32Array, ticks: Uint32Array, parentTicks: Uint32Array, last: number, now: number, first: boolean, rows: Uint32Array) => number,
  readonly nowMs?: () => number,
  /** Writes the cumulative QuickJS allocation count and requested bytes to out[0] and out[1]. Only hosts run with --count-allocations have it. */
  readonly readAllocations?: (out: Float64Array) => void,
  readonly abiVersion: number,
  readonly jsRuntime: string,
  readonly sdlVersion?: string,
  readonly fs: NativeHostFsBinding,
  readonly http?: NativeHostHttpBinding,
  readonly gpu?: NativeHostGpuBinding,
  readonly image?: NativeHostImageBinding,
  readonly font?: NativeHostFontBinding,
  readonly gltf?: NativeHostGltfBinding,
  readonly propagateVisibility?: (modes: Uint8Array, parents: Uint32Array, offset: number, count: number, visible: Uint8Array, ticks: Uint32Array, now: number) => void,
  readonly extractMeshes?: (count: number, casters: boolean, matrices: Float32Array, bounds: Float32Array, planes: Float32Array, visible: Uint8Array, rows: Uint32Array, cameraLayers: Uint32Array) => number,
  readonly extractPackedMeshes?: (
    count: number,
    casts: boolean,
    receives: boolean,
    matrices: Float32Array,
    worldBounds: Float32Array | null,
    visible: Uint8Array,
    meshIds: Uint32Array,
    tints: Float32Array,
    materialIds: Uint32Array,
    materialMeta: Uint32Array,
    layers: Uint32Array | null,
    planes: Float32Array,
    cameraLayers: Uint32Array,
    camIndex: number,
    flags: number,
    packedCameraMask: number,
    outOffset: number,
    outFloats: Float32Array,
    outMeta: Uint32Array,
    outFallbackRows: Uint32Array | null,
    outCounts: Uint32Array,
    meshTableHandles: Uint32Array | null,
    meshTableBounds: Float32Array | null,
    matTableHandles: Uint32Array,
    matTableIndices: Uint32Array
  ) => void,
  readonly sortPackedMeshes?: (
    count: number,
    floats: Float32Array,
    meta: Uint32Array
  ) => void,
  readonly extractSprites?: (
    count: number,
    matrices: Float32Array,
    visible: Uint8Array,
    textures: Uint32Array,
    colors: Float32Array,
    widths: Float32Array,
    heights: Float32Array,
    anchors: Float32Array,
    uvRects: Float32Array,
    flipX: Uint8Array,
    flipY: Uint8Array,
    layers: Uint32Array | null,
    planes: Float32Array,
    camLayers: number,
    camMode: Float32Array,
    outOffset: number,
    outFloats: Float32Array,
    outMeta: Uint32Array,
    outSortKeys: Float32Array
  ) => number,
  readonly sortPackedSprites?: (
    count: number,
    floats: Float32Array,
    meta: Uint32Array,
    sortKeys: Float32Array
  ) => void,
  readonly audio?: NativeHostAudioBinding,
  readonly addons?: NativeHostAddonsBinding,
  readonly cModules?: NativeHostCModulesBinding,
  readonly capabilities?: NativeHostCapabilitiesBinding,
  requestQuit?(): void,
  getWindowSize?(): { readonly width: number, readonly height: number },
  getWindowMetrics?(): NativeHostWindowMetrics,
  setCursorMode?(mode: CursorModeValue): boolean,
  getCursorMode?(): CursorModeValue,
  rumbleGamepad?(gamepadId: number, lowFrequency: number, highFrequency: number, durationMs: number): boolean,
  setTextInputEnabled?(enabled: boolean): boolean,
  getClipboardText?(): string,
  setClipboardText?(text: string): boolean,
  sumFloat32Buffer(buf: Float32Array): number
}

export function getNativeHostGlobal(): NativeHostGlobal | undefined {
  return (globalThis as { __partsAndPatternsHost?: NativeHostGlobal }).__partsAndPatternsHost;
}

/** Filesystem adapter backed by the native quickjs-ng host's sandboxed C bindings (uses worker thread when available). */
export class NativeHostFilesystem implements PlatformFilesystem {
  private readonly binding: NativeHostFsBinding;

  constructor(binding: NativeHostFsBinding) {
    this.binding = binding;
  }

  async readAssetBytes(path: string): Promise<Uint8Array> {
    const safe = assertSafePath(path);
    if(this.binding.readAssetBytesAsync) {
      return await this.binding.readAssetBytesAsync(safe);
    }
    return this.binding.readAssetBytes(safe);
  }

  async readAssetText(path: string): Promise<string> {
    if(this.binding.readAssetBytesAsync) {
      return decodeUtf8(await this.readAssetBytes(path));
    }
    return this.binding.readAssetText(assertSafePath(path));
  }

  async assetExists(path: string): Promise<boolean> {
    return this.binding.assetExists(assertSafePath(path));
  }

  async readSaveBytes(path: string): Promise<Uint8Array> {
    return this.binding.readSaveBytes(assertSafePath(path));
  }

  async writeSaveBytes(path: string, data: Uint8Array): Promise<void> {
    this.binding.writeSaveBytes(assertSafePath(path), data);
  }

  async readSaveText(path: string): Promise<string> {
    return decodeUtf8(await this.readSaveBytes(path));
  }

  async writeSaveText(path: string, text: string): Promise<void> {
    await this.writeSaveBytes(path, encodeUtf8(text));
  }
}
