import { defineEvent, Feature, PreUpdate, system, type Game } from "../app/index.ts";
import { defineResource, type Handle, type ResourceToken, type World } from "../ecs/index.ts";
import { PlatformResource, type PlatformFilesystem } from "../platform/index.ts";

const HANDLE_INDEX_MASK = 0xfffff; // 20-bit index (up to 1,048,575)
const HANDLE_GEN_SHIFT = 20; // 12-bit generation (1..4095)
const HANDLE_GEN_MASK = 0xfff;

export const NULL_HANDLE = 0 as Handle<never>;

export function packHandle<T>(index: number, generation: number): Handle<T> {
  const gen = generation & HANDLE_GEN_MASK;
  return (((gen << HANDLE_GEN_SHIFT) | (index & HANDLE_INDEX_MASK)) >>> 0) as Handle<T>;
}

export function handleIndex(handle: Handle<any>): number {
  return (handle >>> 0) & HANDLE_INDEX_MASK;
}

export function handleGeneration(handle: Handle<any>): number {
  return (handle >>> HANDLE_GEN_SHIFT) & HANDLE_GEN_MASK;
}

function nextHandleGeneration(gen: number): number {
  const next = (gen + 1) & HANDLE_GEN_MASK;
  return next === 0 ? 1 : next;
}

export interface AssetType<T = unknown> {
  readonly __kind: "asset-type",
  readonly id: number,
  readonly name: string,
  readonly storeToken: ResourceToken<AssetStore<T>, AssetStore<T>>,
  readonly __type?: T
}

let nextAssetTypeId = 1;

export function defineAssetType<T>(name: string): AssetType<T> {
  const id = nextAssetTypeId++;
  const storeToken = defineResource<AssetStore<T>, AssetStore<T>>(`Assets<${name}>`);
  return {
    __kind: "asset-type",
    id,
    name,
    storeToken
  };
}

export function Assets<T>(type: AssetType<T>): ResourceToken<AssetStore<T>, AssetStore<T>> {
  return type.storeToken;
}

export type AssetLoadState = "loading" | "loaded" | "failed" | "unknown";

export interface AssetEventData {
  readonly kind: "created" | "modified" | "removed" | "failed",
  readonly assetType: string,
  readonly handle: Handle<any>,
  readonly path?: string,
  readonly error?: Error
}

export const AssetEvent = defineEvent<AssetEventData>("AssetEvent");

interface AssetSlot<T> {
  generation: number,
  alive: boolean,
  loaded: boolean,
  refCount: number,
  value: T | undefined,
  path: string | undefined
}

export class AssetStore<T = unknown> {
  readonly type: AssetType<T>;
  private readonly slots: Array<AssetSlot<T>> = [
    // index 0 reserved for NULL_HANDLE
    { generation: 0, alive: false, loaded: false, refCount: 0, value: undefined, path: undefined }
  ];
  private readonly freeList: number[] = [];
  private readonly dirty = new Set<Handle<T>>();
  private readonly onEvent?: (event: AssetEventData) => void;

  constructor(type: AssetType<T>, onEvent?: (event: AssetEventData) => void) {
    this.type = type;
    this.onEvent = onEvent;
  }

  private getLiveSlot(handle: Handle<T>): AssetSlot<T> | undefined {
    const idx = handleIndex(handle);
    if(idx === 0 || idx >= this.slots.length) return undefined;
    const slot = this.slots[idx]!;
    if(!slot.alive || slot.generation !== handleGeneration(handle)) return undefined;
    return slot;
  }

  _reserve(path?: string): Handle<T> {
    let idx: number;
    if(this.freeList.length > 0) {
      idx = this.freeList.pop()!;
      const slot = this.slots[idx]!;
      slot.alive = true;
      slot.loaded = false;
      slot.refCount = 1;
      slot.value = undefined;
      slot.path = path;
      return packHandle<T>(idx, slot.generation);
    }
    idx = this.slots.length;
    this.slots.push({
      generation: 1,
      alive: true,
      loaded: false,
      refCount: 1,
      value: undefined,
      path
    });
    return packHandle<T>(idx, 1);
  }

  _fulfill(handle: Handle<T>, value: T, isReload: boolean): boolean {
    const slot = this.getLiveSlot(handle);
    if(!slot) return false;
    slot.value = value;
    slot.loaded = true;
    this.dirty.add(handle);
    this.onEvent?.({
      kind: isReload ? "modified" : "created",
      assetType: this.type.name,
      handle,
      path: slot.path
    });
    return true;
  }

  add(value: T): Handle<T> {
    const handle = this._reserve();
    this._fulfill(handle, value, false);
    return handle;
  }

  get(handle: Handle<T>): T | undefined {
    const slot = this.getLiveSlot(handle);
    if(!slot || !slot.loaded) return undefined;
    return slot.value;
  }

  getMut(handle: Handle<T>): T | undefined {
    const slot = this.getLiveSlot(handle);
    if(!slot || !slot.loaded) return undefined;
    this.dirty.add(handle);
    this.onEvent?.({
      kind: "modified",
      assetType: this.type.name,
      handle,
      path: slot.path
    });
    return slot.value;
  }

  has(handle: Handle<T>): boolean {
    const slot = this.getLiveSlot(handle);
    return slot !== undefined && slot.loaded;
  }

  retain(handle: Handle<T>): Handle<T> {
    const slot = this.getLiveSlot(handle);
    if(slot) slot.refCount++;
    return handle;
  }

  weak(handle: Handle<T>): Handle<T> {
    return handle;
  }

  release(handle: Handle<T>): boolean {
    const slot = this.getLiveSlot(handle);
    if(!slot) return false;
    slot.refCount--;
    if(slot.refCount <= 0) {
      return this.remove(handle);
    }
    return false;
  }

  refCount(handle: Handle<T>): number {
    return this.getLiveSlot(handle)?.refCount ?? 0;
  }

  remove(handle: Handle<T>): boolean {
    const idx = handleIndex(handle);
    const slot = this.getLiveSlot(handle);
    if(!slot) return false;
    const path = slot.path;
    slot.alive = false;
    slot.loaded = false;
    slot.refCount = 0;
    slot.value = undefined;
    slot.path = undefined;
    slot.generation = nextHandleGeneration(slot.generation);
    this.freeList.push(idx);
    this.dirty.delete(handle);
    this.onEvent?.({
      kind: "removed",
      assetType: this.type.name,
      handle,
      path
    });
    return true;
  }

  isDirty(handle: Handle<T>): boolean {
    return this.dirty.has(handle);
  }

  dirtyHandles(): ReadonlyArray<Handle<T>> {
    return Array.from(this.dirty);
  }

  clearDirty(): void {
    this.dirty.clear();
  }
}

export interface ParsedAssetPath {
  readonly filePath: string,
  readonly subAsset: string | undefined
}

export function parseAssetPath(path: string): ParsedAssetPath {
  const hashIdx = path.indexOf("#");
  if(hashIdx === -1) {
    return { filePath: path, subAsset: undefined };
  }
  return {
    filePath: path.slice(0, hashIdx),
    subAsset: path.slice(hashIdx + 1) || undefined
  };
}

export type AssetLoader<T> = (path: string, fs: PlatformFilesystem) => Promise<T>;

interface PendingCompletion {
  readonly type: AssetType<any>,
  readonly handle: Handle<any>,
  readonly path: string,
  readonly isReload: boolean,
  readonly value?: unknown,
  readonly error?: Error
}

interface TrackedAsset {
  readonly type: AssetType<any>,
  readonly handle: Handle<any>,
  readonly path: string,
  state: AssetLoadState,
  waiters: Array<{ resolve: (val: any) => void, reject: (err: Error) => void }>
}

export class AssetServerImpl {
  private readonly world: World;
  private readonly fs: PlatformFilesystem;
  private readonly loaders = new Map<number, AssetLoader<any>>();
  private readonly byKey = new Map<string, TrackedAsset>();
  private readonly byHandle = new Map<string, TrackedAsset>();
  private readonly byPath = new Map<string, TrackedAsset[]>();
  private readonly pending: PendingCompletion[] = [];

  constructor(world: World, fs: PlatformFilesystem) {
    this.world = world;
    this.fs = fs;
  }

  private emitAssetEvent(event: AssetEventData): void {
    const store = this.world.getResource(AssetEvent.resourceToken);
    store?.send(event);
  }

  ensureStore<T>(type: AssetType<T>): AssetStore<T> {
    let store = this.world.getResource(type.storeToken);
    if(!store) {
      store = new AssetStore<T>(type, evt => this.emitAssetEvent(evt));
      this.world.insertResource(type.storeToken, store);
    }
    return store;
  }

  registerLoader<T>(type: AssetType<T>, loader: AssetLoader<T>): this {
    this.ensureStore(type);
    this.loaders.set(type.id, loader);
    return this;
  }

  add<T>(type: AssetType<T>, value: T): Handle<T> {
    return this.ensureStore(type).add(value);
  }

  load<T>(type: AssetType<T>, path: string): Handle<T> {
    const key = `${type.id}:${path}`;
    const existing = this.byKey.get(key);
    if(existing) {
      const store = this.ensureStore(type);
      store.retain(existing.handle as Handle<T>);
      return existing.handle as Handle<T>;
    }

    const loader = this.loaders.get(type.id);
    if(!loader) {
      throw new Error(`No asset loader registered for asset type "${type.name}"`);
    }

    const store = this.ensureStore(type);
    const handle = store._reserve(path);
    const tracked: TrackedAsset = {
      type,
      handle,
      path,
      state: "loading",
      waiters: []
    };

    this.byKey.set(key, tracked);
    this.byHandle.set(`${type.id}:${handle}`, tracked);
    const { filePath } = parseAssetPath(path);
    let pathList = this.byPath.get(filePath);
    if(!pathList) {
      pathList = [];
      this.byPath.set(filePath, pathList);
    }
    pathList.push(tracked);

    this.startLoad(tracked, loader, false);
    return handle;
  }

  private startLoad(tracked: TrackedAsset, loader: AssetLoader<any>, isReload: boolean): void {
    loader(tracked.path, this.fs).then(
      value => {
        this.pending.push({
          type: tracked.type,
          handle: tracked.handle,
          path: tracked.path,
          isReload,
          value
        });
      },
      err => {
        this.pending.push({
          type: tracked.type,
          handle: tracked.handle,
          path: tracked.path,
          isReload,
          error: err instanceof Error ? err : new Error(String(err))
        });
      }
    );
  }

  async reload(path: string): Promise<void> {
    const list = this.byPath.get(path);
    if(!list || list.length === 0) return;

    const promises: Array<Promise<void>> = [];
    for(const tracked of list) {
      const loader = this.loaders.get(tracked.type.id);
      if(!loader) continue;
      promises.push(
        loader(tracked.path, this.fs).then(
          value => {
            this.pending.push({
              type: tracked.type,
              handle: tracked.handle,
              path: tracked.path,
              isReload: true,
              value
            });
          },
          err => {
            this.pending.push({
              type: tracked.type,
              handle: tracked.handle,
              path: tracked.path,
              isReload: true,
              error: err instanceof Error ? err : new Error(String(err))
            });
          }
        )
      );
    }
    await Promise.all(promises);
  }

  loadState<T>(type: AssetType<T>, handle: Handle<T>): AssetLoadState {
    const tracked = this.byHandle.get(`${type.id}:${handle}`);
    if(tracked) return tracked.state;
    const store = this.world.getResource(type.storeToken);
    return store?.has(handle) ? "loaded" : "unknown";
  }

  ready<T>(type: AssetType<T>, handle: Handle<T>): Promise<T> {
    const store = this.ensureStore(type);
    const existing = store.get(handle);
    if(existing !== undefined) {
      return Promise.resolve(existing);
    }
    const tracked = this.byHandle.get(`${type.id}:${handle}`);
    if(!tracked) {
      return Promise.reject(new Error(`Unknown asset handle ${handle} for "${type.name}"`));
    }
    if(tracked.state === "failed") {
      return Promise.reject(new Error(`Asset "${tracked.path}" failed to load`));
    }
    return new Promise<T>((resolve, reject) => {
      tracked.waiters.push({ resolve, reject });
    });
  }

  processPending(): number {
    if(this.pending.length === 0) return 0;
    const items = this.pending.splice(0, this.pending.length);
    for(let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const tracked = this.byHandle.get(`${item.type.id}:${item.handle}`);
      const store = this.ensureStore(item.type);

      if(item.error) {
        if(tracked) {
          tracked.state = "failed";
          const waiters = tracked.waiters.splice(0, tracked.waiters.length);
          for(const w of waiters) w.reject(item.error);
        }
        this.emitAssetEvent({
          kind: "failed",
          assetType: item.type.name,
          handle: item.handle,
          path: item.path,
          error: item.error
        });
      } else {
        store._fulfill(item.handle, item.value, item.isReload);
        if(tracked) {
          tracked.state = "loaded";
          const waiters = tracked.waiters.splice(0, tracked.waiters.length);
          for(const w of waiters) w.resolve(item.value);
        }
      }
    }
    return items.length;
  }
}

export const AssetServer = defineResource<AssetServerImpl, AssetServerImpl>("AssetServer");
export type AssetServer = AssetServerImpl;

export const TextAsset = defineAssetType<string>("Text");
export const JsonAsset = defineAssetType<unknown>("Json");
export const BytesAsset = defineAssetType<Uint8Array>("Bytes");

export class AssetFeature extends Feature {
  build(game: Game): void {
    game.addEvent(AssetEvent);

    let platform = game.world.getResource(PlatformResource);
    if(!platform) {
      platform = PlatformResource.defaultFactory!();
      game.insertResource(PlatformResource, platform);
    }

    const server = new AssetServerImpl(game.world, platform.fs);
    server.registerLoader(TextAsset, (path, fs) => fs.readAssetText(path));
    server.registerLoader(JsonAsset, async (path, fs) => JSON.parse(await fs.readAssetText(path)) as unknown);
    server.registerLoader(BytesAsset, (path, fs) => fs.readAssetBytes(path));

    game.insertResource(AssetServer, server);

    let reloadHandlerRegistered = false;
    game.addSystem(
      PreUpdate,
      system({ assets: AssetServer }, ({ assets }) => {
        if(!reloadHandlerRegistered) {
          reloadHandlerRegistered = true;
          (globalThis as { __partsAndPatternsAssetReloadHandler?: (path: string) => void }).__partsAndPatternsAssetReloadHandler = path => {
            void assets.reload(path);
          };
        }
        assets.processPending();
      }).named("AssetFeature::processPending")
    );
  }
}
