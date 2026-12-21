import { describe, expect, it } from "bun:test";
import {
  createGame,
  defineEvent,
  defineSystemSet,
  ErrorHandler,
  Every,
  fiber,
  Fibers,
  fiberSlot,
  inState,
  Interval,
  mountNativeApp,
  notInState,
  read,
  Startup,
  state,
  system,
  Update,
  whenAll,
  whenNot
} from "../src/app/index.ts";
import { AssetFeature, Assets, AssetServer, TextAsset } from "../src/assets/index.ts";
import { createDevRuntimePreamble, devTransformUserSource, isPathWithinDir } from "../src/cli/dev-hot-reload.ts";
import { Commands, Component, defineResource, f32, i32, mut, query, type Entity } from "../src/ecs/index.ts";
import { InputFeature, Keyboard, ScanCode } from "../src/input/index.ts";
import { Quat } from "../src/math/index.ts";
import { createHeadlessPlatform, MemoryFilesystem, PlatformResource } from "../src/platform/index.ts";
import { HeadlessRenderBackend, RenderBackendResource, RenderFeature } from "../src/render/index.ts";
import { Time } from "../src/time/index.ts";
import { GlobalTransform, Transform, TransformFeature } from "../src/transform/index.ts";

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
            for(const { c } of counters) c.value += 1;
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
            for(const { c } of counters) c.value += 10;
            score.score += 10;
          }
        ).named("Tick")
      );

    const res = game.hotReloadSystems(nextGame);
    expect(res.mode).toBe("hot-swap");
    expect(res.swappedSystems).toBe(1);
    expect(res.cancelledFibers).toBe(1);
    expect(cleanupRan).toBe(true);
    expect(game.world.has(entity, HeldTag)).toBe(false);

    // Next frame runs updated logic on preserved World & Resources
    game.frame(1 / 60);
    expect(game.world.get(entity, Counter)!.value).toBe(16);
    expect(game.world.requireResource(ScoreRes).score).toBe(21);
  });

  it("keeps TransformFeature & RenderFeature bound to live World and updates Fiber spinBoost (4.0 -> 8.0)", () => {
    const HeroCube = Component.Tag("HeroCube");
    const Spin = Component.Struct("Spin", { speed: f32(1.0) });
    const boostSlot = fiberSlot({ onConflict: "replace" });

    function makeGame(boostMultiplier: number) {
      function spinBoost() {
        return fiber(function* (ctx) {
          const spin = ctx.require(Spin);
          const original = spin.speed;
          spin.speed = original * boostMultiplier;
          ctx.onExit(() => {
            spin.speed = original;
          });
          yield* ctx.wait(0.6);
        }, "spinBoost");
      }

      const setup = system({ commands: Commands }, ({ commands }) => {
        commands.spawn(HeroCube, Spin({ speed: 1.0 }), Transform.fromXYZ(0, 0.6, 0));
      }).named("basic::setup");

      const update = system(
        {
          time: Time,
          kb: Keyboard,
          fibers: Fibers,
          spinners: query({ t: mut(Transform), s: Spin }),
          heroes: query({ t: Transform }).where(HeroCube)
        },
        ({ time, kb, fibers, spinners, heroes }) => {
          if(kb.justPressed(ScanCode.Space)) {
            for(const { $entity: heroEntity } of heroes) {
              fibers.spawn(spinBoost(), { entity: heroEntity, slot: boostSlot, schedule: Update });
            }
          }
          for(const { t, s } of spinners) {
            t.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], time.delta * s.speed));
          }
        }
      ).named("basic::update");

      return createGame({ mode: "dev" })
        .insertResource(RenderBackendResource, new HeadlessRenderBackend())
        .use(AssetFeature)
        .use(TransformFeature)
        .use(InputFeature)
        .use(RenderFeature)
        .addSystem(Startup, setup)
        .addSystem(Update, update);
    }

    const hooks = mountNativeApp(makeGame(4.0));
    const liveWorld = hooks.getActiveGame().world;

    // Frame 1: cube spins and GlobalTransform updates
    hooks.onFrame(1 / 60, []);
    let heroEntity: Entity | undefined;
    for(const { $entity: e } of liveWorld.query(query({ s: Spin }).where(HeroCube))) {
      heroEntity = e;
    }
    expect(heroEntity).toBeDefined();
    const m0 = liveWorld.get(heroEntity!, GlobalTransform)!.matrix.data[0]!;

    // Hot-reload with boostMultiplier = 8.0 (exact examples/basic edit!)
    const reloadRes = hooks.onHotReload(makeGame(8.0));
    expect(reloadRes.mode).toBe("hot-swap");
    // basic::setup + basic::update (feature systems are untouched!)
    expect(reloadRes.swappedSystems).toBe(2);

    // Next frame: TransformFeature::propagate MUST still update liveWorld's GlobalTransform!
    hooks.onFrame(0.1, []);
    const m1 = liveWorld.get(heroEntity!, GlobalTransform)!.matrix.data[0]!;
    expect(m1).not.toBeCloseTo(m0, 4);

    // Press Space: reloaded spinBoost runs at 8.0x speed!
    hooks.onFrame(1 / 60, [{ kind: "keyDown", scanCode: ScanCode.Space, keyCode: "Space" }]);
    expect(liveWorld.get(heroEntity!, Spin)!.speed).toBeCloseTo(8.0, 4);
  });

  it("transforms user declarations with file+symbol identity and triggers full-reset on schema or Startup changes", () => {
    const sample = `
const HeroCube = Component.Tag("HeroCube");
export const Spin = Component.Struct("Spin", {
  speed: f32(1.0)
});
const Score = defineResource<number>("Score", () => 0);
const slot = fiberSlot({ onConflict: "replace" });
`;
    const transformed = devTransformUserSource(sample, "src/main.ts");
    expect(transformed).toContain("globalThis.__partsandpatternsDevBind(\"src/main.ts#HeroCube\", () => Component.Tag(\"HeroCube\"))");
    expect(transformed).toContain("globalThis.__partsandpatternsDevBind(\"src/main.ts#Spin\", () => Component.Struct(\"Spin\", {\n  speed: f32(1.0)\n}))");
    expect(transformed).toContain("globalThis.__partsandpatternsDevBind(\"src/main.ts#Score\", () => defineResource<number>(\"Score\", () => 0))");
    expect(transformed).toContain("globalThis.__partsandpatternsDevBind(\"src/main.ts#slot\", () => fiberSlot({ onConflict: \"replace\" }))");

    // Exercise the runtime dev registry directly
    const preambleFn = new Function(createDevRuntimePreamble());
    preambleFn();
    const bind = (globalThis as unknown as {
      __partsandpatternsDevBind: <T>(key: string, factory: () => T) => T,
      __partsandpatternsDevRegistry: { needsFullReset: boolean }
    }).__partsandpatternsDevBind;
    const reg = (globalThis as unknown as { __partsandpatternsDevRegistry: { needsFullReset: boolean } }).__partsandpatternsDevRegistry;

    const spinV1 = bind("src/test.ts#Spin", () => Component.Struct("Spin", { speed: f32(1.0) }));
    // Re-evaluating with same schema (even with a different debug label!) returns the exact same Component
    const spinV2 = bind("src/test.ts#Spin", () => Component.Struct("RenamedSpin", { speed: f32(2.0) }));
    expect(spinV2).toBe(spinV1);
    expect(reg.needsFullReset).toBe(false);

    // Changing the struct's column layout triggers needsFullReset
    const spinV3 = bind("src/test.ts#Spin", () => Component.Struct("Spin", { speed: f32(1.0), wobble: f32(0) }));
    expect(spinV3).not.toBe(spinV1);
    expect(reg.needsFullReset).toBe(true);

    // Editing a Startup system triggers automatic full-reset via mountNativeApp
    const g1 = createGame({ mode: "dev" }).addSystem(
      Startup,
      system({ commands: Commands }, ({ commands }) => {
        commands.spawn(Counter({ value: 1 }));
      }).named("init")
    );
    const hooks = mountNativeApp(g1);
    expect(hooks.getActiveGame().world.entityCount).toBe(1);

    const g2 = createGame({ mode: "dev" }).addSystem(
      Startup,
      system({ commands: Commands }, ({ commands }) => {
        commands.spawn(Counter({ value: 1 }));
        commands.spawn(Counter({ value: 2 }));
      }).named("init")
    );
    const res = hooks.onHotReload(g2);
    expect(res.mode).toBe("full-reset");
    expect(hooks.getActiveGame()).toBe(g2);
    expect(hooks.getActiveGame().world.entityCount).toBe(2);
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
      .use(AssetFeature);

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

  it("handles nested generics, type annotations, comments, regex/templates, and ignores local declarations in devTransformUserSource", () => {
    const complex = `
/* leading block comment */
const MapRes: ResourceToken<Map<string, Array<{ id: number }>>> = defineResource<Map<string, Array<{ id: number }>>>("MapRes", () => new Map());
export const PatternTag = Component.Struct("PatternTag", {
  // comment with ) paren
  speed: f32(1.0)
});
const RegexRes = defineResource<RegExp>("RegexRes", () => /\\)foo\\(/g);
const TplRes = defineResource<string>("TplRes", () => \`hello \${(() => "world)")()}\`);
const A = Component.Tag("A"), B = Component.Tag("B");
const WrappedParen = (Component.Tag("WrappedParen"));
const WrappedSatisfies = Component.Tag("WrappedSatisfies") satisfies unknown;
const WrappedAs = defineResource<number>("WrappedAs", () => 1) as unknown;

function helper() {
const LocalRes = defineResource<number>("LocalRes", () => 1);
  if(true) {
const NestedTag = Component.Tag("NestedTag");
    return [LocalRes, NestedTag];
  }
  return [LocalRes];
}
`;
    const transformed = devTransformUserSource(complex, "src\\game.ts");
    expect(transformed).toContain(
      "const MapRes: ResourceToken<Map<string, Array<{ id: number }>>> = globalThis.__partsandpatternsDevBind(\"src/game.ts#MapRes\", () => defineResource<Map<string, Array<{ id: number }>>>(\"MapRes\", () => new Map()))"
    );
    expect(transformed).toContain(
      "export const PatternTag = globalThis.__partsandpatternsDevBind(\"src/game.ts#PatternTag\", () => Component.Struct(\"PatternTag\", {"
    );
    expect(transformed).toContain(
      "const RegexRes = globalThis.__partsandpatternsDevBind(\"src/game.ts#RegexRes\", () => defineResource<RegExp>(\"RegexRes\", () => /\\)foo\\(/g))"
    );
    expect(transformed).toContain(
      "const TplRes = globalThis.__partsandpatternsDevBind(\"src/game.ts#TplRes\", () => defineResource<string>(\"TplRes\", () => `hello ${(() => \"world)\")()}`))"
    );
    expect(transformed).toContain(
      "globalThis.__partsandpatternsDevBind(\"src/game.ts#A\", () => Component.Tag(\"A\"))"
    );
    expect(transformed).toContain(
      "globalThis.__partsandpatternsDevBind(\"src/game.ts#B\", () => Component.Tag(\"B\"))"
    );
    expect(transformed).toContain(
      "const WrappedParen = (globalThis.__partsandpatternsDevBind(\"src/game.ts#WrappedParen\", () => Component.Tag(\"WrappedParen\")));"
    );
    expect(transformed).toContain(
      "const WrappedSatisfies = globalThis.__partsandpatternsDevBind(\"src/game.ts#WrappedSatisfies\", () => Component.Tag(\"WrappedSatisfies\")) satisfies unknown;"
    );
    expect(transformed).toContain(
      "const WrappedAs = globalThis.__partsandpatternsDevBind(\"src/game.ts#WrappedAs\", () => defineResource<number>(\"WrappedAs\", () => 1)) as unknown;"
    );
    // Local declarations inside functions must NOT be wrapped even when starting at column 0
    expect(transformed).not.toContain("src/game.ts#LocalRes");
    expect(transformed).not.toContain("src/game.ts#NestedTag");
  });

  it("checks directory prefix boundaries accurately in isPathWithinDir", () => {
    expect(isPathWithinDir("/proj/src/main.ts", "/proj")).toBe(true);
    expect(isPathWithinDir("/proj/src/main.ts", "/proj/")).toBe(true);
    expect(isPathWithinDir("/proj-other/src/main.ts", "/proj")).toBe(false);
    expect(isPathWithinDir("C:\\proj\\src\\main.ts", "C:\\proj")).toBe(true);
    expect(isPathWithinDir("C:\\proj-other\\src\\main.ts", "C:\\proj")).toBe(false);
  });

  it("hot-swaps unnamed systems stably without spurious full resets across shifting system IDs", () => {
    // Allocate a few unrelated systems to advance nextSystemId
    system({}, () => {});
    const g1 = createGame({ mode: "dev" })
      .insertResource(ScoreRes, { score: 0 })
      .addSystem(
        Update,
        system({ score: mut(ScoreRes) }, ({ score }) => {
          score.score += 1;
        })
      );
    g1.start();
    g1.frame(1 / 60);
    expect(g1.world.requireResource(ScoreRes).score).toBe(1);

    // Advance nextSystemId further before building the reloaded game
    system({}, () => {});
    system({}, () => {});

    const g2 = createGame({ mode: "dev" })
      .addSystem(
        Update,
        system({ score: mut(ScoreRes) }, ({ score }) => {
          score.score += 10;
        })
      );

    expect(g1.needsFullResetOnReload(g2)).toBe(false);
    const res = g1.hotReloadSystems(g2);
    expect(res.mode).toBe("hot-swap");
    expect(res.swappedSystems).toBe(1);
    g1.frame(1 / 60);
    expect(g1.world.requireResource(ScoreRes).score).toBe(11);
  });

  it("detects system params, runIf conditions, and ordering changes in needsFullResetOnReload", () => {
    const AppState = state<"Menu" | "Playing">("AppState", "Menu");
    const SetA = defineSystemSet("SetA");
    const SetB = defineSystemSet("SetB");

    // 1. Params change (readonly -> mut, or added query term)
    const p1 = createGame({ mode: "dev" })
      .insertResource(ScoreRes, { score: 0 })
      .addSystem(Update, system({ score: ScoreRes }, () => {}).named("S"));
    const p2 = createGame({ mode: "dev" })
      .addSystem(Update, system({ score: mut(ScoreRes) }, () => {}).named("S"));
    expect(p1.needsFullResetOnReload(p2)).toBe(true);

    const p3 = createGame({ mode: "dev" })
      .addSystem(Update, system({ score: ScoreRes, c: query({ c: Counter }) }, () => {}).named("S"));
    expect(p1.needsFullResetOnReload(p3)).toBe(true);

    // 2. runIf condition change (including closure-based inState / notInState / combinators)
    const c1 = createGame({ mode: "dev" })
      .use(AppState)
      .addSystem(Update, system({}, () => {}).named("S").runIf(inState(AppState, "Menu")));
    const c2 = createGame({ mode: "dev" })
      .use(AppState)
      .addSystem(Update, system({}, () => {}).named("S").runIf(inState(AppState, "Playing")));
    const c3 = createGame({ mode: "dev" })
      .use(AppState)
      .addSystem(Update, system({}, () => {}).named("S").runIf(inState(AppState, "Menu")));
    const c4 = createGame({ mode: "dev" })
      .use(AppState)
      .addSystem(Update, system({}, () => {}).named("S").runIf(whenAll(notInState(AppState, "Playing"), whenNot(inState(AppState, "Playing")))));
    expect(c1.needsFullResetOnReload(c2)).toBe(true);
    expect(c1.needsFullResetOnReload(c3)).toBe(false);
    expect(c1.needsFullResetOnReload(c4)).toBe(true);

    // 3. Ordering (.before / .after / .inSet / configureSet) changes
    const o1A = system({}, () => {}).named("A");
    const o1B = system({}, () => {}).named("B").after(o1A);
    const o1 = createGame({ mode: "dev" }).addSystem(Update, o1A).addSystem(Update, o1B);

    const o2A = system({}, () => {}).named("A");
    const o2B = system({}, () => {}).named("B").before(o2A);
    const o2 = createGame({ mode: "dev" }).addSystem(Update, o2A).addSystem(Update, o2B);
    expect(o1.needsFullResetOnReload(o2)).toBe(true);

    const o3A = system({}, () => {}).named("A");
    const o3B = system({}, () => {}).named("B").after(o3A);
    const o3 = createGame({ mode: "dev" }).addSystem(Update, o3A).addSystem(Update, o3B);
    expect(o1.needsFullResetOnReload(o3)).toBe(false);

    const s1 = createGame({ mode: "dev" })
      .configureSet(Update, SetA, { before: SetB })
      .addSystem(Update, system({}, () => {}).named("A").inSet(SetA));
    const s2 = createGame({ mode: "dev" })
      .configureSet(Update, SetA, { after: SetB })
      .addSystem(Update, system({}, () => {}).named("A").inSet(SetA));
    expect(s1.needsFullResetOnReload(s2)).toBe(true);
  });

  it("full-resets when an interval trigger changes and keeps phase and state across a hot swap", () => {
    function make(trigger: ReturnType<typeof Every.frames> | typeof Update, step = 1) {
      return createGame({ mode: "dev" })
        .insertResource(ScoreRes, { score: 0 })
        .addSystem(trigger, system({ score: mut(ScoreRes) }, ({ score }) => {
          score.score += step;
        }).named("S"));
    }

    const base = make(Every.frames(10));
    expect(base.needsFullResetOnReload(make(Every.frames(10), 5))).toBe(false);
    expect(base.needsFullResetOnReload(make(Every.frames(20)))).toBe(true);
    expect(base.needsFullResetOnReload(make(Every.seconds(10)))).toBe(true);
    expect(make(Every.seconds(10)).needsFullResetOnReload(make(Every.realSeconds(10)))).toBe(true);
    expect(base.needsFullResetOnReload(make(Update))).toBe(true);
    expect(make(Update).needsFullResetOnReload(base)).toBe(true);

    const runs: Array<[string, number, number]> = [];
    function periodic(label: string) {
      return createGame({ mode: "dev" }).addSystem(Every.seconds(1), system({ interval: Interval }, ({ interval }) => {
        runs.push([label, interval.delta, interval.count]);
      }).named("P"));
    }
    const game = periodic("old").start();
    for(let i = 0; i < 6; i++) game.frame(0.25);

    const next = periodic("new");
    expect(game.needsFullResetOnReload(next)).toBe(false);
    expect(game.hotReloadSystems(next).swappedSystems).toBe(1);
    for(let i = 0; i < 2; i++) game.frame(0.25);

    expect(runs).toEqual([["old", 1, 1], ["new", 1, 1]]);
  });

  it("full-resets when an event trigger changes and keeps pending events across a hot swap", () => {
    const Hit = defineEvent<number>("ReloadHit");
    const Miss = defineEvent<number>("ReloadMiss");
    const runs: Array<[string, number[]]> = [];
    let open = false;
    function gate(): boolean {
      return open;
    }
    function make(trigger: typeof Hit | typeof Update, label = "old") {
      // Reads both events, so only the trigger differs between builds
      const handler = system({ hits: read(Hit), misses: read(Miss) }, ({ hits }) => {
        runs.push([label, hits.read()]);
      }).named("S").runIf(gate);
      const game = createGame({ mode: "dev" });
      return trigger === Update ? game.addSystem(Update, handler) : game.addSystem(Hit, handler);
    }

    const base = make(Hit);
    expect(base.needsFullResetOnReload(make(Hit, "new"))).toBe(false);
    expect(base.needsFullResetOnReload(make(Update))).toBe(true);
    expect(make(Update).needsFullResetOnReload(base)).toBe(true);
    const both = system({ hits: read(Hit), misses: read(Miss) }, () => {}).named("S");
    expect(createGame().addSystem(Hit, both).needsFullResetOnReload(createGame().addSystem(Miss, both))).toBe(true);
    expect(createGame().addSystem(Hit, both).needsFullResetOnReload(createGame().addSystem(Every.frames(1), both))).toBe(true);

    const game = make(Hit).start();
    game.world.requireResource(Hit.resourceToken).send(1);
    game.frame(0.01);

    const next = make(Hit, "new");
    expect(game.hotReloadSystems(next).swappedSystems).toBe(1);
    open = true;
    for(let i = 0; i < 3; i++) game.frame(0.01);

    expect(runs).toEqual([["new", [1]]]);
  });
});
