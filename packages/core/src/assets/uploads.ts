import type { Handle } from "../ecs/index.ts";
import type { AssetStore } from "./index.ts";

/** Tracks which backend owns each successful upload, including across backend swaps. */
export class AssetUploads<T, B extends object> {
  private owner?: B;
  private readonly uploaded = new Set<Handle<T>>();
  private readonly staged = new Set<Handle<T>>();
  private readonly pending = new Set<Handle<T>>();
  private readonly unsubscribe: () => void;

  constructor(
    private readonly store: AssetStore<T>,
    private readonly upload: (backend: B, handle: Handle<T>, data: T) => boolean | void,
    private readonly dispose: (backend: B, handle: Handle<T>) => void
  ) {
    this.unsubscribe = store.onUnload(({ handle }) => {
      this.pending.delete(handle);
      this.staged.delete(handle);
      if(this.uploaded.delete(handle) && this.owner) this.dispose(this.owner, handle);
    });
  }

  sync(backend: B, defer = false) {
    if(this.owner !== backend) {
      if(this.owner) {
        for(const handle of this.uploaded) {
          this.dispose(this.owner, handle);
          this.pending.add(handle);
        }
        this.uploaded.clear();
      }
      this.owner = backend;
    }
    for(const handle of this.store.dirtyHandles()) this.pending.add(handle);
    this.store.clearDirty();
    for(const handle of this.pending) {
      const data = this.store.get(handle);
      if(data !== undefined) {
        if(this.upload(backend, handle, data) === false) continue;
        if(defer) {
          this.staged.add(handle);
          continue;
        }
        this.uploaded.add(handle);
      }
      this.pending.delete(handle);
    }
  }

  finish(commit: boolean) {
    if(commit) {
      for(const handle of this.staged) {
        this.uploaded.add(handle);
        this.pending.delete(handle);
      }
    }
    this.staged.clear();
  }

  destroy() {
    this.staged.clear();
    this.unsubscribe();
    if(this.owner) {
      for(const handle of this.uploaded) this.dispose(this.owner, handle);
    }
    this.uploaded.clear();
    this.pending.clear();
    this.owner = undefined;
  }
}
