import { describe, expect, it } from "bun:test";
import {
  createGame,
  defineEvent,
  defineSystemSet,
  emit,
  ErrorHandler,
  type ErrorSource,
  Every,
  Events,
  EventReader,
  fiber,
  type FiberHandle,
  fiberSlot,
  First,
  FixedUpdate,
  inState,
  Interval,
  local,
  nextState,
  notInState,
  OnEnter,
  OnExit,
  Feature,
  Last,
  PostStartup,
  PostUpdate,
  PreStartup,
  PreUpdate,
  type Game,
  read,
  Render,
  Startup,
  state,
  system,
  type SystemDef,
  Update,
  whenAll,
  whenAny,
  whenNot
} from "../src/app/index.ts";
import * as Schedule from "../src/app/schedule.ts";
import { changed, Commands, Component, defineResource, f32, mut, query, type Mutable } from "../src/ecs/index.ts";
import { FixedTime, RealTime, Time } from "../src/time/index.ts";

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
        for(const { c } of q) {
          expect(c.count).toBe(0);
        }
        function checkCompileTimeErrors(): void {
          // @ts-expect-error non-mut data resource is Readonly
          score.value = 1;
          // @ts-expect-error non-mut Time omits pause()
          time.pause();
          // @ts-expect-error non-mut Time scale is readonly
          time.scale = 2;
          for(const { c } of q) {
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
        for(const { c } of q) {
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

  it("avoids event ID namespace collisions between addEvent and auto-registered events", () => {
    const AutoEv = defineEvent<string>("AutoEv");
    // Create an explicit event whose EventToken.id matches AutoEv.resourceToken.id
    let ExplicitEv = defineEvent<string>("ExplicitEv");
    while(ExplicitEv.id < AutoEv.resourceToken.id) {
      ExplicitEv = defineEvent<string>(`PadEv_${ExplicitEv.id}`);
    }

    const explicitSeen: string[][] = [];
    const autoSeen: string[][] = [];
    let frameNum = 0;

    const game = createGame({ mode: "test" })
      .addEvent(ExplicitEv)
      .addEvent(ExplicitEv) // idempotent duplicate call
      .addSystem(Update, system(
        { expOut: emit(ExplicitEv), autoOut: emit(AutoEv) },
        ({ expOut, autoOut }) => {
          frameNum++;
          if(frameNum === 1) {
            expOut.send("e1");
            autoOut.send("a1");
          }
        }
      ).named("EmitBoth"))
      .addSystem(Render, system(
        { expIn: read(ExplicitEv), autoIn: read(AutoEv) },
        ({ expIn, autoIn }) => {
          explicitSeen.push(expIn.read());
          autoSeen.push(autoIn.read());
        }
      ).named("ReadBoth"))
      .start();

    game.frame(0.016); // frame 1: emits e1, a1; readers consume them; swapBuffers moves current -> previous
    game.frame(0.016); // frame 2: swapBuffers clears previous
    game.frame(0.016); // frame 3: both stores should be empty for a fresh reader

    expect(explicitSeen).toEqual([["e1"], [], []]);
    expect(autoSeen).toEqual([["a1"], [], []]);

    // Fresh readers after 2 swaps must see empty buffers on both stores
    const freshExplicit = new EventReader(game.world.requireResource(ExplicitEv.resourceToken));
    const freshAuto = new EventReader(game.world.requireResource(AutoEv.resourceToken));
    expect(freshExplicit.isEmpty()).toBe(true);
    expect(freshAuto.isEmpty()).toBe(true);
  });

  it("assigns unique IDs to derived SystemDefs while preserving ordering semantics and rejecting exact duplicates", () => {
    const log: string[] = [];
    const base = system({}, () => {
      log.push("base");
    });

    // Two systems derived from the same base can coexist and be ordered relative to each other
    const s1 = base.named("s1");
    const s2 = base.named("s2").after(s1);
    const afterBase = system({}, () => { log.push("after-base"); }).after(base);

    const game = createGame({ mode: "test" })
      .addSystem(Update, afterBase)
      .addSystem(Update, s2)
      .addSystem(Update, s1)
      .start();

    game.frame(0.016);
    expect(log).toEqual(["base", "base", "after-base"]);

    // Ordering targeting an unregistered base still resolves to its derived system (including set configs)
    const orderLog: string[] = [];
    const SetA = defineSystemSet("SetA");
    const rawCore = system({}, () => { orderLog.push("core"); }).named("core");
    const derivedCore = rawCore.named("core-derived");
    const beforeCore = system({}, () => { orderLog.push("before-core"); }).inSet(SetA);
    const afterCore = system({}, () => { orderLog.push("after-core"); }).after(rawCore);

    const orderGame = createGame({ mode: "test" })
      .configureSet(Update, SetA, { before: rawCore })
      .addSystem(Update, afterCore)
      .addSystem(Update, derivedCore)
      .addSystem(Update, beforeCore)
      .start();

    orderGame.frame(0.016);
    expect(orderLog).toEqual(["before-core", "core", "after-core"]);

    // Exact duplicate SystemDef registration in the same schedule is rejected
    const dup = system({}, () => {}).named("Dup");
    expect(() => {
      createGame({ mode: "test" })
        .addSystem(Update, dup)
        .addSystem(Update, dup);
    }).toThrow(/Duplicate system "Dup"/);

    // Same SystemDef in different schedules is still allowed
    const sharedLog: string[] = [];
    const shared = system({}, () => { sharedLog.push("ran"); }).named("Shared");
    const multiSched = createGame({ mode: "test" })
      .addSystem(Startup, shared)
      .addSystem(Update, shared)
      .start();
    multiSched.frame(0.016);
    expect(sharedLog).toEqual(["ran", "ran"]);
  });

  it("deduplicates StateDef registration and fires OnEnter for initial states on game.start()", () => {
    const Phase = state<"boot" | "play">("Phase", "boot");
    const Mode = state<"normal" | "hard">("Mode", "normal");
    const log: string[] = [];

    const game = createGame({ mode: "test" })
      .use(Phase)
      .use(Phase) // duplicate must be ignored
      .use(Mode)
      .addSystem(PreStartup, system({}, () => { log.push("pre-startup"); }))
      .addSystem(Startup, system({}, () => { log.push("startup"); }))
      .addSystem(PostStartup, system({}, () => { log.push("post-startup"); }))
      .addSystem(OnEnter(Phase, "boot"), system({}, () => { log.push("enter-boot"); }))
      .addSystem(OnEnter(Mode, "normal"), system({}, () => { log.push("enter-normal"); }))
      .addSystem(OnExit(Phase, "boot"), system({}, () => { log.push("exit-boot"); }))
      .addSystem(OnEnter(Phase, "play"), system({}, () => { log.push("enter-play"); }))
      .start();

    expect(log).toEqual([
      "pre-startup",
      "startup",
      "post-startup",
      "enter-boot",
      "enter-normal"
    ]);

    log.length = 0;
    game.world.requireResource(nextState(Phase)).set("play");
    game.frame(0.016);
    expect(log).toEqual(["exit-boot", "enter-play"]);

    // Startup error with devOverlay pauses before initial OnEnter runs
    const errorLog: string[] = [];
    const BrokenState = state<"init" | "done">("BrokenState", "init");
    const brokenGame = createGame({ mode: "dev", onError: ErrorHandler.devOverlay })
      .use(BrokenState)
      .addSystem(Startup, system({}, () => {
        throw new Error("startup-boom");
      }).named("BrokenStartup"))
      .addSystem(OnEnter(BrokenState, "init"), system({}, () => {
        errorLog.push("should-not-enter");
      }))
      .start();

    expect(brokenGame.isPausedOnError).toBe(true);
    expect(errorLog).toEqual([]);
  });

  it("guards Game.frame() against NaN and non-finite deltas without poisoning clocks", () => {
    const game = createGame({ mode: "test", fixedDt: 0.05 }).start();
    game.frame(0.05);
    game.frame(Number.NaN);
    game.frame(Number.POSITIVE_INFINITY);
    game.frame(Number.NEGATIVE_INFINITY);
    game.frame(-0.5);

    const real = game.world.requireResource(RealTime);
    const virtual = game.world.requireResource(Time);
    const fixed = game.world.requireResource(FixedTime);

    expect(Number.isFinite(real.elapsed)).toBe(true);
    expect(real.elapsed).toBeCloseTo(0.05, 6);
    expect(Number.isFinite(virtual.elapsed)).toBe(true);
    expect(virtual.elapsed).toBeCloseTo(0.05, 6);
    expect(Number.isFinite(fixed.overstep)).toBe(true);
    expect(fixed.tick).toBe(1);

    // Subsequent valid frame continues normally
    game.frame(0.05);
    expect(real.elapsed).toBeCloseTo(0.1, 6);
    expect(fixed.tick).toBe(2);
  });

  it("supports zero-allocation EventReader.isEmpty() and EventReader.clear()", () => {
    const store = new Events<number>();
    const readerA = new EventReader(store);
    const readerB = new EventReader(store);

    let readSinceCalls = 0;
    const origReadSince = store._readSince.bind(store);
    store._readSince = (lastSeq: number) => {
      readSinceCalls++;
      return origReadSince(lastSeq);
    };

    expect(readerA.isEmpty()).toBe(true);
    store.send(1);
    store.send(2);
    expect(readerA.isEmpty()).toBe(false);
    expect(readSinceCalls).toBe(0);

    // clear() discards queued events for readerA only, without calling _readSince
    readerA.clear();
    expect(readerA.isEmpty()).toBe(true);
    expect(readSinceCalls).toBe(0);
    expect(readerA.read()).toEqual([]);

    // readerB still sees the events
    expect(readerB.isEmpty()).toBe(false);
    expect(readerB.read()).toEqual([1, 2]);
    expect(readerB.isEmpty()).toBe(true);

    // Subsequent events are still seen by readerA
    store.send(3);
    expect(readerA.isEmpty()).toBe(false);
    expect(readerA.read()).toEqual([3]);
    expect(readerA.isEmpty()).toBe(true);
  });

  it("cancels losing race() branches, handles empty race()/all(), and settles pre-settled branches without a 1-tick stall", () => {
    const errors: Array<{ err: unknown, source: ErrorSource }> = [];
    const game = createGame({
      mode: "test",
      fixedDt: 0.05,
      onError: (err, source) => { errors.push({ err, source }); }
    }).start();

    // 1. Losing branch in race() runs finally cleanup and aborts AbortSignal
    let loserCleanedUp = false;
    let loserAborted = false;
    let raceWinner: unknown = null;

    const raceFiber = fiber(function* (ctx) {
      raceWinner = yield* ctx.race(
        (function* () {
          yield* ctx.wait(0.05);
          return "fast";
        })(),
        (function* () {
          try {
            yield* ctx.await(signal => new Promise<string>(() => {
              signal.addEventListener("abort", () => { loserAborted = true; });
            }));
            return "slow";
          } finally {
            loserCleanedUp = true;
          }
        })()
      );
    }, "race-cancel");

    game.fibers.spawn(raceFiber, { schedule: FixedUpdate });
    game.frame(0.05); // starts raceFiber
    expect(loserCleanedUp).toBe(false);
    expect(loserAborted).toBe(false);

    game.frame(0.05); // fast branch completes -> cancels loser
    expect(raceWinner).toBe("fast");
    expect(loserCleanedUp).toBe(true);
    expect(loserAborted).toBe(true);

    // 2. Empty race() and empty all() settle immediately on first tick (no hang, no 1-tick stall)
    let emptyRaceDone = false;
    let emptyRaceVal: unknown = "unset";
    let emptyAllVal: unknown = "unset";

    game.fibers.spawn(fiber(function* (ctx) {
      emptyRaceVal = yield* ctx.race();
      emptyRaceDone = true;
      emptyAllVal = yield* ctx.all();
    }, "empty-combinators"), { schedule: FixedUpdate });

    game.frame(0.05); // single tick must complete both
    expect(emptyRaceDone).toBe(true);
    expect(emptyRaceVal).toBeUndefined();
    expect(emptyAllVal).toEqual([]);

    // 3. Pre-settled branches in race() and all() resolve on the first tick and cancel already-started losers
    let preSettledRace: unknown = null;
    let preSettledLoserCleaned = false;
    let preSettledAll: unknown = null;

    game.fibers.spawn(fiber(function* (ctx) {
      preSettledRace = yield* ctx.race(
        (function* () {
          try {
            yield* ctx.wait(1);
            return "slow";
          } finally {
            preSettledLoserCleaned = true;
          }
        })(),
        // oxlint-disable-next-line require-yield
        (function* () { return "instant"; })()
      );
      preSettledAll = yield* ctx.all(
        // oxlint-disable-next-line require-yield
        (function* () { return 1; })(),
        // oxlint-disable-next-line require-yield
        (function* () { return 2; })()
      );
    }, "pre-settled"), { schedule: FixedUpdate });

    game.frame(0.05); // single tick: no 1-tick stall
    expect(preSettledRace).toBe("instant");
    expect(preSettledLoserCleaned).toBe(true);
    expect(preSettledAll).toEqual([1, 2]);

    // 4. Throwing finally in a losing race() branch routes to onError without breaking winner or other losers
    let secondLoserCleaned = false;
    let winnerResult: unknown = null;
    function fail(msg: string): never {
      throw new Error(msg);
    }

    game.fibers.spawn(fiber(function* (ctx) {
      winnerResult = yield* ctx.race(
        (function* () {
          yield* ctx.wait(0.05);
          return "ok";
        })(),
        (function* () {
          try {
            yield* ctx.wait(1);
          } finally {
            fail("loser-cleanup-boom");
          }
        })(),
        (function* () {
          try {
            yield* ctx.wait(1);
          } finally {
            secondLoserCleaned = true;
          }
        })()
      );
    }, "race-throwing-loser"), { schedule: FixedUpdate });

    game.frame(0.05);
    game.frame(0.05);
    expect(winnerResult).toBe("ok");
    expect(secondLoserCleaned).toBe(true);
    expect(errors.length).toBe(1);
    expect((errors[0]!.err as Error).message).toBe("loser-cleanup-boom");
    expect(errors[0]!.source).toEqual({ kind: "fiber", name: "race-throwing-loser", entity: undefined });

    // 5. Nested race/all cancellation and parent fiber cancellation run inner finally blocks
    let nestedInnerCleaned = false;
    let parentCancelInnerCleaned = false;

    game.fibers.spawn(fiber(function* (ctx) {
      yield* ctx.race(
        (function* () {
          yield* ctx.wait(0.05);
          return "outer-win";
        })(),
        (function* () {
          yield* ctx.all(
            (function* () {
              try {
                yield* ctx.wait(1);
              } finally {
                nestedInnerCleaned = true;
              }
            })()
          );
        })()
      );
    }, "nested-race-cancel"), { schedule: FixedUpdate });

    const parentHandle = game.fibers.spawn(fiber(function* (ctx) {
      yield* ctx.all(
        (function* () {
          try {
            yield* ctx.wait(1);
          } finally {
            parentCancelInnerCleaned = true;
          }
        })()
      );
    }, "parent-cancel-all"), { schedule: FixedUpdate });

    game.frame(0.05); // starts both
    expect(nestedInnerCleaned).toBe(false);
    expect(parentCancelInnerCleaned).toBe(false);

    parentHandle.cancel();
    expect(parentCancelInnerCleaned).toBe(true);

    game.frame(0.05); // outer-win finishes -> cancels nested all() branch
    expect(nestedInnerCleaned).toBe(true);
  });

  it("leaves settled awaits and finished child fibers alone when the parent is cancelled", async () => {
    const game = createGame({ mode: "test", fixedDt: 0.05 }).start();
    const sharedSlot = fiberSlot({ onConflict: "ignore" });

    const signals: AbortSignal[] = [];
    const children: FiberHandle[] = [];
    let awaitIterations = 0;
    let rejectedAwaits = 0;
    let childExits = 0;

    function settled<T>(promise: Promise<T>): (signal: AbortSignal) => Promise<T> {
      return signal => {
        signals.push(signal);
        return promise;
      };
    }

    const child = fiber(function* (ctx) {
      ctx.onExit(() => { childExits++; });
      yield* ctx.await(settled(Promise.resolve()));
    }, "child");

    const handle = game.fibers.spawn(fiber(function* (ctx) {
      for(let i = 0; i < 5; i++) {
        yield* ctx.await(settled(Promise.resolve(i)));
        awaitIterations++;
      }
      for(let i = 0; i < 3; i++) {
        try {
          yield* ctx.await(settled(Promise.reject(new Error(`reject-${i}`))));
        } catch {
          rejectedAwaits++;
        }
      }
      for(let i = 0; i < 5; i++) {
        children.push(ctx.fork(child));
        yield* ctx.nextFrame();
      }
      // With onConflict:"ignore", the second fork returns an alias of the first
      children.push(ctx.fork(child, { slot: sharedSlot }));
      children.push(ctx.fork(child, { slot: sharedSlot }));
      yield* ctx.wait(10);
    }, "long-loop"), { schedule: Update });

    for(let i = 0; i < 30; i++) {
      game.frame(0.016);
      await Promise.resolve();
    }

    expect(awaitIterations).toBe(5);
    expect(rejectedAwaits).toBe(3);
    expect(children.map(c => c.done)).toEqual(Array(7).fill(true));
    expect(childExits).toBe(6);
    expect(handle.done).toBe(false);

    handle.cancel();

    expect(signals.length).toBe(14);
    expect(signals.some(signal => signal.aborted)).toBe(false);
    expect(children.some(c => c.cancelled)).toBe(false);
    expect(childExits).toBe(6);
  });

  it("aborts in-flight awaits and cancels running child fibers when the parent is cancelled", async () => {
    const game = createGame({ mode: "test", fixedDt: 0.05 }).start();

    const signals = new Map<string, AbortSignal>();
    let child: FiberHandle | undefined;

    function pending(name: string): (signal: AbortSignal) => Promise<void> {
      return signal => {
        signals.set(name, signal);
        return new Promise(() => {});
      };
    }

    const handle = game.fibers.spawn(fiber(function* (ctx) {
      child = ctx.fork(fiber(function* (childCtx) {
        yield* childCtx.await(pending("child"));
      }, "running-child"));
      yield* ctx.all(
        ctx.await(signal => {
          signals.set("settled", signal);
          return Promise.resolve();
        }),
        ctx.await(pending("parent"))
      );
    }, "waiting-parent"), { schedule: Update });

    for(let i = 0; i < 3; i++) {
      game.frame(0.016);
      await Promise.resolve();
    }
    expect([...signals.keys()].sort()).toEqual(["child", "parent", "settled"]);
    expect([...signals.values()].some(signal => signal.aborted)).toBe(false);
    expect(child!.done).toBe(false);

    handle.cancel();

    expect(signals.get("parent")!.aborted).toBe(true);
    expect(signals.get("child")!.aborted).toBe(true);
    expect(signals.get("settled")!.aborted).toBe(false);
    expect(child!.cancelled).toBe(true);
  });

  it("routes despawn cancellation errors to onError without aborting remaining fibers in step()", () => {
    const errors: Array<{ err: unknown, source: ErrorSource }> = [];
    const game = createGame({
      mode: "test",
      fixedDt: 0.05,
      onError: (err, source) => { errors.push({ err, source }); }
    }).start();

    const victim = game.world.spawn();
    let victimSecondOnExitRan = false;
    let survivorTicks = 0;

    function fail(msg: string): never {
      throw new Error(msg);
    }

    const throwingCleanupFiber = fiber(function* (ctx) {
      ctx.onExit(() => { victimSecondOnExitRan = true; });
      ctx.onExit(() => { throw new Error("onExit-boom"); });
      try {
        yield* ctx.wait(10);
      } finally {
        fail("finally-boom");
      }
    }, "victim-fiber");

    const survivorFiber = fiber(function* (ctx) {
      while(true) {
        survivorTicks++;
        yield* ctx.nextFrame();
      }
    }, "survivor-fiber");

    game.fibers.spawn(throwingCleanupFiber, { entity: victim, schedule: Update });
    const survivorHandle = game.fibers.spawn(survivorFiber, { schedule: Update });

    game.frame(0.016); // starts both fibers
    expect(survivorTicks).toBe(1);

    game.world.despawn(victim);
    game.frame(0.016); // despawn cancels victim-fiber, catches both cleanup errors, and still steps survivor-fiber

    expect(victimSecondOnExitRan).toBe(true);
    expect(survivorTicks).toBe(2);
    expect(errors.map(e => (e.err as Error).message)).toEqual(["finally-boom", "onExit-boom"]);
    expect(errors[0]!.source).toEqual({ kind: "fiber", name: "victim-fiber", entity: victim });
    expect(errors[1]!.source).toEqual({ kind: "fiber", name: "victim-fiber", entity: victim });

    survivorHandle.cancel();

    // With ErrorHandler.rethrow, cleanup still completes and dead tasks are compacted before rethrowing
    const rethrowGame = createGame({ mode: "test", onError: ErrorHandler.rethrow }).start();
    const rethrowVictim = rethrowGame.world.spawn();
    let rethrowOnExitRan = false;
    rethrowGame.fibers.spawn(fiber(function* (ctx) {
      ctx.onExit(() => { rethrowOnExitRan = true; });
      try {
        yield* ctx.wait(10);
      } finally {
        fail("rethrow-finally-boom");
      }
    }, "rethrow-victim"), { entity: rethrowVictim, schedule: Update });

    rethrowGame.frame(0.016);
    expect(rethrowGame.fibers.activeCount).toBe(1);
    rethrowGame.world.despawn(rethrowVictim);
    expect(() => rethrowGame.frame(0.016)).toThrow("rethrow-finally-boom");
    expect(rethrowOnExitRan).toBe(true);
    expect(rethrowGame.fibers.activeCount).toBe(0);
  });
});

describe("interval systems", () => {
  // Records the frame number and Interval values of every run
  function probe(log: Array<{ frame: number, delta: number, count: number }>, frame: () => number) {
    return system({ interval: Interval }, ({ interval }) => {
      log.push({ frame: frame(), delta: interval.delta, count: interval.count });
    });
  }

  it("fires after full intervals at any frame rate without long-run drift", () => {
    for(const fps of [30, 60, 144]) {
      const game = createGame({ mode: "test" });
      const log: Array<{ frame: number, delta: number, count: number }> = [];
      let frame = 0;
      game.addSystem(Every.seconds(0.2), probe(log, () => frame)).start();
      for(frame = 1; frame <= fps * 100; frame++) game.frame(1 / fps);

      expect(log.length).toBe(500);
      expect(log.every(run => run.count === 1)).toBe(true);
      expect(log.every((run, i) => run.frame === Math.ceil((i + 1) * fps / 5))).toBe(true);
    }

    // One simulated hour: every boundary lands on its exact frame, once
    const game = createGame({ mode: "test" });
    const log: Array<{ frame: number, delta: number, count: number }> = [];
    let frame = 0;
    game.addSystem(Every.seconds(0.2), probe(log, () => frame)).start();
    for(frame = 1; frame <= 60 * 3600; frame++) game.frame(1 / 60);
    expect(log.length).toBe(18000);
    expect(log.every((run, i) => run.frame === (i + 1) * 12 && run.count === 1)).toBe(true);

    // Uneven frame deltas keep the boundaries anchored to elapsed time
    const uneven = createGame({ mode: "test" });
    const runs: Array<{ frame: number, delta: number, count: number }> = [];
    uneven.addSystem(Every.seconds(0.2), probe(runs, () => 0)).start();
    let total = 0;
    for(let i = 0; i < 5000; i++) {
      const dt = (1 + (i * 7919) % 97) / 1000;
      total += dt;
      uneven.frame(dt);
    }
    expect(runs.length).toBe(Math.floor(total / 0.2));
  });

  it("never runs at start and first runs after one full interval", () => {
    const log: string[] = [];
    let frame = 0;
    const game = createGame({ mode: "test" })
      .addSystem(Every.frames(10), system({}, () => { log.push(`frames@${frame}`); }))
      .addSystem(Every.frames(1), system({ interval: Interval }, ({ interval }) => {
        if(frame === 1) log.push(`every@${frame}:${interval.delta}:${interval.count}`);
      }))
      .addSystem(Every.seconds(0.5), system({}, () => { log.push(`seconds@${frame}`); }))
      .start();
    expect(log).toEqual([]);
    for(frame = 1; frame <= 30; frame++) game.frame(0.1);
    expect(log).toEqual([
      "every@1:1:1",
      "seconds@5",
      "frames@10",
      "seconds@10",
      "seconds@15",
      "frames@20",
      "seconds@20",
      "seconds@25",
      "frames@30",
      "seconds@30"
    ]);
  });

  it("follows pause and time scale for seconds, but not for realSeconds or frames", () => {
    const counts = { virtual: 0, real: 0, frames: 0 };
    const game = createGame({ mode: "test" })
      .addSystem(Every.seconds(0.5), system({ time: Time, interval: Interval }, ({ time, interval }) => {
        counts.virtual++;
        // Time.delta stays the frame delta, Interval.delta spans the whole period
        expect(time.delta).toBeLessThan(interval.delta);
      }))
      .addSystem(Every.realSeconds(0.5), system({}, () => { counts.real++; }))
      .addSystem(Every.frames(5), system({}, () => { counts.frames++; }))
      .start();
    const time = game.world.requireResource(Time);
    function step(frames: number): void {
      for(let i = 0; i < frames; i++) game.frame(0.1);
    }

    step(3);
    time.pause();
    step(20);
    expect(counts).toEqual({ virtual: 0, real: 4, frames: 4 });

    // The 0.3s accumulated before the pause still counts
    time.unpause();
    step(2);
    expect(counts.virtual).toBe(1);

    time.scale = 0.5;
    step(10);
    expect(counts.virtual).toBe(2);

    time.scale = 2;
    step(5);
    expect(counts.virtual).toBe(4);
    expect(counts.real).toBe(8);
    expect(counts.frames).toBe(8);
  });

  it("collapses missed intervals into one run and preserves the phase remainder", () => {
    const game = createGame({ mode: "test", maxFrameDelta: 10 });
    const log: Array<{ frame: number, delta: number, count: number }> = [];
    let frame = 0;
    let last: object | undefined;
    let reused = true;
    game
      .addSystem(Every.seconds(0.5), probe(log, () => frame))
      .addSystem(Every.frames(1), system({ interval: Interval }, ({ interval }) => {
        if(last && last !== interval) reused = false;
        last = interval;
      }))
      .start();
    for(const dt of [1.7, 0.25, 0.1, 3]) {
      frame++;
      game.frame(dt);
    }

    expect(log.map(run => [run.frame, run.count])).toEqual([[1, 3], [3, 1], [4, 6]]);
    expect(log[0]!.delta).toBeCloseTo(1.7);
    expect(log[1]!.delta).toBeCloseTo(0.35);
    expect(log[2]!.delta).toBeCloseTo(3);
    expect(reused).toBe(true);

    // realSeconds only sees the delta that survives maxFrameDelta
    const clamped = createGame({ mode: "test" });
    const runs: Array<{ frame: number, delta: number, count: number }> = [];
    clamped.addSystem(Every.realSeconds(0.1), probe(runs, () => 0)).start();
    clamped.frame(10);
    expect(runs).toEqual([{ frame: 0, delta: 0.25, count: 2 }]);
  });

  it("consumes deadlines reached while run conditions are false", () => {
    const Gate = defineSystemSet("Gate");
    let open = false;
    let frame = 0;
    const direct: Array<{ frame: number, delta: number, count: number }> = [];
    const viaSet: Array<{ frame: number, delta: number, count: number }> = [];
    const game = createGame({ mode: "test" })
      .configureSet(Update, Gate, { runIf: () => open })
      .addSystem(Every.frames(10), probe(direct, () => frame).runIf(() => open))
      .addSystem(Every.frames(10), probe(viaSet, () => frame).inSet(Gate))
      .start();
    for(frame = 1; frame <= 40; frame++) {
      open = frame > 25;
      game.frame(0.01);
    }

    const expected = [{ frame: 30, delta: 30, count: 3 }, { frame: 40, delta: 10, count: 1 }];
    expect(direct).toEqual(expected);
    expect(viaSet).toEqual(expected);
  });

  it("orders interval systems with Update systems and flushes their commands", () => {
    const Marker = Component.Tag("IntervalMarker");
    const Early = defineSystemSet("Early");
    const Late = defineSystemSet("Late");
    const log: string[] = [];

    const last = system({ q: query({ m: Marker }) }, ({ q }) => { log.push(`last:${q.count()}`); }).inSet(Late);
    const spawner = system({ commands: Commands }, ({ commands }) => {
      log.push("spawner");
      commands.spawn(Marker);
    });
    const first = system({}, () => { log.push("first"); }).before(spawner);
    const early = system({}, () => { log.push("early"); }).inSet(Early);

    const game = createGame({ mode: "test" })
      .configureSetChain(Update, Early, Late)
      .addSystem(Update, last)
      .addSystem(Every.frames(2), spawner)
      .addSystem(Update, first)
      .addSystem(Update, early)
      .start();
    game.frame(0.01);
    expect(log).toEqual(["first", "early", "last:0"]);
    log.length = 0;
    game.frame(0.01);
    expect(log).toEqual(["first", "early", "spawner", "last:1"]);

    expect(() => createGame().addSystem(Update, spawner).addSystem(Every.frames(2), spawner)).toThrow(/Duplicate system/);
    expect(() => createGame().addSystem(Every.frames(2), spawner).addSystem(Every.seconds(1), spawner)).toThrow(/Duplicate system/);

    const warnings: string[] = [];
    const Value = Component.Struct("IntervalValue", { n: f32(0) });
    createGame({ mode: "dev", warnWriteAmbiguities: true, onWarning: msg => warnings.push(msg) })
      .addSystem(Every.seconds(1), system({ q: query({ v: mut(Value) }) }, () => {}).named("PeriodicWriter"))
      .addSystem(Update, system({ q: query({ v: Value }) }, () => {}).named("Reader"))
      .start();
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("PeriodicWriter");
  });

  it("leaves ticks, queries and observers untouched between runs so Changed covers skipped frames", () => {
    const Value = Component.Struct("SkippedValue", { n: f32(0) });
    const seen: number[] = [];
    const recorded: string[] = [];
    let frame = 0;
    const writer = system({ q: query({ v: mut(Value) }) }, ({ q }) => {
      for(const { v } of q) v.n++;
    }).named("Writer").runIf(() => frame === 7);
    const game = createGame({ mode: "test" })
      .addSystem(Update, writer)
      .addSystem(Every.frames(5), system({ q: query({ v: Value }).where(changed(Value)) }, ({ q }) => {
        seen.push(q.count());
      }).named("Periodic"))
      .start();
    game.world.spawn(Value());
    game.setFrameObserver({
      beginFrame() {},
      now: () => 0,
      record: (kind, name) => { if(kind === "system") recorded.push(name); },
      endFrame() {}
    });

    for(frame = 1; frame <= 20; frame++) {
      const tick = game.world.changeTick;
      game.frame(0.01);
      if(frame % 5 !== 0 && frame !== 7) expect(game.world.changeTick).toBe(tick);
    }

    expect(seen).toEqual([1, 1, 0, 0]);
    expect(recorded).toEqual(["Periodic", "Writer", "Periodic", "Periodic", "Periodic"]);
  });

  it("rejects Interval on ordinary schedules and invalid trigger arguments", () => {
    const sys = system({ interval: Interval }, () => {}).named("Periodic");
    for(const schedule of [Update, Startup, FixedUpdate]) {
      expect(() => createGame().addSystem(schedule, sys)).toThrow(/"Periodic".*uses Interval.*Every/);
    }

    for(const seconds of [0, -1, NaN, Infinity]) {
      expect(() => Every.seconds(seconds)).toThrow(/finite number > 0/);
      expect(() => Every.realSeconds(seconds)).toThrow(/finite number > 0/);
    }
    for(const frames of [0, -1, 1.5, NaN, Infinity]) {
      expect(() => Every.frames(frames)).toThrow(/integer >= 1/);
    }
  });
});

describe("event-triggered systems", () => {
  const Ping = defineEvent<{ n: number }>("TriggerPing");
  const Pong = defineEvent<{ n: number }>("TriggerPong");

  // Sends an event of the given type from outside the schedules
  function send<T>(game: Game, event: ReturnType<typeof defineEvent<T>>, data: T): void {
    game.world.requireResource(event.resourceToken).send(data);
  }

  // Records the batch of every run
  function collect(batches: number[][]) {
    return system({ pings: read(Ping) }, ({ pings }) => {
      batches.push(pings.read().map(ping => ping.n));
    });
  }

  it("is not invoked on idle frames and delivers bursts in order to every consumer", () => {
    const Value = Component.Struct("EventSkippedValue", { n: f32(0) });
    const first: number[][] = [];
    const second: number[][] = [];
    const ordinary: number[] = [];
    const changedCounts: number[] = [];
    const recorded: string[] = [];
    let write = false;
    const game = createGame({ mode: "test" })
      .addSystem(Update, system({ q: query({ v: mut(Value) }) }, ({ q }) => {
        for(const { v } of q) v.n++;
      }).named("Writer").runIf(() => write))
      .addSystem(Ping, collect(first).named("First"))
      .addSystem(Ping, collect(second).named("Second"))
      .addSystem(Ping, system({ pings: read(Ping), q: query({ v: Value }).where(changed(Value)) }, ({ q }) => {
        changedCounts.push(q.count());
      }).named("Changes"))
      .addSystem(Update, system({ pings: read(Ping) }, ({ pings }) => {
        for(const { n } of pings) ordinary.push(n);
      }).named("Ordinary"))
      .start();
    game.world.spawn(Value());
    game.setFrameObserver({
      beginFrame() {},
      now: () => 0,
      record: (kind, name) => { if(kind === "system" && name !== "Ordinary") recorded.push(name); },
      endFrame() {}
    });

    function idle(frames: number): void {
      recorded.length = 0;
      for(let i = 0; i < frames; i++) {
        const tick = game.world.changeTick;
        game.frame(0.01);
        // Only the ordinary reader advances the tick
        expect(game.world.changeTick).toBe(tick + 1);
      }
      expect(recorded).toEqual([]);
    }

    idle(300);
    expect([first, second]).toEqual([[], []]);

    send(game, Ping, { n: 1 });
    game.frame(0.01);
    idle(300);

    write = true;
    game.frame(0.01);
    write = false;
    idle(3);
    for(const n of [2, 3, 4]) send(game, Ping, { n });
    game.frame(0.01);
    idle(300);

    expect(first).toEqual([[1], [2, 3, 4]]);
    expect(second).toEqual(first);
    expect(ordinary).toEqual([1, 2, 3, 4]);
    // The write made during an idle stretch is still seen by the next run
    expect(changedCounts).toEqual([1, 1]);
  });

  it("delivers events sent before its turn that frame and later ones the next frame", () => {
    const Phase = defineEvent<string>("TriggerPhase");
    const arrivals: Array<[number, string[]]> = [];
    let frame = 0;

    function sender(label: string) {
      return system({ out: emit(Phase) }, ({ out }) => {
        if(frame <= 1) out.send(label);
      }).named(label);
    }

    const handler = system({ phases: read(Phase) }, ({ phases }) => {
      arrivals.push([frame, phases.read()]);
    }).named("Handler");
    const game = createGame({ mode: "test", fixedDt: 0.01 })
      .addSystem(Startup, sender("startup"))
      .addSystem(First, sender("first"))
      .addSystem(PreUpdate, sender("preUpdate"))
      .addSystem(FixedUpdate, sender("fixed"))
      .addSystem(Update, sender("earlier"))
      .addSystem(Phase, handler)
      .addSystem(Update, sender("later").after(handler))
      .addSystem(PostUpdate, sender("postUpdate"))
      .addSystem(Render, sender("render"))
      .addSystem(Last, sender("last"))
      .start();
    game.fibers.spawn(fiber(function* (ctx) {
      ctx.emit(Phase, "fiber");
      yield* ctx.nextFrame();
    }), { schedule: Update });

    for(frame = 1; frame <= 6; frame++) {
      game.frame(0.035);
    }

    expect(arrivals).toEqual([
      [1, ["startup", "first", "preUpdate", "fixed", "fixed", "fixed", "earlier"]],
      [2, ["later", "fiber", "postUpdate", "render", "last"]]
    ]);
  });

  it("delivers its own emissions on the next frame, even after reading or clearing again", () => {
    const runs: Array<{ frame: number, batch: number[], rest: number[], emptyBefore: boolean }> = [];
    const later: Array<[number, number[]]> = [];
    const ordinary: number[][] = [];
    let frame = 0;
    const relay = system({ pings: read(Ping), out: emit(Ping) }, ({ pings, out }) => {
      const batch = pings.read().map(ping => ping.n);
      const n = batch[batch.length - 1]!;
      if(n < 4) out.send({ n: n + 1 });
      const emptyBefore = pings.isEmpty();
      pings.clear();
      runs.push({ frame, batch, rest: pings.read().map(ping => ping.n), emptyBefore });
    }).named("Relay");
    const game = createGame({ mode: "test" })
      .addSystem(Ping, relay)
      .addSystem(Ping, system({ pings: read(Ping) }, ({ pings }) => {
        later.push([frame, pings.read().map(ping => ping.n)]);
      }).after(relay))
      // Ordinary systems see their own emissions immediately
      .addSystem(Update, system({ pings: read(Pong), out: emit(Pong) }, ({ pings, out }) => {
        if(frame !== 1) return;
        out.send({ n: 1 });
        ordinary.push(pings.read().map(ping => ping.n));
      }))
      .start();
    send(game, Ping, { n: 1 });
    for(frame = 1; frame <= 8; frame++) game.frame(0.01);

    expect(runs).toEqual([1, 2, 3, 4].map(n => ({ frame: n, batch: [n], rest: [], emptyBefore: true })));
    expect(later).toEqual([[1, [1, 2]], [2, [3]], [3, [4]]]);
    expect(ordinary).toEqual([[1]]);
  });

  it("discards nothing beyond the batch when clearing before reading", () => {
    const batches: number[][] = [];
    const game = createGame({ mode: "test" })
      .addSystem(Ping, system({ pings: read(Ping), again: read(Ping), out: emit(Ping) }, ({ pings, again, out }) => {
        if(batches.length === 0) {
          out.send({ n: 2 });
          pings.clear();
          expect(pings.isEmpty()).toBe(true);
          batches.push(again.read().map(ping => ping.n));
        } else {
          batches.push(pings.read().map(ping => ping.n));
        }
      }))
      .start();
    send(game, Ping, { n: 1 });
    for(let i = 0; i < 4; i++) game.frame(0.01);

    expect(batches).toEqual([[1], [2]]);
  });

  it("bounds mutual emission to one run of each handler per frame", () => {
    const log: string[] = [];
    let frame = 0;
    const onPing = system({ pings: read(Ping), out: emit(Pong) }, ({ pings, out }) => {
      for(const { n } of pings) {
        log.push(`${frame}:ping:${n}`);
        out.send({ n });
      }
    });
    const onPong = system({ pongs: read(Pong), out: emit(Ping) }, ({ pongs, out }) => {
      for(const { n } of pongs) {
        log.push(`${frame}:pong:${n}`);
        out.send({ n: n + 1 });
      }
    });
    const game = createGame({ mode: "test" })
      .addSystem(Ping, onPing)
      .addSystem(Pong, onPong)
      .start();
    send(game, Ping, { n: 0 });
    for(frame = 1; frame <= 3; frame++) game.frame(0.01);

    expect(log).toEqual(["1:ping:0", "1:pong:0", "2:ping:1", "2:pong:1", "3:ping:2", "3:pong:2"]);
  });

  it("keeps events pending while run conditions are false, until they expire", () => {
    const Gate = defineSystemSet("EventGate");
    let open = false;
    const direct: number[][] = [];
    const viaSet: number[][] = [];
    const game = createGame({ mode: "test" })
      .configureSet(Update, Gate, { runIf: () => open })
      .addSystem(Ping, collect(direct).runIf(() => open))
      .addSystem(Ping, collect(viaSet).inSet(Gate))
      .start();

    // Retained across one buffer swap
    send(game, Ping, { n: 1 });
    game.frame(0.01);
    expect([direct, viaSet]).toEqual([[], []]);
    open = true;
    game.frame(0.01);
    expect([direct, viaSet]).toEqual([[[1]], [[1]]]);

    open = false;
    send(game, Ping, { n: 2 });
    game.frame(0.01);
    game.frame(0.01);
    open = true;
    const tick = game.world.changeTick;
    game.frame(0.01);
    expect(game.world.changeTick).toBe(tick);
    expect([direct, viaSet]).toEqual([[[1]], [[1]]]);

    send(game, Ping, { n: 3 });
    game.frame(0.01);
    expect([direct, viaSet]).toEqual([[[1], [3]], [[1], [3]]]);
  });

  it("consumes the batch when a handler throws or does not read it", () => {
    const errors: ErrorSource[] = [];
    let throwing = 0;
    let silent = 0;
    const batches: number[][] = [];
    const game = createGame({ mode: "test", onError: (_err, source) => { errors.push(source); } })
      .addSystem(Ping, system({ pings: read(Ping) }, () => {
        throwing++;
        throw new Error("boom");
      }).named("Thrower"))
      .addSystem(Ping, system({ pings: read(Ping) }, ({ pings }) => {
        // Only the second run reads
        if(++silent === 2) batches.push(pings.read().map(ping => ping.n));
      }))
      .start();

    send(game, Ping, { n: 1 });
    for(let i = 0; i < 5; i++) game.frame(0.01);
    expect([throwing, silent]).toEqual([1, 1]);
    expect(errors).toEqual([{ kind: "system", name: "Thrower", schedule: Update }]);

    send(game, Ping, { n: 2 });
    game.frame(0.01);
    send(game, Ping, { n: 3 });
    for(let i = 0; i < 5; i++) game.frame(0.01);
    expect([throwing, silent]).toEqual([3, 3]);
    expect(batches).toEqual([[2]]);
  });

  it("orders handlers with Update systems and flushes their commands", () => {
    const Marker = Component.Tag("EventMarker");
    const Early = defineSystemSet("EventEarly");
    const Late = defineSystemSet("EventLate");
    const log: string[] = [];

    const counter = system({ q: query({ m: Marker }) }, ({ q }) => { log.push(`counter:${q.count()}`); }).inSet(Late);
    const spawner = system({ pings: read(Ping), commands: Commands }, ({ commands }) => {
      log.push("spawner");
      commands.spawn(Marker);
    });
    const before = system({ pings: read(Ping) }, () => { log.push("before"); }).before(spawner);
    const early = system({}, () => { log.push("early"); }).inSet(Early);

    const game = createGame({ mode: "test" })
      .configureSetChain(Update, Early, Late)
      .addSystem(Update, counter)
      .addSystem(Ping, spawner)
      .addSystem(Ping, before)
      .addSystem(Update, early)
      .start();
    send(game, Ping, { n: 1 });
    game.frame(0.01);
    expect(log).toEqual(["before", "early", "spawner", "counter:1"]);

    const warnings: string[] = [];
    const Value = Component.Struct("EventValue", { n: f32(0) });
    createGame({ mode: "dev", warnWriteAmbiguities: true, onWarning: msg => warnings.push(msg) })
      .addSystem(Ping, system({ pings: read(Ping), q: query({ v: mut(Value) }) }, () => {}).named("Handler"))
      .addSystem(Update, system({ q: query({ v: Value }) }, () => {}).named("Reader"))
      .start();
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("Handler");
  });

  it("requires a read() of the triggering event, in types and at runtime", () => {
    const Damage = defineEvent<{ amount: number }>("TriggerDamage");
    const Heal = defineEvent<{ amount: string }>("TriggerHeal");
    const Twin = defineEvent<{ amount: number }>("TriggerTwin");
    const missing = /"Handler" is triggered by event "TriggerDamage" but has no read\(\)/;

    const none = system({}, () => {}).named("Handler");
    const emitsOnly = system({ out: emit(Damage) }, () => {}).named("Handler");
    const otherPayload = system({ heals: read(Heal) }, () => {}).named("Handler");
    const samePayload = system({ twins: read(Twin) }, () => {}).named("Handler");
    // @ts-expect-error: no parameters
    expect(() => createGame().addSystem(Damage, none)).toThrow(missing);
    // @ts-expect-error: emit() is not a read()
    expect(() => createGame().addSystem(Damage, emitsOnly)).toThrow(missing);
    // @ts-expect-error: reads an event with another payload type
    expect(() => createGame().addSystem(Damage, otherPayload)).toThrow(missing);
    // Identical payload types can only be told apart at runtime
    expect(() => createGame().addSystem(Damage, samePayload)).toThrow(missing);
    // @ts-expect-error: inline system without a reader
    expect(() => createGame().addSystem(Damage, system({}, () => {}).named("Handler"))).toThrow(missing);

    // Inline systems keep their contextual parameter types
    const game = createGame({ mode: "test" });
    let total = 0;
    game.addSystem(Damage, system({ hits: read(Damage), heals: read(Heal), seen: local(() => [0]) }, ({ hits, heals, seen }) => {
      for(const hit of hits) total += hit.amount;
      const text: string[] = heals.read().map(heal => heal.amount);
      const first: number = seen[0]!;
      // @ts-expect-error: payloads are typed, not any
      const wrong: string[] = hits.read().map(hit => hit.amount);
      void [text, first, wrong];
    }).runIf(() => true));
    // Schedule registrations accept any system, as before
    const widened: SystemDef = none;
    game.addSystem(Update, widened).addSystem(Every.frames(1), otherPayload);
    // A widened definition cannot be checked statically
    expect(() => game.addSystem(Damage, widened)).toThrow(missing);
    game.start();
    send(game, Damage, { amount: 3 });
    game.frame(0.01);
    expect(total).toBe(3);

    const periodic = system({ pings: read(Ping), interval: Interval }, () => {}).named("Periodic");
    expect(() => createGame().addSystem(Ping, periodic)).toThrow(/"Periodic" triggered by event "TriggerPing" uses Interval.*Every/);
    const twice = collect([]);
    expect(() => createGame().addSystem(Update, twice).addSystem(Ping, twice)).toThrow(/Duplicate system/);
    expect(() => game.addSystem(Ping, twice)).toThrow(/after game.start/);
  });
});
