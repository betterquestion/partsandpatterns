import {
  Commands,
  isMutMarker,
  Query,
  World,
  type DefaultResourceToken,
  type ResourceToken
} from "../ecs/index.ts";
import { PlatformResource, type PlatformInputEvent } from "../platform/index.ts";
import { FixedClock, FixedTime, RealClock, RealTime, Time, VirtualClock } from "../time/index.ts";
import { ErrorHandler, isDevOverlayHandler, type ErrorHandlerFn, type ErrorSource } from "./errors.ts";
import { EventReader, Events, EventWriter, type EventToken } from "./events.ts";
import { Fibers, FiberScheduler } from "./fibers.ts";
import { NextState, State, type StateDef } from "./state.ts";
import {
  analyzeSystemAccess,
  First,
  FixedFirst,
  FixedLast,
  FixedPostUpdate,
  FixedPreUpdate,
  FixedUpdate,
  Last,
  OnEnter,
  OnExit,
  PostStartup,
  PostUpdate,
  PreStartup,
  PreUpdate,
  Render,
  Startup,
  Update,
  type ScheduleKey,
  type SystemAccess,
  type SystemDef,
  type SystemParamDescriptor
} from "./system.ts";

export type PluginClass = abstract new (...args: any[]) => Plugin;
export type ZeroArgPluginClass = new () => Plugin;

export abstract class Plugin {
  static readonly requires?: readonly PluginClass[];
  abstract build(game: Game): void;
}

export interface GameOptions {
  readonly fixedDt?: number,
  readonly maxFrameDelta?: number,
  readonly mode?: "dev" | "test" | "release",
  readonly warnWriteAmbiguities?: boolean,
  readonly onError?: ErrorHandlerFn,
  readonly onWarning?: (message: string) => void
}

interface CompiledSystem {
  readonly def: SystemDef<any>,
  readonly access: SystemAccess,
  readonly resolvedParams: Record<string, unknown>,
  readonly queries: Array<Query<any>>
}

function isStateDef(item: unknown): item is StateDef<any> {
  return typeof item === "object" && item !== null && "__kind" in item && (item as { __kind: unknown }).__kind === "state";
}

function defaultMode(): "dev" | "test" | "release" {
  if(process.env.NODE_ENV === "test") return "test";
  if(process.env.NODE_ENV === "production") return "release";
  return "dev";
}

function detectWriteAmbiguities(
  schedule: ScheduleKey,
  systems: readonly CompiledSystem[],
  reachability: ReadonlyMap<number, ReadonlySet<number>>,
  onWarning: (msg: string) => void
): void {
  for(let i = 0; i < systems.length; i++) {
    const a = systems[i]!;
    for(let j = i + 1; j < systems.length; j++) {
      const b = systems[j]!;
      const ordered =
        Boolean(reachability.get(a.def.id)?.has(b.def.id)) ||
        Boolean(reachability.get(b.def.id)?.has(a.def.id));
      if(ordered) continue;

      const conflicts: string[] = [];
      for(const id of a.access.componentWrites) {
        if(b.access.componentWrites.has(id) || b.access.componentReads.has(id)) {
          conflicts.push(`component#${id}`);
        }
      }
      for(const id of b.access.componentWrites) {
        if(a.access.componentReads.has(id) && !a.access.componentWrites.has(id)) {
          conflicts.push(`component#${id}`);
        }
      }
      for(const id of a.access.resourceWrites) {
        if(b.access.resourceWrites.has(id) || b.access.resourceReads.has(id)) {
          conflicts.push(`resource#${id}`);
        }
      }
      for(const id of b.access.resourceWrites) {
        if(a.access.resourceReads.has(id) && !a.access.resourceWrites.has(id)) {
          conflicts.push(`resource#${id}`);
        }
      }

      if(conflicts.length > 0) {
        onWarning(
          `[sdl-ts] Write ambiguity in schedule "${schedule}" between "${a.def.name}" and "${b.def.name}" on [${conflicts.join(", ")}]. Add .before() / .after() to establish deterministic order.`
        );
      }
    }
  }
}

function topologicalSortSystems(
  schedule: ScheduleKey,
  systems: ReadonlyArray<SystemDef<any>>
): { sorted: Array<SystemDef<any>>, reachability: Map<number, Set<number>> } {
  const byId = new Map<number, SystemDef<any>>();
  const bySet = new Map<number, Array<SystemDef<any>>>();
  const edges = new Map<number, Set<number>>();
  const inDegree = new Map<number, number>();

  for(const sys of systems) {
    byId.set(sys.id, sys);
    edges.set(sys.id, new Set());
    inDegree.set(sys.id, 0);
    for(const set of sys.sets) {
      let members = bySet.get(set.id);
      if(!members) {
        members = [];
        bySet.set(set.id, members);
      }
      members.push(sys);
    }
  }

  function addEdge(fromId: number, toId: number): void {
    if(fromId === toId) {
      const name = byId.get(fromId)?.name ?? String(fromId);
      throw new Error(`Ordering cycle in schedule "${schedule}": system "${name}" depends on itself`);
    }
    const set = edges.get(fromId);
    if(!set || set.has(toId)) return;
    set.add(toId);
    inDegree.set(toId, (inDegree.get(toId) ?? 0) + 1);
  }

  for(const sys of systems) {
    for(const target of sys.beforeTargets) {
      if(target.__kind === "system") {
        if(byId.has(target.id)) addEdge(sys.id, target.id);
      } else {
        const members = bySet.get(target.id) ?? [];
        for(const m of members) addEdge(sys.id, m.id);
      }
    }
    for(const target of sys.afterTargets) {
      if(target.__kind === "system") {
        if(byId.has(target.id)) addEdge(target.id, sys.id);
      } else {
        const members = bySet.get(target.id) ?? [];
        for(const m of members) addEdge(m.id, sys.id);
      }
    }
  }

  // Kahn's algorithm preserving registration order as tie-breaker
  const queue: number[] = [];
  for(const sys of systems) {
    if(inDegree.get(sys.id) === 0) {
      queue.push(sys.id);
    }
  }

  const sorted: Array<SystemDef<any>> = [];
  let head = 0;
  while(head < queue.length) {
    const id = queue[head++]!;
    sorted.push(byId.get(id)!);
    for(const next of edges.get(id)!) {
      const deg = inDegree.get(next)! - 1;
      inDegree.set(next, deg);
      if(deg === 0) queue.push(next);
    }
  }

  if(sorted.length !== systems.length) {
    const stuck = systems.filter(s => (inDegree.get(s.id) ?? 0) > 0).map(s => s.name);
    throw new Error(`Ordering cycle detected in schedule "${schedule}" involving systems: ${stuck.join(", ")}`);
  }

  // Compute transitive reachability for write-ambiguity detection
  const reachability = new Map<number, Set<number>>();
  for(let i = sorted.length - 1; i >= 0; i--) {
    const id = sorted[i]!.id;
    const reach = new Set<number>();
    for(const next of edges.get(id)!) {
      reach.add(next);
      const nextReach = reachability.get(next);
      if(nextReach) {
        for(const r of nextReach) reach.add(r);
      }
    }
    reachability.set(id, reach);
  }

  return { sorted, reachability };
}

export class Game {
  readonly world = new World();
  readonly commands: Commands;
  readonly fibers: FiberScheduler;

  private readonly mode: "dev" | "test" | "release";
  private readonly warnWriteAmbiguities: boolean;
  private readonly maxFrameDelta: number;
  private readonly onError: ErrorHandlerFn;
  private readonly onWarning: (message: string) => void;

  private readonly rawSchedules = new Map<ScheduleKey, Array<SystemDef<any>>>();
  private readonly compiledSchedules = new Map<ScheduleKey, CompiledSystem[]>();
  private readonly registeredEvents = new Map<number, Events<any>>();
  private readonly registeredStates: Array<StateDef<any>> = [];
  private readonly registeredPlugins = new Set<PluginClass>();
  private readonly pendingPluginPrerequisites: Array<{ plugin: PluginClass, requires: readonly PluginClass[] }> = [];
  private readonly pluginSystemIds = new Set<number>();
  private buildingPluginDepth = 0;

  private started = false;
  private pausedOnError = false;
  private _lastError: { err: unknown, source: ErrorSource } | null = null;

  constructor(options: GameOptions = {}) {
    this.mode = options.mode ?? defaultMode();
    this.warnWriteAmbiguities = options.warnWriteAmbiguities ?? false;
    this.maxFrameDelta = options.maxFrameDelta ?? 0.25;
    this.onError =
      options.onError ??
      (this.mode === "test" ? ErrorHandler.rethrow : ErrorHandler.devOverlay);
    this.onWarning = options.onWarning ?? (msg => console.warn(msg));

    this.commands = new Commands(this.world);
    this.fibers = new FiberScheduler(this.world, this.commands, (err, source) => {
      this.handleRuntimeError(err, source);
    });

    this.world.insertResource(RealTime, new RealClock());
    this.world.insertResource(Time, new VirtualClock());
    this.world.insertResource(FixedTime, new FixedClock(options.fixedDt ?? 1 / 60));
    this.world.insertResource(Fibers, this.fibers);
  }

  get isStarted(): boolean {
    return this.started;
  }

  get isPausedOnError(): boolean {
    return this.pausedOnError;
  }

  get lastError(): { err: unknown, source: ErrorSource } | null {
    return this._lastError;
  }

  clearError(): void {
    this.pausedOnError = false;
    this._lastError = null;
  }

  /**
   * Returns true when `nextGame` has structural changes (Startup system edits or
   * added/removed user systems) that require a clean World reset rather than an
   * in-place system handler swap.
   */
  needsFullResetOnReload(nextGame: Game): boolean {
    const startupKeys: ScheduleKey[] = [PreStartup, Startup, PostStartup];
    for(let k = 0; k < startupKeys.length; k++) {
      const key = startupKeys[k]!;
      const currUser = (this.rawSchedules.get(key) ?? []).filter(s => !this.pluginSystemIds.has(s.id));
      const nextUser = (nextGame.rawSchedules.get(key) ?? []).filter(s => !nextGame.pluginSystemIds.has(s.id));
      if(currUser.length !== nextUser.length) return true;
      for(let i = 0; i < currUser.length; i++) {
        if(currUser[i]!.name !== nextUser[i]!.name || currUser[i]!.run.toString() !== nextUser[i]!.run.toString()) {
          return true;
        }
      }
    }

    // Check if any non-startup schedule added/removed user systems
    const allSchedules = new Set<ScheduleKey>([...this.rawSchedules.keys(), ...nextGame.rawSchedules.keys()]);
    for(const key of allSchedules) {
      if(key === PreStartup || key === Startup || key === PostStartup) continue;
      const currUser = (this.rawSchedules.get(key) ?? []).filter(s => !this.pluginSystemIds.has(s.id));
      const nextUser = (nextGame.rawSchedules.get(key) ?? []).filter(s => !nextGame.pluginSystemIds.has(s.id));
      if(currUser.length !== nextUser.length) return true;
      for(let i = 0; i < currUser.length; i++) {
        if(currUser[i]!.name !== nextUser[i]!.name) return true;
      }
    }
    return false;
  }

  /**
   * Dev-mode hot-reload: swaps user system handler functions from `nextGame` into
   * this running Game's compiled schedules while preserving World, Resources,
   * Assets, States, and engine plugin closures. Active Fibers are cleanly cancelled
   * (running Scope/onExit cleanup), and any devOverlay error pause is cleared.
   */
  hotReloadSystems(nextGame: Game): HotReloadResult {
    const cancelledFibers = this.fibers.cancelAll();
    this.clearError();

    let swappedSystems = 0;
    for(const [schedule, compiledList] of this.compiledSchedules) {
      const nextList = (nextGame.rawSchedules.get(schedule) ?? []).filter(
        s => !nextGame.pluginSystemIds.has(s.id)
      );
      if(nextList.length === 0) continue;

      const nextByName = new Map<string, SystemDef<any>>();
      for(let i = 0; i < nextList.length; i++) {
        const s = nextList[i]!;
        nextByName.set(s.name, s);
      }

      for(let i = 0; i < compiledList.length; i++) {
        const compiled = compiledList[i]!;
        // Never overwrite engine plugin systems (they close over their own Game.world)
        if(this.pluginSystemIds.has(compiled.def.id)) continue;

        const replacement = nextByName.get(compiled.def.name);
        if(replacement) {
          (compiled.def as { run: (resolved: any) => void }).run = replacement.run;
          swappedSystems++;
        }
      }
    }

    return { mode: "hot-swap", swappedSystems, cancelledFibers };
  }

  private assertNotStarted(action: string): void {
    if(this.started) {
      throw new Error(`Cannot ${action} after game.start() has been called`);
    }
  }

  use(item: Plugin | ZeroArgPluginClass | StateDef<any>): this {
    this.assertNotStarted("register plugins or states");
    if(isStateDef(item)) {
      this.registeredStates.push(item);
      this.world.insertResource(item.currentToken, new State(item.initial));
      this.world.insertResource(item.nextToken, new NextState());
      return this;
    }
    const plugin: Plugin = typeof item === "function" ? new item() : item;
    const ctor = plugin.constructor as PluginClass;
    if(this.registeredPlugins.has(ctor)) {
      return this;
    }
    this.registeredPlugins.add(ctor);
    const requires = (ctor as typeof Plugin).requires;
    if(requires && requires.length > 0) {
      this.pendingPluginPrerequisites.push({ plugin: ctor, requires });
    }
    this.buildingPluginDepth++;
    try {
      plugin.build(this);
    } finally {
      this.buildingPluginDepth--;
    }
    return this;
  }

  insertResource<T>(token: DefaultResourceToken<T, any>): this;
  insertResource<T>(token: ResourceToken<T, any>, value: T): this;
  insertResource<T>(token: ResourceToken<T, any>, value?: T): this {
    if(arguments.length < 2) {
      if(!token.defaultFactory) {
        throw new Error(`Cannot initialize resource "${token.name}" without a value: no defaultFactory defined`);
      }
      this.world.insertResource(token, token.defaultFactory());
      return this;
    }
    this.world.insertResource(token, value as T);
    return this;
  }

  addEvent<T>(token: EventToken<T>): this {
    if(!this.registeredEvents.has(token.id)) {
      const store = new Events<T>();
      this.registeredEvents.set(token.id, store);
      this.world.insertResource(token.resourceToken, store);
    }
    return this;
  }

  addSystem(schedule: ScheduleKey, sys: SystemDef<any>): this {
    this.assertNotStarted(`add system "${sys.name}"`);
    if(this.buildingPluginDepth > 0) {
      this.pluginSystemIds.add(sys.id);
    }
    let list = this.rawSchedules.get(schedule);
    if(!list) {
      list = [];
      this.rawSchedules.set(schedule, list);
    }
    list.push(sys);
    return this;
  }

  start(): this {
    if(this.started) return this;

    // 1. Validate plugin prerequisites
    for(const { plugin, requires } of this.pendingPluginPrerequisites) {
      for(const req of requires) {
        if(!this.registeredPlugins.has(req)) {
          throw new Error(
            `Plugin "${plugin.name}" requires plugin "${req.name}" to be registered before game.start()`
          );
        }
      }
    }

    // 2. Validate missing resources across ALL registered systems (even in inactive states)
    for(const [schedule, systems] of this.rawSchedules) {
      for(const sys of systems) {
        const access = analyzeSystemAccess(sys);
        for(const resToken of access.requiredResources) {
          if(!this.world.hasResource(resToken)) {
            if(resToken.defaultFactory) {
              const instance = resToken.defaultFactory();
              this.world.insertResource(resToken, instance);
              if(instance instanceof Events) {
                this.registeredEvents.set(resToken.id, instance);
              }
            } else {
              throw new Error(
                `Startup validation failed: system "${sys.name}" in schedule "${schedule}" requires missing resource "${resToken.name}"`
              );
            }
          }
        }
      }
    }

    // 3. Topological sort & write ambiguity check per schedule
    for(const [schedule, systems] of this.rawSchedules) {
      const { sorted, reachability } = topologicalSortSystems(schedule, systems);
      const compiled = sorted.map(def => this.compileSystem(def));
      this.compiledSchedules.set(schedule, compiled);

      if(this.mode === "dev" && this.warnWriteAmbiguities) {
        detectWriteAmbiguities(schedule, compiled, reachability, this.onWarning);
      }
    }

    this.started = true;

    // 4. Run startup schedules
    this.runSchedule(PreStartup);
    this.runSchedule(Startup);
    this.runSchedule(PostStartup);

    return this;
  }

  frame(elapsedSeconds: number): void {
    if(!this.started) {
      throw new Error("game.frame() called before game.start()");
    }
    if(this.pausedOnError) {
      return;
    }

    const clamped = Math.min(Math.max(0, elapsedSeconds), this.maxFrameDelta);
    const real = this.world.requireResource(RealTime);
    const virtual = this.world.requireResource(Time);
    const fixed = this.world.requireResource(FixedTime);

    real._advance(clamped);
    virtual._advance(clamped);

    this.runSchedule(First);
    if(this.pausedOnError) return;

    this.runSchedule(PreUpdate);
    if(this.pausedOnError) return;

    // Deterministic state transitions between PreUpdate and Update
    this.applyStateTransitions();
    if(this.pausedOnError) return;

    // FixedUpdate accumulator loop (0..N ticks)
    fixed._accumulate(virtual.delta);
    while(fixed._consumeStep()) {
      this.runSchedule(FixedFirst);
      if(this.pausedOnError) return;
      this.runSchedule(FixedPreUpdate);
      if(this.pausedOnError) return;
      this.runSchedule(FixedUpdate);
      if(this.pausedOnError) return;
      this.fibers.step(FixedUpdate, fixed.dt, fixed.dt);
      this.flushCommands(FixedUpdate);
      if(this.pausedOnError) return;
      this.runSchedule(FixedPostUpdate);
      if(this.pausedOnError) return;
      this.runSchedule(FixedLast);
      if(this.pausedOnError) return;
    }
    fixed._finalizeAlpha();

    this.runSchedule(Update);
    if(this.pausedOnError) return;
    this.fibers.step(Update, virtual.delta, real.delta);
    this.flushCommands(Update);
    if(this.pausedOnError) return;

    this.runSchedule(PostUpdate);
    if(this.pausedOnError) return;

    this.runSchedule(Render);
    if(this.pausedOnError) return;

    this.runSchedule(Last);
    if(this.pausedOnError) return;

    // Swap double-buffered event queues at the end of Last
    for(const store of this.registeredEvents.values()) {
      store.swapBuffers();
    }
  }

  destroy(): void {
    this.fibers.cancelAll();
  }

  private compileSystem(def: SystemDef<any>): CompiledSystem {
    const access = analyzeSystemAccess(def);
    const resolvedParams: Record<string, unknown> = {};
    const queries: Array<Query<any>> = [];

    for(const [key, rawDesc] of Object.entries(def.params)) {
      const desc = rawDesc as SystemParamDescriptor;
      if(typeof desc === "function") {
        resolvedParams[key] = this.commands;
        continue;
      }
      if(isMutMarker(desc)) {
        const target = desc.target as ResourceToken<any>;
        resolvedParams[key] = this.world.requireResource(target);
        continue;
      }
      switch(desc.__kind) {
        case "resource":
          resolvedParams[key] = this.world.requireResource(desc);
          break;
        case "query": {
          const q = this.world.query(desc);
          queries.push(q);
          resolvedParams[key] = q;
          break;
        }
        case "emit": {
          const store = this.world.requireResource(desc.event.resourceToken);
          resolvedParams[key] = new EventWriter(store);
          break;
        }
        case "read": {
          const store = this.world.requireResource(desc.event.resourceToken);
          resolvedParams[key] = new EventReader(store);
          break;
        }
        case "commands":
          resolvedParams[key] = this.commands;
          break;
        case "local":
          resolvedParams[key] = desc.init();
          break;
        case "state":
          resolvedParams[key] = this.world.requireResource(desc.currentToken);
          break;
      }
    }

    return { def, access, resolvedParams, queries };
  }

  private runSchedule(schedule: ScheduleKey): void {
    const compiled = this.compiledSchedules.get(schedule);
    if(!compiled || compiled.length === 0) return;

    for(let i = 0; i < compiled.length; i++) {
      if(this.pausedOnError) return;
      const sys = compiled[i]!;

      let shouldRun = true;
      for(let c = 0; c < sys.def.conditions.length; c++) {
        if(!sys.def.conditions[c]!(this.world)) {
          shouldRun = false;
          break;
        }
      }
      if(!shouldRun) continue;

      this.world.advanceTick();
      const tickAtStart = this.world.changeTick;

      try {
        sys.def.run(sys.resolvedParams);
      } catch (err) {
        this.handleRuntimeError(err, { kind: "system", name: sys.def.name, schedule });
      }

      for(let q = 0; q < sys.queries.length; q++) {
        sys.queries[q]!._setLastRunTick(tickAtStart);
      }

      this.flushCommands(schedule);
    }
  }

  private flushCommands(schedule: ScheduleKey): void {
    if(this.commands.pendingCount === 0) return;
    try {
      this.commands.flush();
    } catch (err) {
      this.handleRuntimeError(err, { kind: "commands", schedule });
    }
  }

  private applyStateTransitions(): void {
    for(let i = 0; i < this.registeredStates.length; i++) {
      const def = this.registeredStates[i]!;
      const nextRes = this.world.requireResource(def.nextToken);
      const pending = nextRes._take();
      if(pending === undefined) continue;

      const currRes = this.world.requireResource(def.currentToken);
      const prev = currRes.current;
      if(prev === pending) continue;

      this.runSchedule(OnExit(def, prev));
      if(this.pausedOnError) return;
      currRes._setCurrent(pending);
      this.runSchedule(OnEnter(def, pending));
      if(this.pausedOnError) return;
    }
  }

  private handleRuntimeError(err: unknown, source: ErrorSource): void {
    this._lastError = { err, source };
    if(isDevOverlayHandler(this.onError)) {
      this.pausedOnError = true;
    }
    this.onError(err, source);
  }
}

export function createGame(options?: GameOptions): Game {
  return new Game(options);
}

export interface HotReloadOptions {
  readonly forceReset?: boolean
}

export interface HotReloadResult {
  readonly mode: "hot-swap" | "full-reset",
  readonly swappedSystems: number,
  readonly cancelledFibers: number
}

export interface NativeAppHooks {
  onFrame(dt: number, events: readonly PlatformInputEvent[]): void,
  onShutdown(): void,
  onHotReload(nextGame: Game, options?: HotReloadOptions): HotReloadResult,
  onAssetChanged(assetPath: string): void,
  getActiveGame(): Game
}

/** Mounts a `Game` onto `globalThis.__sdlTsApp` for the native SDL3 + quickjs-ng host frame loop. */
export function mountNativeApp(game: Game): NativeAppHooks {
  let activeGame = game;
  if(!activeGame.isStarted) {
    activeGame.start();
  }
  const hooks: NativeAppHooks = {
    onFrame(dt: number, events: readonly PlatformInputEvent[]) {
      const plat = activeGame.world.getResource(PlatformResource);
      if(plat) {
        for(let i = 0; i < events.length; i++) {
          plat.input.push(events[i]!);
        }
        plat.httpBridge.pump();
      }
      activeGame.frame(dt);
    },
    onShutdown() {
      activeGame.destroy();
    },
    onHotReload(nextGame: Game, options?: HotReloadOptions) {
      if(options?.forceReset || activeGame.needsFullResetOnReload(nextGame)) {
        const cancelledFibers = activeGame.fibers.cancelAll();
        activeGame.destroy();
        if(!nextGame.isStarted) {
          nextGame.start();
        }
        activeGame = nextGame;
        return { mode: "full-reset", swappedSystems: 0, cancelledFibers };
      }
      return activeGame.hotReloadSystems(nextGame);
    },
    onAssetChanged(assetPath: string) {
      const handler = (globalThis as { __sdlTsAssetReloadHandler?: (path: string) => void }).__sdlTsAssetReloadHandler;
      if(handler) handler(assetPath);
    },
    getActiveGame() {
      return activeGame;
    }
  };
  (globalThis as { __sdlTsApp?: NativeAppHooks }).__sdlTsApp = hooks;
  return hooks;
}
