import { describe, expect, it } from "bun:test";
import { createGame, ErrorHandler, fiber, Fibers, mountNativeApp, system, Update } from "../src/app/index.ts";
import { AssetPlugin, Assets, AssetServer, TextAsset } from "../src/assets/index.ts";
import { Component, defineResource, i32, mut, query } from "../src/ecs/index.ts";
import { createHeadlessPlatform, MemoryFilesystem, PlatformResource } from "../src/platform/index.ts";

const Counter = Component.Struct("Counter", { value: i32(0) });
const HeldTag = Component.Tag("HeldTag");
const ScoreRes = defineResource<{ score: number }>("ScoreRes", () => ({ score: 0 }));

describe("dev-mode hot-reload", () => {
  it("swaps system handlers in-place while preserving World, Resources, and cancelling active Fibers", () => {
    const game = createGame({ mode: "dev" })
      .insertResource(ScoreRes, { score: 10 })
      .addSystem(
        Update,
        system(
          { counters: query({ c: mut(Counter) }), score: mut(ScoreRes) },
          ({ counters, score }) => {
            for(const [, { c }] of counters) c.value += 1;
            score.score += 1;
          }
        ).named("Tick")
      );

    game.start();
    const entity = game.world.spawn(Counter({ value: 5 }));

    // Spawn an active fiber holding HeldTag
    let cleanupRan = false;
    const holdFiber = fiber(function* (ctx) {
      ctx.hold(HeldTag);
      try {
        yield* ctx.wait(10);
      } finally {
        cleanupRan = true;
      }
    }, "Hold");
    game.world.requireResource(Fibers).spawn(holdFiber, { entity });

    game.frame(1 / 60);
    expect(game.world.get(entity, Counter)!.value).toBe(6);
    expect(game.world.requireResource(ScoreRes).score).toBe(11);
    expect(game.world.has(entity, HeldTag)).toBe(true);

    // Build updated Game with new Tick logic (+10 instead of +1)
    const nextGame = createGame({ mode: "dev" })
      .addSystem(
        Update,
        system(
          { counters: query({ c: mut(Counter) }), score: mut(ScoreRes) },
          ({ counters, score }) => {
            for(const [, { c }] of counters) c.value += 10;
            score.score += 10;
          }
        ).named("Tick")
      );

    const res = game.hotReloadSystems(nextGame);
    expect(res.swappedSystems).toBe(1);
    expect(res.cancelledFibers).toBe(1);
    expect(cleanupRan).toBe(true);
    expect(game.world.has(entity, HeldTag)).toBe(false);

    // Next frame runs updated logic on preserved World & Resources
    game.frame(1 / 60);
    expect(game.world.get(entity, Counter)!.value).toBe(16);
    expect(game.world.requireResource(ScoreRes).score).toBe(21);
  });

  it("recovers from ErrorHandler.devOverlay pause when a fixed system is hot-reloaded", () => {
    const game = createGame({ mode: "dev", onError: ErrorHandler.devOverlay })
      .insertResource(ScoreRes, { score: 0 })
      .addSystem(
        Update,
        system({ score: mut(ScoreRes) }, () => {
          throw new Error("broken system");
        }).named("Step")
      );

    game.start();
    game.frame(1 / 60);
    expect(game.isPausedOnError).toBe(true);

    // Fixed version
    const fixed = createGame({ mode: "dev" }).addSystem(
      Update,
      system({ score: mut(ScoreRes) }, ({ score }) => {
        score.score += 42;
      }).named("Step")
    );

    const res = game.hotReloadSystems(fixed);
    expect(res.swappedSystems).toBe(1);
    expect(game.isPausedOnError).toBe(false);

    game.frame(1 / 60);
    expect(game.world.requireResource(ScoreRes).score).toBe(42);
  });

  it("reloads assets in-place behind existing Handle via mountNativeApp.onAssetChanged", async () => {
    const fs = new MemoryFilesystem({ "config/greeting.txt": "v1" });
    const platform = createHeadlessPlatform({ fs });
    const game = createGame({ mode: "dev" })
      .insertResource(PlatformResource, platform)
      .use(AssetPlugin);

    const hooks = mountNativeApp(game);
    const server = game.world.requireResource(AssetServer);
    const handle = server.load(TextAsset, "config/greeting.txt");

    // Let initial async load complete and process
    await Promise.resolve();
    await Promise.resolve();
    hooks.onFrame(1 / 60, []);
    expect(game.world.requireResource(Assets(TextAsset)).get(handle)).toBe("v1");

    // Mutate file on disk and trigger dev hot-reload hook
    fs.setAsset("config/greeting.txt", "v2-reloaded");
    hooks.onAssetChanged("config/greeting.txt");
    await Promise.resolve();
    await Promise.resolve();
    hooks.onFrame(1 / 60, []);

    expect(game.world.requireResource(Assets(TextAsset)).get(handle)).toBe("v2-reloaded");
  });
});
