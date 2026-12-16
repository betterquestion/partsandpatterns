import { describe, expect, it } from "bun:test";
import { createGame, fiber, read, system, Update } from "../src/app/index.ts";
import {
  AssetEvent,
  AssetFeature,
  Assets,
  AssetServer,
  defineAssetType,
  handleGeneration,
  handleIndex,
  JsonAsset,
  TextAsset,
  type AssetEventData,
  type AssetUnloadEvent
} from "../src/assets/index.ts";
import { createHeadlessPlatform, MemoryFilesystem, PlatformResource } from "../src/platform/index.ts";

describe("partsandpatterns/assets", () => {
  it("supports generational Handles, ref-counted release, and dirty tracking", () => {
    const Material = defineAssetType<{ roughness: number }>("Material");
    const game = createGame({ mode: "test" }).use(AssetFeature).start();
    const server = game.world.requireResource(AssetServer);

    const h1 = server.add(Material, { roughness: 0.4 });
    const store = game.world.requireResource(Assets(Material));

    expect(handleGeneration(h1)).toBe(1);
    expect(store.get(h1)?.roughness).toBe(0.4);
    expect(store.isDirty(h1)).toBe(true);
    store.clearDirty();
    expect(store.isDirty(h1)).toBe(false);

    // getMut marks dirty
    store.getMut(h1)!.roughness = 0.8;
    expect(store.isDirty(h1)).toBe(true);

    // Ref counting
    store.retain(h1);
    expect(store.refCount(h1)).toBe(2);
    expect(store.release(h1)).toBe(false);
    expect(store.has(h1)).toBe(true);
    expect(store.release(h1)).toBe(true);
    expect(store.has(h1)).toBe(false);

    // Recycled slot increments generation so stale handle cannot alias new asset
    const h2 = store.add({ roughness: 0.1 });
    expect(handleIndex(h2)).toBe(handleIndex(h1));
    expect(handleGeneration(h2)).toBe(2);
    expect(store.get(h1)).toBeUndefined();
    expect(store.get(h2)?.roughness).toBe(0.1);
  });

  it("loads assets asynchronously with deduplication, Fiber ready(), events, and hot-reload", async () => {
    const fs = new MemoryFilesystem({
      "data/hero.json": JSON.stringify({ hp: 100 }),
      "notes.txt": "v1"
    });
    const platform = createHeadlessPlatform({ fs });
    const events: AssetEventData[] = [];

    const game = createGame({ mode: "test" })
      .insertResource(PlatformResource, platform)
      .use(AssetFeature)
      .addSystem(Update, system({ evts: read(AssetEvent) }, ({ evts }) => {
        for(const e of evts) events.push(e);
      }))
      .start();

    const server = game.world.requireResource(AssetServer);
    const h1 = server.load(JsonAsset, "data/hero.json");
    const h2 = server.load(JsonAsset, "data/hero.json");
    expect(h1).toBe(h2); // deduplicated
    expect(server.loadState(JsonAsset, h1)).toBe("loading");

    let fiberLoadedHp = 0;
    const loaderFiber = fiber(function* (ctx) {
      const data = yield* ctx.await(server.ready(JsonAsset, h1));
      fiberLoadedHp = (data as { hp: number }).hp;
    }, "waitHero");
    game.fibers.spawn(loaderFiber, { schedule: Update });

    // Let async fs microtasks settle, then step frame -> PreUpdate processes pending loads
    await new Promise(r => setTimeout(r, 0));
    game.frame(0.016); // PreUpdate loads asset, Update starts fiber (which awaits resolved promise)
    await new Promise(r => setTimeout(r, 0));
    game.frame(0.016); // fiber completes

    expect(server.loadState(JsonAsset, h1)).toBe("loaded");
    expect(fiberLoadedHp).toBe(100);
    expect(events.some(e => e.kind === "created" && e.handle === h1)).toBe(true);

    // In-place hot-reload behind the same handle
    const textHandle = server.load(TextAsset, "notes.txt");
    await new Promise(r => setTimeout(r, 0));
    game.frame(0.016);
    const textStore = game.world.requireResource(Assets(TextAsset));
    expect(textStore.get(textHandle)).toBe("v1");

    fs.setAsset("notes.txt", "v2-hot-reloaded");
    await server.reload("notes.txt");
    game.frame(0.016);
    expect(textStore.get(textHandle)).toBe("v2-hot-reloaded");
    expect(events.some(e => e.kind === "modified" && e.handle === textHandle)).toBe(true);
  });

  describe("cache eviction, retry, and stale completions", () => {
    interface Deferred {
      readonly path: string,
      resolve: (value: string) => void,
      reject: (error: Error) => void
    }

    function settle() {
      return new Promise(r => setTimeout(r, 0));
    }

    function setup(mode: "dev" | "release" | "test" = "test") {
      const Clip = defineAssetType<string>("Clip");
      const events: AssetEventData[] = [];
      const calls: Deferred[] = [];
      const game = createGame({ mode })
        .use(AssetFeature)
        .addSystem(Update, system({ evts: read(AssetEvent) }, ({ evts }) => {
          for(const e of evts) events.push(e);
        }))
        .start();
      const server = game.world.requireResource(AssetServer);
      server.registerLoader(Clip, path => new Promise<string>((resolve, reject) => {
        calls.push({ path, resolve, reject });
      }));
      const store = game.world.requireResource(Assets(Clip));
      return { Clip, events, calls, game, server, store };
    }

    it("evicts every cache index when the last strong reference is released", async () => {
      const { Clip, calls, server, store } = setup();
      const unloads: Array<AssetUnloadEvent<string>> = [];
      store.onUnload(e => unloads.push(e));

      const h1 = server.load(Clip, "sfx/jump.ogg");
      expect(server.load(Clip, "sfx/jump.ogg")).toBe(h1);
      expect(store.refCount(h1)).toBe(2);
      calls[0]!.resolve("jump-v1");
      await settle();
      server.processPending();
      expect(store.get(h1)).toBe("jump-v1");

      expect(store.release(h1)).toBe(false);
      expect(server.loadState(Clip, h1)).toBe("loaded");
      expect(store.release(h1)).toBe(true);

      expect(unloads).toEqual([{ assetType: "Clip", handle: h1, value: "jump-v1", path: "sfx/jump.ogg" }]);
      expect(server.loadState(Clip, h1)).toBe("unknown");
      await expect(server.ready(Clip, h1)).rejects.toThrow("Unknown asset handle");

      // byPath no longer references the dead handle.
      await server.reload("sfx/jump.ogg");
      expect(calls).toHaveLength(1);

      // byKey no longer returns the dead handle, so the asset loads again.
      const h2 = server.load(Clip, "sfx/jump.ogg");
      expect(h2).not.toBe(h1);
      expect(handleIndex(h2)).toBe(handleIndex(h1));
      expect(store.refCount(h2)).toBe(1);
      expect(server.loadState(Clip, h2)).toBe("loading");
      expect(calls).toHaveLength(2);
      calls[1]!.resolve("jump-v2");
      await settle();
      server.processPending();
      expect(store.get(h2)).toBe("jump-v2");
      expect(store.get(h1)).toBeUndefined();

      const reload = server.reload("sfx/jump.ogg");
      expect(calls).toHaveLength(3);
      calls[2]!.resolve("jump-v3");
      await reload;
      server.processPending();
      expect(store.get(h2)).toBe("jump-v3");
    });

    it("evicts on direct remove() regardless of outstanding references", async () => {
      const { Clip, calls, events, game, server, store } = setup();
      const h1 = server.load(Clip, "music/theme.ogg");
      server.load(Clip, "music/theme.ogg");
      server.load(Clip, "music/theme.ogg");
      calls[0]!.resolve("theme");
      await settle();
      game.frame(0.016);

      expect(store.remove(h1)).toBe(true);
      expect(store.remove(h1)).toBe(false);
      // Remaining holders releasing the stale handle are no-ops.
      expect(store.release(h1)).toBe(false);
      expect(store.refCount(h1)).toBe(0);
      expect(server.loadState(Clip, h1)).toBe("unknown");
      game.frame(0.016);
      expect(events.filter(e => e.kind === "removed" && e.handle === h1)).toHaveLength(1);

      const h2 = server.load(Clip, "music/theme.ogg");
      expect(h2).not.toBe(h1);
      calls[1]!.resolve("theme-again");
      await settle();
      server.processPending();
      expect(server.loadState(Clip, h2)).toBe("loaded");
      expect(store.get(h2)).toBe("theme-again");
    });

    it("reports each failed load once in dev while preserving failure events in every mode", async () => {
      const original = console.error;
      const logs: string[] = [];
      try {
        console.error = message => logs.push(message);
        for(const mode of ["dev", "test", "release"] as const) {
          const { Clip, calls, game, server, events } = setup(mode);
          server.load(Clip, "sfx/jump.ogg");
          calls[0]!.reject(new Error("disk busy"));
          await settle();
          game.frame(0.016);
          game.frame(0.016);
          expect(events.filter(event => event.kind === "failed")).toHaveLength(1);
          expect(logs).toEqual(["[assets] Failed to load Clip sfx/jump.ogg: disk busy"]);
        }
      } finally {
        console.error = original;
      }
    });

    it("retries a failed load behind the same handle", async () => {
      const { Clip, calls, events, game, server, store } = setup();
      const h = server.load(Clip, "sfx/flaky.ogg");
      const firstWait = server.ready(Clip, h);
      calls[0]!.reject(new Error("disk busy"));
      await settle();
      game.frame(0.016);
      await expect(firstWait).rejects.toThrow("disk busy");
      expect(server.loadState(Clip, h)).toBe("failed");
      expect(events.filter(e => e.kind === "failed" && e.handle === h)).toHaveLength(1);

      expect(server.load(Clip, "sfx/flaky.ogg")).toBe(h);
      expect(calls).toHaveLength(2);
      expect(store.refCount(h)).toBe(2);
      expect(server.loadState(Clip, h)).toBe("loading");
      const secondWait = server.ready(Clip, h);

      // A concurrent load while the retry is in flight deduplicates instead of starting another attempt.
      expect(server.load(Clip, "sfx/flaky.ogg")).toBe(h);
      expect(calls).toHaveLength(2);

      calls[1]!.resolve("flaky-ok");
      await settle();
      game.frame(0.016);
      expect(await secondWait).toBe("flaky-ok");
      expect(server.loadState(Clip, h)).toBe("loaded");
      expect(store.get(h)).toBe("flaky-ok");
      expect(events.filter(e => e.kind === "created" && e.handle === h)).toHaveLength(1);
    });

    it("ignores completions for loads that were unloaded while in flight", async () => {
      const { Clip, calls, events, game, server, store } = setup();
      const unloads: Array<AssetUnloadEvent<string>> = [];
      store.onUnload(e => unloads.push(e));

      const h1 = server.load(Clip, "tex/a.png");
      const wait = server.ready(Clip, h1);
      expect(store.release(h1)).toBe(true);
      await expect(wait).rejects.toThrow("was unloaded before it finished loading");
      expect(unloads).toEqual([{ assetType: "Clip", handle: h1, value: undefined, path: "tex/a.png" }]);

      // The freed slot is reused with a new generation.
      const h2 = server.load(Clip, "tex/a.png");
      expect(handleIndex(h2)).toBe(handleIndex(h1));
      expect(h2).not.toBe(h1);

      calls[0]!.resolve("stale");
      await settle();
      game.frame(0.016);
      expect(store.get(h2)).toBeUndefined();
      expect(server.loadState(Clip, h2)).toBe("loading");
      expect(events.some(e => e.handle === h1 && e.kind !== "removed")).toBe(false);

      calls[1]!.resolve("fresh");
      await settle();
      game.frame(0.016);
      expect(store.get(h2)).toBe("fresh");

      // A stale failure does not mark the reloaded asset failed or emit an event.
      const h3 = server.load(Clip, "tex/b.png");
      store.remove(h3);
      calls[2]!.reject(new Error("late failure"));
      await settle();
      game.frame(0.016);
      expect(events.some(e => e.kind === "failed")).toBe(false);
    });

    it("keeps the newest attempt when an older load resolves last", async () => {
      const { Clip, calls, server, store } = setup();
      const h = server.load(Clip, "level.txt");
      const reload = server.reload("level.txt");
      expect(calls).toHaveLength(2);
      calls[1]!.resolve("from-reload");
      await reload;
      calls[0]!.resolve("from-initial");
      await settle();
      server.processPending();
      expect(store.get(h)).toBe("from-reload");
    });

    it("isolates unload listener failures and supports unsubscribing", () => {
      const { Clip, events, game, server, store } = setup();
      const seen: string[] = [];
      store.onUnload(() => {
        throw new Error("native dispose failed");
      });
      const unsubscribe = store.onUnload(e => seen.push(e.value ?? ""));

      const h1 = server.add(Clip, "procedural");
      expect(() => store.release(h1)).toThrow("native dispose failed");
      expect(store.isLive(h1)).toBe(false);
      expect(seen).toEqual(["procedural"]);
      game.frame(0.016);
      expect(events.some(e => e.kind === "removed" && e.handle === h1)).toBe(true);

      unsubscribe();
      const h2 = server.add(Clip, "second");
      expect(() => store.remove(h2)).toThrow("native dispose failed");
      expect(seen).toEqual(["procedural"]);
    });
  });
});
