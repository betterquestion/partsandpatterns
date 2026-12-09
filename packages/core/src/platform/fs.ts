export interface PlatformFilesystem {
  readAssetBytes(path: string): Promise<Uint8Array>,
  readAssetText(path: string): Promise<string>,
  assetExists(path: string): Promise<boolean>,
  readSaveBytes(path: string): Promise<Uint8Array>,
  writeSaveBytes(path: string, data: Uint8Array): Promise<void>,
  readSaveText(path: string): Promise<string>,
  writeSaveText(path: string, text: string): Promise<void>
}

function assertSafePath(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if(normalized.length === 0 || normalized.startsWith("/") || normalized.split("/").includes("..")) {
    throw new RangeError(`Invalid or unsafe sandbox path: "${path}"`);
  }
  return normalized;
}

const utf8Encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
const utf8Decoder = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;

export function encodeUtf8(text: string): Uint8Array {
  if(utf8Encoder) return utf8Encoder.encode(text);
  const bytes: number[] = [];
  for(let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if(code < 0x80) {
      bytes.push(code);
    } else if(code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

export function decodeUtf8(bytes: Uint8Array): string {
  if(utf8Decoder) return utf8Decoder.decode(bytes);
  let out = "";
  for(let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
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

export interface NativeHostHttpCompletion {
  readonly requestId: number,
  readonly status?: number,
  readonly body?: Uint8Array,
  readonly error?: string
}

export interface NativeHostHttpBinding {
  request(method: string, url: string): number,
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

export interface NativeHostGlobal {
  readonly abiVersion: number,
  readonly jsRuntime: string,
  readonly sdlVersion?: string,
  readonly fs: NativeHostFsBinding,
  readonly http?: NativeHostHttpBinding,
  readonly addons?: NativeHostAddonsBinding,
  requestQuit?(): void,
  getWindowSize?(): { readonly width: number, readonly height: number },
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
