import { describe, expect, it } from "bun:test";
import {
  createGame,
  defineEvent,
  defineSystemSet,
  emit,
  ErrorHandler,
  fiber,
  fiberSlot,
  FixedUpdate,
  inState,
  local,
  nextState,
  notInState,
  OnEnter,
  OnExit,
  Feature,
  PreUpdate,
  type Game,
  read,
  Render,
  Startup,
  state,
  system,
  Update,
  whenAll,
  whenAny,
  whenNot
} from "../src/app/index.ts";
import * as Schedule from "../src/app/schedule.ts";
import { Commands, Component, defineResource, f32, mut, query, type Mutable } from "../src/ecs/index.ts";
import { FixedTime, Time } from "../src/time/index.ts";

describe("partsandpatterns/app", () => {
  it("validates missing resources, ordering cycles, and dev-mode write ambiguities at game.start()", () => {
    const MissingRes = defineResource<{ value: number }>("MissingRes");
    const badGame = createGame({ mode: "test" }).addSystem(
      Update,
      system({ r: MissingRes }, () => {}).named("NeedsMissing")
    );
    expect(() => badGame.start()).toThrow(/NeedsMissing.*MissingRes/);

    // Ordering cycle
    const a = system({}, () => {}).named("SysA");
    const b = system({}, () => {}).named("SysB").after(a);
    const aCycled = a.after(b);
    const cycleGame = createGame({ mode: "test" })
      .addSystem(Update, aCycled)
      .addSystem(Update, b);
    expect(() => cycleGame.start()).toThrow(/Ordering cycle/);

    // Write ambiguity warnings are opt-in in dev mode
    const Counter = Component.Struct("Counter", { n: f32(0) });
    const silentWarnings: string[] = [];
    createGame({
      mode: "dev",
      onWarning: msg => silentWarnings.push(msg)
    })
      .addSystem(Update, system({ q: query({ c: mut(Counter) }) }, () => {}).named("Writer1"))
      .addSystem(Update, system({ q: query({ c: Counter }) }, () => {}).named("Reader1"))
      .start();
    expect(silentWarnings.length).toBe(0);

    const warnings: string[] = [];
    const ambigGame = createGame({
      mode: "dev",
      warnWriteAmbiguities: true,
      onWarning: msg => warnings.push(msg)
    })
      .addSystem(Update, system({ q: query({ c: mut(Counter) }) }, () => {}).named("Writer1"))
      .addSystem(Update, system({ q: query({ c: Counter }) }, () => {}).named("Reader1"));
    ambigGame.start();
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("Writer1");
    expect(warnings[0]).toContain("Reader1");
  });

  it("runs schedules, system sets, states, and double-buffered events deterministically", () => {
    const AppState = state<"menu" | "playing">("AppState", "menu");
    const Ping = defineEvent<string>("Ping");
    const log: string[] = [];

    const PhysicsSet = defineSystemSet("Physics");
    const fixedSys = system(
      { ft: FixedTime, pings: emit(Ping) },
      ({ ft, pings }) => {
        pings.send(`tick:${ft.tick}`);
        log.push(`fixed:${ft.tick}`);
      }
    ).inSet(PhysicsSet);

    const afterPhysics = system({}, () => {
      log.push("after-physics");
    }).after(PhysicsSet);

    const updateReader = system(
      { pings: read(Ping), counter: local(() => ({ seen: 0 })) },
      ({ pings, counter }) => {
        for(const msg of pings) {
          counter.seen++;
          log.push(`update-read:${msg}`);
        }
      }
    ).runIf(inState(AppState, "playing"));

    const renderReader = system(
      { pings: read(Ping) },
      ({ pings }) => {
        for(const msg of pings) {
          log.push(`render-read:${msg}`);
        }
      }
    );

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .use(AppState)
      .addEvent(Ping)
      .addSystem(Startup, system({}, () => { log.push("startup"); }))
      .addSystem(OnExit(AppState, "menu"), system({}, () => { log.push("exit-menu"); }))
      .addSystem(OnEnter(AppState, "playing"), system({}, () => { log.push("enter-playing"); }))
      .addSystem(PreUpdate, system({ next: nextState(AppState), t: Time }, ({ next, t }) => {
        if(t.elapsed > 0 && log.indexOf("enter-playing") === -1) {
          next.set("playing");
        }
      }))
      .addSystem(FixedUpdate, afterPhysics)
      .addSystem(FixedUpdate, fixedSys)
      .addSystem(Update, updateReader)
      .addSystem(Render, renderReader)
      .start();

    expect(log).toEqual(["startup"]);

    game.frame(1 / 60);
    expect(log).toEqual([
      "startup",
      "exit-menu",
      "enter-playing",
      "fixed:1",
      "after-physics",
      "update-read:tick:1",
      "render-read:tick:1"
    ]);
  });

  it("supports Fibers with synchronous reads, scoped cleanup, slots, await, and race/all", async () => {
    const Velocity = Component.Struct("Velocity", { x: f32(0) });
    const Dashing = Component.Tag("Dashing");
    const dashSlot = fiberSlot({ onConflict: "replace" });

    let exitCount = 0;
    let aborted = false;

    function dash(speed: number) {
      return fiber(function* (ctx) {
        const vel = ctx.require(Velocity);
        ctx.hold(Dashing);
        ctx.onExit(() => { exitCount++; });
        vel.x = speed;
        yield* ctx.wait(0.1);
        vel.x = 0;
      }, "dash");
    }

    const game = createGame({ mode: "test", fixedDt: 0.05 }).start();
    const player = game.world.spawn(Velocity({ x: 0 }));

    game.fibers.spawn(dash(10), { entity: player, slot: dashSlot });
    game.frame(0.05); // tick 1: starts fiber, sets vel=10, holds Dashing, yields wait(0.1)
    expect(game.world.get(player, Velocity)!.x).toBe(10);
    expect(game.world.has(player, Dashing)).toBe(true);

    // Replace in same slot -> cancels previous fiber (runs onExit, releases Dashing) and starts new one
    game.fibers.spawn(dash(20), { entity: player, slot: dashSlot });
    expect(exitCount).toBe(1);
    expect(game.world.has(player, Dashing)).toBe(false);

    game.frame(0.05); // starts replacement fiber
    expect(game.world.get(player, Velocity)!.x).toBe(20);
    expect(game.world.has(player, Dashing)).toBe(true);

    game.frame(0.1); // 2 fixed ticks (0.1s) -> completes wait(0.1), sets vel=0, cleans up
    expect(game.world.get(player, Velocity)!.x).toBe(0);
    expect(game.world.has(player, Dashing)).toBe(false);
    expect(exitCount).toBe(2);

    // Test await + AbortSignal cancellation on entity despawn
    const asyncFiber = fiber(function* (ctx) {
      yield* ctx.await(signal => new Promise<void>(() => {
        signal.addEventListener("abort", () => { aborted = true; });
      }));
    }, "async-load");

    const tempEntity = game.world.spawn();
    game.fibers.spawn(asyncFiber, { entity: tempEntity, schedule: Update });
    game.frame(0.016); // starts asyncFiber
    expect(aborted).toBe(false);

    game.world.despawn(tempEntity);
    game.frame(0.016); // detects despawn -> cancels fiber & aborts signal
    expect(aborted).toBe(true);

    // Test all() combinator
    let allResult: unknown[] | null = null;
    const comboFiber = fiber(function* (ctx) {
      allResult = yield* ctx.all(
        (function* () { yield* ctx.wait(0.05); return "a"; })(),
        (function* () { yield* ctx.wait(0.1); return "b"; })()
      );
    }, "combo");

    game.fibers.spawn(comboFiber, { schedule: FixedUpdate });
    game.frame(0.05); // starts comboFiber
    game.frame(0.1); // completes both waits
    expect(allResult as unknown).toEqual(["a", "b"]);
  });

  it("routes runtime errors to ErrorHandler and pauses on devOverlay", () => {
    const errors: string[] = [];
    const game = createGame({
      mode: "dev",
      onError: ErrorHandler.devOverlay
    })
      .addSystem(Update, system({ cmds: Commands }, () => {
        throw new Error("boom");
      }).named("Exploder"))
      .addSystem(Update, system({}, () => {
        errors.push("should-not-run-after-pause");
      }))
      .start();

    game.frame(0.016);
    expect(game.isPausedOnError).toBe(true);
    expect(game.lastError?.source).toEqual({ kind: "system", name: "Exploder", schedule: Update });
    expect(errors).toEqual([]);
  });

  it("supports class-based Features with typed static requires, options, and class-identity deduplication", () => {
    const built: string[] = [];

    class BasePlugin extends Feature {
      build(_game: Game): void {
        built.push("base");
      }
    }

    class ConfigPlugin extends Feature {
      static override readonly requires = [BasePlugin];
      constructor(private readonly label: string) {
        super();
      }
      build(_game: Game): void {
        built.push(`config:${this.label}`);
      }
    }

    // Missing prerequisite throws with class names
    expect(() => {
      createGame({ mode: "test" }).use(new ConfigPlugin("first")).start();
    }).toThrow("Feature \"ConfigPlugin\" requires feature \"BasePlugin\"");

    // Duplicate registration of same class (even with different args) is deduplicated
    built.length = 0;
    createGame({ mode: "test" })
      .use(BasePlugin)
      .use(BasePlugin)
      .use(new ConfigPlugin("a"))
      .use(new ConfigPlugin("b"))
      .start();

    expect(built).toEqual(["base", "config:a"]);
  });

  it("exports branded ScheduleKey values from partsandpatterns/app/schedule and rejects raw strings at type level", () => {
    const runs: string[] = [];
    const Mode = state("Mode", "a" as "a" | "b");
    const game = createGame({ mode: "test" })
      .use(Mode)
      .addSystem(Schedule.Startup, system({}, () => { runs.push("startup"); }))
      .addSystem(Schedule.Update, system({}, () => { runs.push("update"); }))
      .addSystem(Schedule.OnEnter(Mode, "b"), system({}, () => { runs.push("enter-b"); }))
      .start();

    // Compile-time checks: raw strings must not satisfy ScheduleKey or FiberSchedule
    function checkRawStringRejected(g: Game): void {
      // @ts-expect-error raw strings are not assignable to ScheduleKey
      g.addSystem("Update", system({}, () => {}));
      // @ts-expect-error raw strings are not assignable to FiberSchedule
      g.fibers.spawn(fiber(function* () {}), { schedule: "update" });
      // @ts-expect-error Startup is not a valid FiberSchedule (only Update | FixedUpdate)
      g.fibers.spawn(fiber(function* () {}), { schedule: Schedule.Startup });
    }
    expect(typeof checkRawStringRejected).toBe("function");

    game.frame(0.016);
    expect(runs).toEqual(["startup", "update"]);
  });

  it("supports default-factory initialization via game.insertResource(token)", () => {
    const WithDefault = defineResource<{ count: number }>("WithDefault", () => ({ count: 42 }));
    const WithoutDefault = defineResource<{ count: number }>("WithoutDefault");

    const game = createGame({ mode: "test" })
      .insertResource(WithDefault)
      .start();

    expect(game.world.requireResource(WithDefault)).toEqual({ count: 42 });

    expect(() => {
      // @ts-expect-error token without defaultFactory requires an explicit value
      createGame({ mode: "test" }).insertResource(WithoutDefault);
    }).toThrow("no defaultFactory defined");
  });

  it("enforces read-only access on non-mut resources and components at compile time", () => {
    const Score = defineResource<{ value: number }>("Score", () => ({ value: 0 }));
    const Counter = Component.Struct("Counter", { count: f32(0) });

    const readOnlySys = system(
      { score: Score, time: Time, q: query({ c: Counter }) },
      ({ score, time, q }) => {
        expect(score.value).toBe(0);
        expect(time.delta).toBeGreaterThanOrEqual(0);
        for(const [, { c }] of q) {
          expect(c.count).toBe(0);
        }
        function checkCompileTimeErrors(): void {
          // @ts-expect-error non-mut data resource is Readonly
          score.value = 1;
          // @ts-expect-error non-mut Time omits pause()
          time.pause();
          // @ts-expect-error non-mut Time scale is readonly
          time.scale = 2;
          for(const [, { c }] of q) {
            // @ts-expect-error non-mut component field is readonly
            c.count = 5;
          }
        }
        expect(typeof checkCompileTimeErrors).toBe("function");
      }
    );

    const mutSys = system(
      { score: mut(Score), time: mut(Time), q: query({ c: mut(Counter) }) },
      ({ score, time, q }) => {
        score.value = 10;
        time.scale = 2;
        for(const [, { c }] of q) {
          c.count = 7;
        }
      }
    );

    const game = createGame({ mode: "test" })
      .insertResource(Score)
      .addSystem(Update, readOnlySys)
      .addSystem(Update, mutSys.after(readOnlySys))
      .start();
    game.world.spawn(Counter());
    game.frame(0.016);
    expect(game.world.requireResource(Score).value).toBe(10);
  });

  it("supports value + type parity and Mutable<T> for resources and components in helper signatures", () => {
    const Score = defineResource<{ value: number }>("ParityScore", () => ({ value: 0 }));

    function readDelta(time: Time): number {
      return time.delta;
    }

    function speedUp(time: Mutable<Time>, factor: number): void {
      time.scale = factor;
    }

    function bumpScore(score: Mutable<typeof Score>): void {
      score.value += 5;
    }

    let seenDelta = -1;
    const game = createGame({ mode: "test" })
      .insertResource(Score)
      .addSystem(Update, system({ time: mut(Time), score: mut(Score) }, ({ time, score }) => {
        seenDelta = readDelta(time);
        speedUp(time, 2);
        bumpScore(score);
      }))
      .start();

    game.frame(0.025);
    expect(seenDelta).toBeCloseTo(0.025, 6);
    expect(game.world.requireResource(Time).scale).toBe(2);
    expect(game.world.requireResource(Score).value).toBe(5);
  });

  it("supports configureSet, configureSetChain, set-level runIf, and run condition combinators", () => {
    const GameState = state<"menu" | "playing" | "cutscene">("GameState", "menu");
    const InputSet = defineSystemSet("Input");
    const EmptyMidSet = defineSystemSet("EmptyMid");
    const GameplaySet = defineSystemSet("Gameplay");
    const CameraSet = defineSystemSet("Camera");

    const log: string[] = [];
    const game = createGame({ mode: "test" })
      .use(GameState)
      .configureSetChain(Update, InputSet, EmptyMidSet, GameplaySet, CameraSet)
      .configureSet(Update, GameplaySet, {
        runIf: whenAny(inState(GameState, "playing"), inState(GameState, "cutscene"))
      })
      .configureSet(Update, CameraSet, {
        runIf: whenAll(notInState(GameState, "menu"), whenNot(inState(GameState, "cutscene")))
      })
      // Register in reverse order to verify set-chain ordering
      .addSystem(Update, system({}, () => { log.push("camera"); }).inSet(CameraSet).named("Cam"))
      .addSystem(Update, system({}, () => { log.push("gameplay"); }).inSet(GameplaySet).named("Play"))
      .addSystem(Update, system({}, () => { log.push("input"); }).inSet(InputSet).named("In"))
      .start();

    // In "menu": only Input runs
    game.frame(0.016);
    expect(log).toEqual(["input"]);

    // Transition to "cutscene": Input -> Gameplay (Camera blocked by whenNot(cutscene))
    log.length = 0;
    game.world.requireResource(nextState(GameState)).set("cutscene");
    game.frame(0.016);
    expect(log).toEqual(["input", "gameplay"]);

    // Transition to "playing": Input -> Gameplay -> Camera
    log.length = 0;
    game.world.requireResource(nextState(GameState)).set("playing");
    game.frame(0.016);
    expect(log).toEqual(["input", "gameplay", "camera"]);

    // Set-level cycle detection (even with empty sets)
    const SetA = defineSystemSet("SetA");
    const SetB = defineSystemSet("SetB");
    const cyclic = createGame({ mode: "test" })
      .configureSet(Update, SetA, { before: SetB })
      .configureSet(Update, SetB, { before: SetA });
    expect(() => cyclic.start()).toThrow(/cycle/i);
  });
});
