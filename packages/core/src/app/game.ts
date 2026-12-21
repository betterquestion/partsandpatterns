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
import { EventReader, Events, EventWriter, type EventToken, type ReadParam } from "./events.ts";
import { Fibers, FiberScheduler } from "./fibers.ts";
import { buildScheduleSystemKeys, serializeScheduleSetConfigs, serializeSystemSignature } from "./reload-signature.ts";
import { NextState, State, type RunCondition, type StateDef } from "./state.ts";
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
  type OrderingTarget,
  type ScheduleKey,
  type SystemAccess,
  type SystemDef,
  type SystemParamDescriptor,
  type SystemParamsSchema,
  type SystemSet
} from "./system.ts";
import {
  createEventState,
  createIntervalState,
  Interval,
  markTriggerRun,
  pollTrigger,
  type EventReadCheck,
  type IntervalTrigger,
  type SystemTrigger,
  type TriggerState
} from "./trigger.ts";

export type FeatureClass = abstract new (...args: any[]) => Feature;
export type ZeroArgFeatureClass = new () => Feature;

export abstract class Feature {
  static readonly requires?: readonly FeatureClass[];
  abstract build(game: Game): void;
}

export interface SystemSetConfig {
  readonly before?: OrderingTarget | readonly OrderingTarget[],
  readonly after?: OrderingTarget | readonly OrderingTarget[],
  readonly runIf?: RunCondition | readonly RunCondition[]
}

interface StoredSetConfig {
  readonly set: SystemSet,
  readonly beforeTargets: OrderingTarget[],
  readonly afterTargets: OrderingTarget[],
  readonly conditions: RunCondition[]
}

/** Optional instrumentation supplied by the diagnostics package. Times are milliseconds. */
export interface FrameObserver {
  beginFrame(): void,
  now(): number,
  record(kind: "schedule" | "system" | "render", name: string, start: number): void,
  endFrame(): void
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
  readonly queries: Array<Query<any>>,
  readonly conditions: readonly RunCondition[],
  readonly trigger?: TriggerState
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
          `[partsandpatterns] Write ambiguity in schedule "${schedule}" between "${a.def.name}" and "${b.def.name}" on [${conflicts.join(", ")}]. Add .before() / .after() to establish deterministic order.`
        );
      }
    }
  }
}

function topologicalSortSystems(
  schedule: ScheduleKey,
  systems: ReadonlyArray<SystemDef<any>>,
  setConfigs?: ReadonlyMap<number, StoredSetConfig>
): { sorted: Array<SystemDef<any>>, reachability: Map<number, Set<number>> } {
  const byId = new Map<number, SystemDef<any>>();
  const byAncestor = new Map<number, Array<SystemDef<any>>>();
  const bySet = new Map<number, Array<SystemDef<any>>>();
  const edges = new Map<number, Set<number>>();
  const inDegree = new Map<number, number>();

  for(const sys of systems) {
    byId.set(sys.id, sys);
    edges.set(sys.id, new Set());
    inDegree.set(sys.id, 0);
    for(const ancestorId of sys.ancestorIds) {
      let derived = byAncestor.get(ancestorId);
      if(!derived) {
        derived = [];
        byAncestor.set(ancestorId, derived);
      }
      derived.push(sys);
    }
    for(const set of sys.sets) {
      let members = bySet.get(set.id);
      if(!members) {
        members = [];
        bySet.set(set.id, members);
      }
      members.push(sys);
    }
  }

  function resolveSystemTarget(target: SystemDef<any>): ReadonlyArray<SystemDef<any>> {
    const exact = byId.get(target.id);
    if(exact) return [exact];
    return byAncestor.get(target.id) ?? [];
  }

  // Build set-to-set graph & transitive reachability so empty intermediate sets still preserve ordering
  const setForward = new Map<number, Set<number>>();
  const setNames = new Map<number, string>();
  function addSetEdge(fromSet: SystemSet, toSet: SystemSet): void {
    setNames.set(fromSet.id, fromSet.name);
    setNames.set(toSet.id, toSet.name);
    if(fromSet.id === toSet.id) {
      throw new Error(`Ordering cycle in schedule "${schedule}": system set "${fromSet.name}" depends on itself`);
    }
    let next = setForward.get(fromSet.id);
    if(!next) {
      next = new Set();
      setForward.set(fromSet.id, next);
    }
    next.add(toSet.id);
  }

  if(setConfigs) {
    for(const cfg of setConfigs.values()) {
      setNames.set(cfg.set.id, cfg.set.name);
      for(const target of cfg.beforeTargets) {
        if(target.__kind === "system-set") {
          addSetEdge(cfg.set, target);
        }
      }
      for(const target of cfg.afterTargets) {
        if(target.__kind === "system-set") {
          addSetEdge(target, cfg.set);
        }
      }
    }
  }

  // Transitive closure of set graph + cycle check
  const setReachForward = new Map<number, Set<number>>();
  const setReachBackward = new Map<number, Set<number>>();
  for(const setId of setForward.keys()) {
    const visited = new Set<number>();
    const stack = [...(setForward.get(setId) ?? [])];
    while(stack.length > 0) {
      const curr = stack.pop()!;
      if(curr === setId) {
        const name = setNames.get(setId) ?? String(setId);
        throw new Error(`Ordering cycle detected in schedule "${schedule}" involving system set "${name}"`);
      }
      if(visited.has(curr)) continue;
      visited.add(curr);
      let back = setReachBackward.get(curr);
      if(!back) {
        back = new Set();
        setReachBackward.set(curr, back);
      }
      back.add(setId);
      const next = setForward.get(curr);
      if(next) {
        for(const n of next) stack.push(n);
      }
    }
    setReachForward.set(setId, visited);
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
        for(const resolved of resolveSystemTarget(target)) addEdge(sys.id, resolved.id);
      } else {
        for(const m of bySet.get(target.id) ?? []) addEdge(sys.id, m.id);
        for(const reachSetId of setReachForward.get(target.id) ?? []) {
          for(const m of bySet.get(reachSetId) ?? []) addEdge(sys.id, m.id);
        }
      }
    }
    for(const target of sys.afterTargets) {
      if(target.__kind === "system") {
        for(const resolved of resolveSystemTarget(target)) addEdge(resolved.id, sys.id);
      } else {
        for(const m of bySet.get(target.id) ?? []) addEdge(m.id, sys.id);
        for(const backSetId of setReachBackward.get(target.id) ?? []) {
          for(const m of bySet.get(backSetId) ?? []) addEdge(m.id, sys.id);
        }
      }
    }
  }

  // Apply set-level ordering constraints
  if(setConfigs) {
    for(const cfg of setConfigs.values()) {
      const members = bySet.get(cfg.set.id) ?? [];
      if(members.length === 0) continue;
      for(const target of cfg.beforeTargets) {
        if(target.__kind === "system") {
          for(const resolved of resolveSystemTarget(target)) {
            for(const m of members) addEdge(m.id, resolved.id);
          }
        }
      }
      for(const target of cfg.afterTargets) {
        if(target.__kind === "system") {
          for(const resolved of resolveSystemTarget(target)) {
            for(const m of members) addEdge(resolved.id, m.id);
          }
        }
      }
    }
    for(const [fromSetId, reachableSets] of setReachForward) {
      const fromMembers = bySet.get(fromSetId) ?? [];
      if(fromMembers.length === 0) continue;
      for(const toSetId of reachableSets) {
        const toMembers = bySet.get(toSetId) ?? [];
        for(const fm of fromMembers) {
          for(const tm of toMembers) {
            addEdge(fm.id, tm.id);
          }
        }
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

  readonly mode: "dev" | "test" | "release";
  private readonly warnWriteAmbiguities: boolean;
  private readonly maxFrameDelta: number;
  private readonly onError: ErrorHandlerFn;
  private readonly onWarning: (message: string) => void;

  private readonly rawSchedules = new Map<ScheduleKey, Array<SystemDef<any>>>();
  private readonly scheduleSetConfigs = new Map<ScheduleKey, Map<number, StoredSetConfig>>();
  private readonly compiledSchedules = new Map<ScheduleKey, CompiledSystem[]>();
  /** Triggers of Update registrations, keyed by system id. */
  private readonly updateTriggers = new Map<number, SystemTrigger>();
  private readonly updatePasses = { elapsed: 0 };
  private readonly registeredEvents = new Set<Events<any>>();
  private readonly registeredStates: Array<StateDef<any>> = [];
  private readonly registeredStateSet = new Set<StateDef<any>>();
  private readonly registeredFeatures = new Set<FeatureClass>();
  private readonly pendingFeaturePrerequisites: Array<{ feature: FeatureClass, requires: readonly FeatureClass[] }> = [];
  private readonly featureSystemIds = new Set<number>();
  private buildingFeatureDepth = 0;
  private readonly destroyHooks: Array<() => void> = [];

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
   * Returns true when `nextGame` has structural changes (Startup system edits,
   * added/removed user systems, or changed params/conditions/ordering) that
   * require a clean World reset rather than an in-place system handler swap.
   */
  needsFullResetOnReload(nextGame: Game): boolean {
    const startupKeys = new Set<ScheduleKey>([PreStartup, Startup, PostStartup]);
    const allSchedules = new Set<ScheduleKey>([
      ...startupKeys,
      ...this.rawSchedules.keys(),
      ...nextGame.rawSchedules.keys(),
      ...this.scheduleSetConfigs.keys(),
      ...nextGame.scheduleSetConfigs.keys()
    ]);

    for(const key of allSchedules) {
      const currUser = (this.rawSchedules.get(key) ?? []).filter(s => !this.featureSystemIds.has(s.id));
      const nextUser = (nextGame.rawSchedules.get(key) ?? []).filter(s => !nextGame.featureSystemIds.has(s.id));
      if(currUser.length !== nextUser.length) return true;

      const currKeys = buildScheduleSystemKeys(currUser);
      const nextKeys = buildScheduleSystemKeys(nextUser);
      const isStartup = startupKeys.has(key);

      for(let i = 0; i < currUser.length; i++) {
        if(currKeys.orderedKeys[i] !== nextKeys.orderedKeys[i]) return true;
        const currTrigger = key === Update ? this.updateTriggers.get(currUser[i]!.id) : undefined;
        const nextTrigger = key === Update ? nextGame.updateTriggers.get(nextUser[i]!.id) : undefined;
        if(serializeSystemSignature(currUser[i]!, currKeys, currTrigger) !== serializeSystemSignature(nextUser[i]!, nextKeys, nextTrigger)) {
          return true;
        }
        if(isStartup && currUser[i]!.run.toString() !== nextUser[i]!.run.toString()) {
          return true;
        }
      }

      const currSetSig = serializeScheduleSetConfigs(this.scheduleSetConfigs.get(key), currKeys);
      const nextSetSig = serializeScheduleSetConfigs(nextGame.scheduleSetConfigs.get(key), nextKeys);
      if(currSetSig !== nextSetSig) return true;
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
      const currUser = (this.rawSchedules.get(schedule) ?? []).filter(
        s => !this.featureSystemIds.has(s.id)
      );
      const nextUser = (nextGame.rawSchedules.get(schedule) ?? []).filter(
        s => !nextGame.featureSystemIds.has(s.id)
      );
      if(currUser.length === 0 || nextUser.length === 0) continue;

      const currKeys = buildScheduleSystemKeys(currUser);
      const nextKeys = buildScheduleSystemKeys(nextUser);
      const nextByKey = new Map<string, SystemDef<any>>();
      for(let i = 0; i < nextUser.length; i++) {
        nextByKey.set(nextKeys.orderedKeys[i]!, nextUser[i]!);
      }

      for(let i = 0; i < compiledList.length; i++) {
        const compiled = compiledList[i]!;
        // Never overwrite engine plugin systems (they close over their own Game.world)
        if(this.featureSystemIds.has(compiled.def.id)) continue;

        const key = currKeys.keysById.get(compiled.def.id);
        const replacement = key !== undefined ? nextByKey.get(key) : undefined;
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

  use(item: Feature | ZeroArgFeatureClass | StateDef<any>): this {
    this.assertNotStarted("register features or states");
    if(isStateDef(item)) {
      if(this.registeredStateSet.has(item)) {
        return this;
      }
      this.registeredStateSet.add(item);
      this.registeredStates.push(item);
      this.world.insertResource(item.currentToken, new State(item.initial));
      this.world.insertResource(item.nextToken, new NextState());
      return this;
    }
    const feature: Feature = typeof item === "function" ? new item() : item;
    const ctor = feature.constructor as FeatureClass;
    if(this.registeredFeatures.has(ctor)) {
      return this;
    }
    this.registeredFeatures.add(ctor);
    const requires = (ctor as typeof Feature).requires;
    if(requires && requires.length > 0) {
      this.pendingFeaturePrerequisites.push({ feature: ctor, requires });
    }
    this.buildingFeatureDepth++;
    try {
      feature.build(this);
    } finally {
      this.buildingFeatureDepth--;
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
    const existing = this.world.getResource(token.resourceToken);
    if(existing instanceof Events) {
      this.registeredEvents.add(existing);
    } else {
      const store = new Events<T>();
      this.registeredEvents.add(store);
      this.world.insertResource(token.resourceToken, store);
    }
    return this;
  }

  /** Passing an `Every` trigger registers an `Update` system that only runs when the trigger is due. */
  addSystem(target: ScheduleKey | IntervalTrigger, sys: SystemDef<any>): this;
  // Last, so that a missing read() is the error TypeScript reports
  /** Passing an event token registers an `Update` system that only runs when events are pending. It must `read()` that token. */
  addSystem<T, P extends SystemParamsSchema>(event: EventToken<T>, sys: SystemDef<P> & EventReadCheck<P, T>): this;
  addSystem(target: ScheduleKey | SystemTrigger, sys: SystemDef<any>): this {
    this.assertNotStarted(`add system "${sys.name}"`);
    const trigger = typeof target === "string" ? undefined : target;
    const schedule = typeof target === "string" ? target : Update;
    if(trigger?.__kind !== "every" && Object.values(sys.params).includes(Interval)) {
      const where = trigger ? `triggered by event "${trigger.name}"` : `in schedule "${schedule}"`;
      throw new Error(
        `System "${sys.name}" ${where} uses Interval: register it with Every.seconds(), Every.realSeconds() or Every.frames() instead`
      );
    }
    if(trigger?.__kind === "event") {
      const reads = Object.values(sys.params as SystemParamsSchema).some(
        param => (param as ReadParam).__kind === "read" && (param as ReadParam).event === trigger
      );
      if(!reads) {
        throw new Error(`System "${sys.name}" is triggered by event "${trigger.name}" but has no read() parameter for it`);
      }
    }
    let list = this.rawSchedules.get(schedule);
    if(!list) {
      list = [];
      this.rawSchedules.set(schedule, list);
    } else if(list.some(existing => existing.id === sys.id)) {
      throw new Error(`Duplicate system "${sys.name}" registered in schedule "${schedule}"`);
    }
    if(this.buildingFeatureDepth > 0) {
      this.featureSystemIds.add(sys.id);
    }
    if(trigger) {
      this.updateTriggers.set(sys.id, trigger);
    }
    list.push(sys);
    return this;
  }

  configureSet(schedule: ScheduleKey, set: SystemSet, config: SystemSetConfig): this {
    this.assertNotStarted(`configure system set "${set.name}"`);
    let bySet = this.scheduleSetConfigs.get(schedule);
    if(!bySet) {
      bySet = new Map();
      this.scheduleSetConfigs.set(schedule, bySet);
    }
    let stored = bySet.get(set.id);
    if(!stored) {
      stored = { set, beforeTargets: [], afterTargets: [], conditions: [] };
      bySet.set(set.id, stored);
    }
    if(config.before) {
      const items = Array.isArray(config.before) ? config.before : [config.before];
      stored.beforeTargets.push(...items);
    }
    if(config.after) {
      const items = Array.isArray(config.after) ? config.after : [config.after];
      stored.afterTargets.push(...items);
    }
    if(config.runIf) {
      const items = Array.isArray(config.runIf) ? config.runIf : [config.runIf];
      stored.conditions.push(...items);
    }
    return this;
  }

  configureSetChain(schedule: ScheduleKey, ...sets: readonly SystemSet[]): this {
    for(let i = 1; i < sets.length; i++) {
      this.configureSet(schedule, sets[i]!, { after: sets[i - 1]! });
    }
    return this;
  }

  start(): this {
    if(this.started) return this;

    // 1. Validate feature prerequisites
    for(const { feature, requires } of this.pendingFeaturePrerequisites) {
      for(const req of requires) {
        if(!this.registeredFeatures.has(req)) {
          throw new Error(
            `Feature "${feature.name}" requires feature "${req.name}" to be registered before game.start()`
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
                this.registeredEvents.add(instance);
              }
            } else {
              throw new Error(
                `Startup validation failed: system "${sys.name}" in schedule "${schedule}" requires missing resource "${resToken.name}"`
              );
            }
          } else {
            const existing = this.world.getResource(resToken);
            if(existing instanceof Events) {
              this.registeredEvents.add(existing);
            }
          }
        }
      }
    }

    // 3. Topological sort & write ambiguity check per schedule
    const allSchedules = new Set<ScheduleKey>([...this.rawSchedules.keys(), ...this.scheduleSetConfigs.keys()]);
    for(const schedule of allSchedules) {
      const systems = this.rawSchedules.get(schedule) ?? [];
      const setConfigs = this.scheduleSetConfigs.get(schedule);
      const { sorted, reachability } = topologicalSortSystems(schedule, systems, setConfigs);
      if(sorted.length === 0) continue;
      const triggers = schedule === Update ? this.updateTriggers : undefined;
      const compiled = sorted.map(def => this.compileSystem(def, setConfigs, triggers?.get(def.id)));
      this.compiledSchedules.set(schedule, compiled);

      if(this.mode === "dev" && this.warnWriteAmbiguities) {
        detectWriteAmbiguities(schedule, compiled, reachability, this.onWarning);
      }
    }

    this.started = true;

    // 4. Run startup schedules
    this.runSchedule(PreStartup);
    if(this.pausedOnError) return this;
    this.runSchedule(Startup);
    if(this.pausedOnError) return this;
    this.runSchedule(PostStartup);
    if(this.pausedOnError) return this;

    // 5. Run initial OnEnter schedules for registered states
    for(let i = 0; i < this.registeredStates.length; i++) {
      const def = this.registeredStates[i]!;
      this.runSchedule(OnEnter(def, def.initial));
      if(this.pausedOnError) return this;
    }

    return this;
  }

  private observer?: FrameObserver;

  get frameObserver() {
    return this.observer;
  }

  setFrameObserver(observer?: FrameObserver) {
    this.observer = observer;
  }

  frame(elapsedSeconds: number): void {
    if(!this.started) {
      throw new Error("game.frame() called before game.start()");
    }
    if(this.pausedOnError) {
      return;
    }

    const observer = this.observer;
    if(!observer) return this.advanceFrame(elapsedSeconds);
    observer.beginFrame();
    try {
      this.advanceFrame(elapsedSeconds);
    } finally {
      observer.endFrame();
    }
  }

  private advanceFrame(elapsedSeconds: number) {
    const safeDelta = Number.isFinite(elapsedSeconds) && elapsedSeconds > 0 ? elapsedSeconds : 0;
    const clamped = Math.min(safeDelta, this.maxFrameDelta);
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

    this.updatePasses.elapsed++;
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
    for(const store of this.registeredEvents) {
      store.swapBuffers();
    }
  }

  onDestroy(fn: () => void): this {
    this.destroyHooks.push(fn);
    return this;
  }

  destroy(): void {
    this.fibers.cancelAll();
    const hooks = this.destroyHooks.splice(0, this.destroyHooks.length);
    for(let i = hooks.length - 1; i >= 0; i--) {
      hooks[i]!();
    }
  }

  private compileSystem(
    def: SystemDef<any>,
    setConfigs?: ReadonlyMap<number, StoredSetConfig>,
    trigger?: SystemTrigger
  ): CompiledSystem {
    const triggerState: TriggerState | undefined = trigger && (trigger.__kind === "event"
      ? createEventState(this.world.requireResource(trigger.resourceToken))
      : createIntervalState(trigger, this.triggerClock(trigger)));
    const access = analyzeSystemAccess(def);
    const resolvedParams: Record<string, unknown> = {};
    const queries: Array<Query<any>> = [];
    const conditions: RunCondition[] = [...def.conditions];
    if(setConfigs) {
      for(let i = 0; i < def.sets.length; i++) {
        const cfg = setConfigs.get(def.sets[i]!.id);
        if(cfg && cfg.conditions.length > 0) {
          conditions.push(...cfg.conditions);
        }
      }
    }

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
          const reader = new EventReader(store);
          if(triggerState?.kind === "event" && desc.event === trigger) triggerState.readers.push(reader);
          resolvedParams[key] = reader;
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
        case "interval":
          if(triggerState?.kind === "every") resolvedParams[key] = triggerState.interval;
          break;
      }
    }

    return { def, access, resolvedParams, queries, conditions, trigger: triggerState };
  }

  private triggerClock(trigger: IntervalTrigger): { readonly elapsed: number } {
    switch(trigger.clock) {
      case "virtual":
        return this.world.requireResource(Time);
      case "real":
        return this.world.requireResource(RealTime);
      case "frames":
        return this.updatePasses;
    }
  }

  private runSchedule(schedule: ScheduleKey): void {
    const compiled = this.compiledSchedules.get(schedule);
    if(!compiled || compiled.length === 0) return;

    const observer = this.observer;
    const scheduleStart = observer?.now();
    try {
      for(let i = 0; i < compiled.length; i++) {
        if(this.pausedOnError) return;
        const sys = compiled[i]!;
        // Polled before the conditions, so a deadline reached while they are false is consumed
        if(sys.trigger && !pollTrigger(sys.trigger)) continue;

        let shouldRun = true;
        for(let c = 0; c < sys.conditions.length; c++) {
          if(!sys.conditions[c]!(this.world)) {
            shouldRun = false;
            break;
          }
        }
        if(!shouldRun) continue;
        if(sys.trigger) markTriggerRun(sys.trigger);

        this.world.advanceTick();
        const tickAtStart = this.world.changeTick;

        const start = observer?.now();
        try {
          sys.def.run(sys.resolvedParams);
        } catch (err) {
          this.handleRuntimeError(err, { kind: "system", name: sys.def.name, schedule });
        } finally {
          if(start !== undefined) observer!.record("system", sys.def.name, start);
        }

        for(let q = 0; q < sys.queries.length; q++) {
          sys.queries[q]!._setLastRunTick(tickAtStart);
        }

        this.flushCommands(schedule);
      }
    } finally {
      if(scheduleStart !== undefined) observer!.record("schedule", schedule, scheduleStart);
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

/** Mounts a `Game` onto `globalThis.__partsAndPatternsApp` for the native SDL3 + quickjs-ng host frame loop. */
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
          const evt = events[i]!;
          if(evt.kind === "windowResized") {
            plat.windowing.width = evt.width;
            plat.windowing.height = evt.height;
            plat.presentation.logicalWidth = evt.width;
            plat.presentation.logicalHeight = evt.height;
            plat.presentation.pixelWidth = evt.pixelWidth;
            plat.presentation.pixelHeight = evt.pixelHeight;
            plat.presentation.dpiScale = evt.dpiScale;
          } else if(evt.kind === "windowFocus") {
            plat.windowing.focused = evt.focused;
          } else if(evt.kind === "lifecycle") {
            plat.application.phase = evt.phase;
          }
          plat.input.push(evt);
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
      const handler = (globalThis as { __partsAndPatternsAssetReloadHandler?: (path: string) => void }).__partsAndPatternsAssetReloadHandler;
      if(handler) handler(assetPath);
    },
    getActiveGame() {
      return activeGame;
    }
  };
  (globalThis as { __partsAndPatternsApp?: NativeAppHooks }).__partsAndPatternsApp = hooks;
  return hooks;
}
