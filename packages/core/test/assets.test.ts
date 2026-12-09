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
  type AssetEventData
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
});
