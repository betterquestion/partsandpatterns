import { describe, expect, it } from "bun:test";
import {
  createGame,
  defineEvent,
  defineSystemSet,
  emit,
  ErrorHandler,
  type ErrorSource,
  Events,
  EventReader,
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
  PostStartup,
  PreStartup,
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

  it("prunes settled AbortControllers and finished child FiberHandles from FiberScope", async () => {
    const game = createGame({ mode: "test", fixedDt: 0.05 }).start();
    const sharedSlot = fiberSlot({ onConflict: "ignore" });

    let scopeRef: { abortControllers: Set<AbortController>, children: Set<unknown> } | null = null;
    let awaitIterations = 0;
    let rejectedAwaits = 0;
    let forkIterations = 0;

    const loopFiber = fiber(function* (ctx) {
      scopeRef = (ctx as unknown as { scope: { abortControllers: Set<AbortController>, children: Set<unknown> } }).scope;
      for(let i = 0; i < 5; i++) {
        yield* ctx.await(_signal => Promise.resolve(i));
        awaitIterations++;
      }
      for(let i = 0; i < 3; i++) {
        try {
          yield* ctx.await(_signal => Promise.reject(new Error(`reject-${i}`)));
        } catch {
          rejectedAwaits++;
        }
      }
      for(let i = 0; i < 5; i++) {
        // oxlint-disable-next-line require-yield
        ctx.fork(fiber(function* () {
          forkIterations++;
        }, `child-${i}`));
        yield* ctx.nextFrame();
      }
      // Slot with onConflict:"ignore" returns an alias handle; both handles must be pruned on completion
      ctx.fork(fiber(function* (childCtx) {
        yield* childCtx.nextFrame();
      }, "slot-primary"), { slot: sharedSlot });
      ctx.fork(fiber(function* (childCtx) {
        yield* childCtx.nextFrame();
      }, "slot-ignored"), { slot: sharedSlot });
      yield* ctx.nextFrame();
      yield* ctx.nextFrame();
      // Keep parent alive so scope has not been closed yet
      yield* ctx.wait(10);
    }, "long-loop");

    const handle = game.fibers.spawn(loopFiber, { schedule: Update });
    for(let i = 0; i < 30; i++) {
      game.frame(0.016);
      await Promise.resolve();
    }

    expect(awaitIterations).toBe(5);
    expect(rejectedAwaits).toBe(3);
    expect(forkIterations).toBe(5);
    expect(handle.done).toBe(false);
    expect(scopeRef).not.toBeNull();
    expect(scopeRef!.abortControllers.size).toBe(0);
    expect(scopeRef!.children.size).toBe(0);

    handle.cancel();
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
