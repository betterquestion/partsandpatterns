import {
  Commands,
  defineResource,
  type Entity,
  type ResourceToken,
  type StructComponentDef,
  type TagComponentDef,
  type ViewOf,
  type World
} from "../ecs/index.ts";
import type { ErrorHandlerFn } from "./errors.ts";
import type { EventToken } from "./events.ts";
import { FixedUpdate, Update } from "./schedule.ts";

export type FiberSchedule = typeof FixedUpdate | typeof Update;

export interface FiberSlot {
  readonly __kind: "fiber-slot",
  readonly id: number,
  readonly onConflict: "ignore" | "replace"
}

let nextSlotId = 1;

export function fiberSlot(options: { readonly onConflict: "ignore" | "replace" }): FiberSlot {
  return {
    __kind: "fiber-slot",
    id: nextSlotId++,
    onConflict: options.onConflict
  };
}

export type FiberYield =
  | { readonly kind: "nextFrame" }
  | { readonly kind: "wait", readonly seconds: number }
  | { readonly kind: "waitRealtime", readonly seconds: number }
  | { readonly kind: "until", readonly predicate: () => boolean }
  | { readonly kind: "await", readonly promise: Promise<unknown>, readonly controller?: AbortController }
  | { readonly kind: "race", readonly branches: readonly FiberOp[] }
  | { readonly kind: "all", readonly branches: readonly FiberOp[] };

export type FiberOp<T = unknown> = Generator<FiberYield, T, any>;

export interface FiberDef<T = void> {
  readonly __kind: "fiber",
  readonly name: string,
  readonly run: (ctx: FiberContext) => Generator<FiberYield, T, any>
}

export function fiber<T = void>(
  run: (ctx: FiberContext) => Generator<FiberYield, T, any>,
  name?: string
): FiberDef<T> {
  return {
    __kind: "fiber",
    name: name ?? (run.name || "anonymous-fiber"),
    run
  };
}

export interface FiberHandle {
  readonly id: number,
  readonly done: boolean,
  readonly cancelled: boolean,
  cancel(): void
}

export interface FiberSpawnOptions {
  readonly entity?: Entity,
  readonly slot?: FiberSlot,
  readonly schedule?: FiberSchedule
}

export class FiberContext {
  readonly entity: Entity | undefined;
  readonly commands: Commands;
  readonly schedule: FiberSchedule;
  private readonly world: World;
  private readonly scheduler: FiberScheduler;
  private readonly scope: FiberScope;

  constructor(
    world: World,
    scheduler: FiberScheduler,
    scope: FiberScope,
    commands: Commands,
    entity: Entity | undefined,
    schedule: FiberSchedule
  ) {
    this.world = world;
    this.scheduler = scheduler;
    this.scope = scope;
    this.commands = commands;
    this.entity = entity;
    this.schedule = schedule;
  }

  require<C extends StructComponentDef<any>>(component: C): ViewOf<C> {
    if(this.entity === undefined) {
      throw new Error(`Fiber ctx.require(${component.name}) requires an entity-bound fiber`);
    }
    const view = this.world.get(this.entity, component);
    if(view === undefined) {
      throw new Error(`Entity ${this.entity} is missing required component "${component.name}"`);
    }
    return view;
  }

  get<C extends StructComponentDef<any>>(component: C): ViewOf<C> | undefined {
    if(this.entity === undefined) return undefined;
    return this.world.get(this.entity, component);
  }

  has(component: StructComponentDef<any> | TagComponentDef): boolean {
    if(this.entity === undefined) return false;
    return this.world.has(this.entity, component);
  }

  resource<T>(token: ResourceToken<T, any>): T {
    return this.world.requireResource(token);
  }

  optionalResource<T>(token: ResourceToken<T, any>): T | undefined {
    return this.world.getResource(token);
  }

  emit<T>(event: EventToken<T>, data: T): void {
    const store = this.world.requireResource(event.resourceToken);
    store.send(data);
  }

  hold(tag: TagComponentDef): void {
    if(this.entity === undefined) {
      throw new Error(`Fiber ctx.hold(${tag.name}) requires an entity-bound fiber`);
    }
    if(this.world.alive(this.entity)) {
      this.world.add(this.entity, tag);
      this.scope.heldTags.push({ entity: this.entity, tag });
    }
  }

  onExit(fn: () => void): void {
    this.scope.exitCallbacks.push(fn);
  }

  fork<T = void>(child: FiberDef<T>, options?: Omit<FiberSpawnOptions, "schedule">): FiberHandle {
    let handle!: FiberHandle;
    handle = this.scheduler._spawnWithSettled(
      child,
      {
        entity: options?.entity ?? this.entity,
        slot: options?.slot,
        schedule: this.schedule
      },
      () => {
        this.scope.removeChild(handle);
      }
    );
    if(!handle.done && !handle.cancelled) {
      this.scope.addChild(handle);
    }
    return handle;
  }

  * nextFrame(): FiberOp<void> {
    yield { kind: "nextFrame" };
  }

  * wait(seconds: number): FiberOp<void> {
    const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    yield { kind: "wait", seconds: safeSeconds };
  }

  * waitRealtime(seconds: number): FiberOp<void> {
    const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    yield { kind: "waitRealtime", seconds: safeSeconds };
  }

  * until(predicate: () => boolean): FiberOp<void> {
    yield { kind: "until", predicate };
  }

  * waitUntil(predicate: () => boolean): FiberOp<void> {
    yield { kind: "until", predicate };
  }

  * await<T>(promiseOrFactory: Promise<T> | ((signal: AbortSignal) => Promise<T>)): FiberOp<T> {
    let controller: AbortController | undefined;
    let promise: Promise<T>;
    let settled = false;
    if(typeof promiseOrFactory === "function") {
      const ctrl = new AbortController();
      controller = ctrl;
      this.scope.addAbortController(ctrl);
      try {
        promise = promiseOrFactory(ctrl.signal);
      } catch (err) {
        this.scope.removeAbortController(ctrl);
        throw err;
      }
      promise.then(
        () => {
          settled = true;
          this.scope.removeAbortController(ctrl);
        },
        () => {
          settled = true;
          this.scope.removeAbortController(ctrl);
        }
      );
    } else {
      promise = promiseOrFactory;
    }
    try {
      return (yield { kind: "await", promise, controller }) as T;
    } finally {
      if(controller) {
        this.scope.removeAbortController(controller);
        if(!settled) {
          controller.abort();
        }
      }
    }
  }

  * race<T extends readonly FiberOp[]>(...branches: T): FiberOp<unknown> {
    return yield { kind: "race", branches };
  }

  * all<T extends readonly FiberOp[]>(...branches: T): FiberOp<unknown[]> {
    return (yield { kind: "all", branches }) as unknown[];
  }
}

class FiberScope {
  readonly heldTags: Array<{ entity: Entity, tag: TagComponentDef }> = [];
  readonly exitCallbacks: Array<() => void> = [];
  readonly children = new Set<FiberHandle>();
  readonly abortControllers = new Set<AbortController>();
  private closed = false;

  addChild(handle: FiberHandle): void {
    if(this.closed) {
      handle.cancel();
      return;
    }
    this.children.add(handle);
  }

  removeChild(handle: FiberHandle): void {
    this.children.delete(handle);
  }

  addAbortController(controller: AbortController): void {
    if(this.closed) {
      controller.abort();
      return;
    }
    this.abortControllers.add(controller);
  }

  removeAbortController(controller: AbortController): void {
    this.abortControllers.delete(controller);
  }

  close(world: World, onError?: (err: unknown) => void): void {
    if(this.closed) return;
    this.closed = true;

    const controllers = [...this.abortControllers];
    this.abortControllers.clear();
    for(let i = controllers.length - 1; i >= 0; i--) {
      try {
        controllers[i]!.abort();
      } catch (err) {
        onError?.(err);
      }
    }

    const children = [...this.children];
    this.children.clear();
    for(let i = children.length - 1; i >= 0; i--) {
      try {
        children[i]!.cancel();
      } catch (err) {
        onError?.(err);
      }
    }

    for(let i = this.heldTags.length - 1; i >= 0; i--) {
      const { entity, tag } = this.heldTags[i]!;
      if(world.alive(entity)) {
        world.remove(entity, tag);
      }
    }
    this.heldTags.length = 0;

    const callbacks = this.exitCallbacks.slice();
    this.exitCallbacks.length = 0;
    for(let i = callbacks.length - 1; i >= 0; i--) {
      try {
        callbacks[i]!();
      } catch (err) {
        onError?.(err);
      }
    }
  }
}

const MAX_SYNC_STEPS = 1024;

interface WaitBranch {
  gen: FiberOp,
  wait: WaitState | null,
  done: boolean,
  value: unknown
}

interface WaitState {
  readonly kind: FiberYield["kind"],
  remaining: number,
  predicate?: () => boolean,
  settled: boolean,
  resolvedValue?: unknown,
  rejected?: boolean,
  rejectedError?: unknown,
  branches?: WaitBranch[]
}

function cancelWaitState(wait: WaitState | null, onError?: (err: unknown) => void): void {
  if(!wait || !wait.branches) return;
  const branches = wait.branches;
  for(let i = 0; i < branches.length; i++) {
    const b = branches[i]!;
    if(b.done) continue;
    b.done = true;
    const childWait = b.wait;
    b.wait = null;
    cancelWaitState(childWait, onError);
    try {
      b.gen.return(undefined);
    } catch (err) {
      onError?.(err);
    }
  }
}

function cancelOtherBranches(
  branches: readonly WaitBranch[],
  excludeIndex: number,
  onError?: (err: unknown) => void
): void {
  for(let i = 0; i < branches.length; i++) {
    if(i === excludeIndex) continue;
    const b = branches[i]!;
    if(b.done) continue;
    b.done = true;
    const childWait = b.wait;
    b.wait = null;
    cancelWaitState(childWait, onError);
    try {
      b.gen.return(undefined);
    } catch (err) {
      onError?.(err);
    }
  }
}

function driveBranchSettled(branch: WaitBranch, onError?: (err: unknown) => void): void {
  let steps = 0;
  while(!branch.done && branch.wait && branch.wait.settled) {
    if(++steps > MAX_SYNC_STEPS) {
      throw new Error(`Fiber branch exceeded ${MAX_SYNC_STEPS} synchronous steps in a single tick`);
    }
    const wait = branch.wait;
    branch.wait = null;
    const res = wait.rejected ? branch.gen.throw(wait.rejectedError) : branch.gen.next(wait.resolvedValue);
    if(res.done) {
      branch.done = true;
      branch.value = res.value;
      return;
    }
    branch.wait = createWaitState(res.value, onError);
  }
}

function createWaitState(y: FiberYield, onError?: (err: unknown) => void): WaitState {
  switch(y.kind) {
    case "nextFrame":
      return { kind: "nextFrame", remaining: 0, settled: false };
    case "wait":
    case "waitRealtime":
      return { kind: y.kind, remaining: y.seconds, settled: y.seconds <= 0 };
    case "until":
      return { kind: "until", remaining: 0, predicate: y.predicate, settled: y.predicate() };
    case "await": {
      const state: WaitState = { kind: "await", remaining: 0, settled: false };
      y.promise.then(
        val => {
          state.settled = true;
          state.resolvedValue = val;
        },
        err => {
          state.settled = true;
          state.rejected = true;
          state.rejectedError = err;
        }
      );
      return state;
    }
    case "race": {
      if(y.branches.length === 0) {
        return { kind: "race", remaining: 0, settled: true, resolvedValue: undefined, branches: [] };
      }
      const branches: WaitBranch[] = [];
      for(let i = 0; i < y.branches.length; i++) {
        const gen = y.branches[i]!;
        try {
          const res = gen.next();
          if(res.done) {
            cancelOtherBranches(branches, -1, onError);
            return { kind: "race", remaining: 0, settled: true, resolvedValue: res.value, branches: [] };
          }
          const branch: WaitBranch = {
            gen,
            wait: createWaitState(res.value, onError),
            done: false,
            value: undefined
          };
          branches.push(branch);
          driveBranchSettled(branch, onError);
          if(branch.done) {
            cancelOtherBranches(branches, branches.length - 1, onError);
            return { kind: "race", remaining: 0, settled: true, resolvedValue: branch.value, branches: [] };
          }
        } catch (err) {
          cancelOtherBranches(branches, -1, onError);
          throw err;
        }
      }
      return { kind: "race", remaining: 0, settled: false, branches };
    }
    case "all": {
      if(y.branches.length === 0) {
        return { kind: "all", remaining: 0, settled: true, resolvedValue: [], branches: [] };
      }
      const branches: WaitBranch[] = [];
      let allDone = true;
      for(let i = 0; i < y.branches.length; i++) {
        const gen = y.branches[i]!;
        try {
          const res = gen.next();
          if(res.done) {
            branches.push({ gen, wait: null, done: true, value: res.value });
          } else {
            const branch: WaitBranch = {
              gen,
              wait: createWaitState(res.value, onError),
              done: false,
              value: undefined
            };
            branches.push(branch);
            driveBranchSettled(branch, onError);
            if(!branch.done) {
              allDone = false;
            }
          }
        } catch (err) {
          cancelOtherBranches(branches, -1, onError);
          throw err;
        }
      }
      if(allDone) {
        return {
          kind: "all",
          remaining: 0,
          settled: true,
          resolvedValue: branches.map(b => b.value),
          branches: []
        };
      }
      return { kind: "all", remaining: 0, settled: false, branches };
    }
  }
}

function advanceWaitState(
  state: WaitState,
  dt: number,
  realDt: number,
  onError?: (err: unknown) => void
): boolean {
  if(state.settled) return true;
  switch(state.kind) {
    case "nextFrame":
      state.settled = true;
      return true;
    case "wait":
      state.remaining -= dt;
      if(state.remaining <= 1e-12) {
        state.settled = true;
        return true;
      }
      return false;
    case "waitRealtime":
      state.remaining -= realDt;
      if(state.remaining <= 1e-12) {
        state.settled = true;
        return true;
      }
      return false;
    case "until":
      if(state.predicate?.()) {
        state.settled = true;
        return true;
      }
      return false;
    case "await":
      return state.settled;
    case "race": {
      const branches = state.branches!;
      if(branches.length === 0) {
        state.settled = true;
        state.resolvedValue = undefined;
        return true;
      }
      for(let i = 0; i < branches.length; i++) {
        const b = branches[i]!;
        if(b.done) {
          cancelOtherBranches(branches, i, onError);
          state.settled = true;
          state.resolvedValue = b.value;
          return true;
        }
        if(b.wait && advanceWaitState(b.wait, dt, realDt, onError)) {
          try {
            driveBranchSettled(b, onError);
          } catch (err) {
            b.done = true;
            b.wait = null;
            cancelOtherBranches(branches, i, onError);
            throw err;
          }
          if(b.done) {
            cancelOtherBranches(branches, i, onError);
            state.settled = true;
            state.resolvedValue = b.value;
            return true;
          }
        }
      }
      return false;
    }
    case "all": {
      const branches = state.branches!;
      if(branches.length === 0) {
        state.settled = true;
        state.resolvedValue = [];
        return true;
      }
      let allDone = true;
      for(let i = 0; i < branches.length; i++) {
        const b = branches[i]!;
        if(b.done) continue;
        if(b.wait && advanceWaitState(b.wait, dt, realDt, onError)) {
          try {
            driveBranchSettled(b, onError);
          } catch (err) {
            b.done = true;
            b.wait = null;
            cancelOtherBranches(branches, i, onError);
            throw err;
          }
          if(!b.done) {
            allDone = false;
          }
        } else {
          allDone = false;
        }
      }
      if(allDone) {
        state.settled = true;
        state.resolvedValue = branches.map(b => b.value);
        return true;
      }
      return false;
    }
  }
}

interface ActiveTask {
  readonly id: number,
  readonly name: string,
  readonly entity: Entity | undefined,
  readonly slotKey: string | undefined,
  readonly schedule: FiberSchedule,
  readonly scope: FiberScope,
  readonly gen: Generator<FiberYield, unknown, any>,
  readonly settledListeners: Array<() => void>,
  wait: WaitState | null,
  started: boolean,
  done: boolean,
  cancelled: boolean
}

export class FiberScheduler {
  private readonly world: World;
  private readonly commands: Commands;
  private onError: ErrorHandlerFn;
  private nextTaskId = 1;
  private readonly tasks: ActiveTask[] = [];
  private readonly scratch: ActiveTask[] = [];
  private readonly slots = new Map<string, ActiveTask>();

  constructor(world: World, commands: Commands, onError: ErrorHandlerFn) {
    this.world = world;
    this.commands = commands;
    this.onError = onError;
  }

  get activeCount(): number {
    return this.tasks.length;
  }

  _setErrorHandler(fn: ErrorHandlerFn): void {
    this.onError = fn;
  }

  spawn<T = void>(def: FiberDef<T>, options?: FiberSpawnOptions): FiberHandle {
    return this._spawnWithSettled(def, options);
  }

  _spawnWithSettled<T = void>(
    def: FiberDef<T>,
    options?: FiberSpawnOptions,
    onSettled?: () => void
  ): FiberHandle {
    const schedule: FiberSchedule = options?.schedule ?? FixedUpdate;
    const entity = options?.entity;
    const slot = options?.slot;
    const slotKey = slot !== undefined ? `${slot.id}:${entity ?? "global"}` : undefined;

    if(slot && slotKey) {
      const existing = this.slots.get(slotKey);
      if(existing && !existing.done && !existing.cancelled) {
        if(slot.onConflict === "ignore") {
          if(onSettled) {
            existing.settledListeners.push(onSettled);
          }
          return {
            id: existing.id,
            get done() { return existing.done; },
            get cancelled() { return existing.cancelled; },
            cancel: () => this.cancelTask(existing)
          };
        }
        this.cancelTask(existing);
      }
    }

    const scope = new FiberScope();
    const ctx = new FiberContext(this.world, this, scope, this.commands, entity, schedule);
    const gen = def.run(ctx);
    const task: ActiveTask = {
      id: this.nextTaskId++,
      name: def.name,
      entity,
      slotKey,
      schedule,
      scope,
      gen,
      settledListeners: onSettled ? [onSettled] : [],
      wait: null,
      started: false,
      done: false,
      cancelled: false
    };

    this.tasks.push(task);
    if(slotKey) {
      this.slots.set(slotKey, task);
    }

    return {
      id: task.id,
      get done() { return task.done; },
      get cancelled() { return task.cancelled; },
      cancel: () => this.cancelTask(task)
    };
  }

  cancelAll(): number {
    const count = this.tasks.length;
    const snapshot = this.tasks.slice();
    this.tasks.length = 0;
    this.slots.clear();
    for(let i = 0; i < snapshot.length; i++) {
      this.cancelTask(snapshot[i]!);
    }
    return count;
  }

  private notifySettled(task: ActiveTask): void {
    if(task.settledListeners.length === 0) return;
    const listeners = task.settledListeners.slice();
    task.settledListeners.length = 0;
    for(let i = 0; i < listeners.length; i++) {
      listeners[i]!();
    }
  }

  private cancelTask(task: ActiveTask): void {
    if(task.done || task.cancelled) return;
    task.cancelled = true;
    task.done = true;
    const wait = task.wait;
    task.wait = null;
    if(task.slotKey && this.slots.get(task.slotKey) === task) {
      this.slots.delete(task.slotKey);
    }
    this.notifySettled(task);

    const errors: unknown[] = [];
    cancelWaitState(wait, err => errors.push(err));
    try {
      task.gen.return(undefined);
    } catch (err) {
      errors.push(err);
    }
    task.scope.close(this.world, err => errors.push(err));

    for(let i = 0; i < errors.length; i++) {
      this.onError(errors[i], { kind: "fiber", name: task.name, entity: task.entity });
    }
  }

  private finishTask(task: ActiveTask): void {
    if(task.done) return;
    task.done = true;
    const wait = task.wait;
    task.wait = null;
    if(task.slotKey && this.slots.get(task.slotKey) === task) {
      this.slots.delete(task.slotKey);
    }
    this.notifySettled(task);

    const errors: unknown[] = [];
    cancelWaitState(wait, err => errors.push(err));
    task.scope.close(this.world, err => errors.push(err));

    for(let i = 0; i < errors.length; i++) {
      this.onError(errors[i], { kind: "fiber", name: task.name, entity: task.entity });
    }
  }

  step(schedule: FiberSchedule, dt: number, realDt: number): void {
    if(this.tasks.length === 0) return;

    // Copy active tasks into reusable scratch buffer (zero per-tick allocation)
    this.scratch.length = 0;
    for(let i = 0; i < this.tasks.length; i++) {
      const t = this.tasks[i]!;
      if(t.schedule === schedule && !t.done && !t.cancelled) {
        this.scratch.push(t);
      }
    }

    try {
      for(let i = 0; i < this.scratch.length; i++) {
        const task = this.scratch[i]!;
        if(task.done || task.cancelled) continue;

        // Cancel if bound entity was despawned
        if(task.entity !== undefined && !this.world.alive(task.entity)) {
          this.cancelTask(task);
          continue;
        }

        const branchErrors: unknown[] = [];

        try {
          let syncSteps = 0;
          let shouldResume = true;
          if(!task.started) {
            task.started = true;
            const res = task.gen.next();
            if(res.done) {
              this.finishTask(task);
              shouldResume = false;
            } else {
              task.wait = createWaitState(res.value, err => branchErrors.push(err));
            }
          } else if(task.wait) {
            if(!advanceWaitState(task.wait, dt, realDt, err => branchErrors.push(err))) {
              shouldResume = false;
            }
          }

          while(shouldResume && task.wait && task.wait.settled && !task.done && !task.cancelled) {
            if(++syncSteps > MAX_SYNC_STEPS) {
              throw new Error(`Fiber "${task.name}" exceeded ${MAX_SYNC_STEPS} synchronous steps in a single tick`);
            }
            const wait = task.wait;
            task.wait = null;
            const res = wait.rejected ? task.gen.throw(wait.rejectedError) : task.gen.next(wait.resolvedValue);
            if(res.done) {
              this.finishTask(task);
              break;
            }
            task.wait = createWaitState(res.value, err => branchErrors.push(err));
          }
        } catch (err) {
          task.cancelled = true;
          task.done = true;
          const wait = task.wait;
          task.wait = null;
          if(task.slotKey && this.slots.get(task.slotKey) === task) {
            this.slots.delete(task.slotKey);
          }
          this.notifySettled(task);
          const cleanupErrors: unknown[] = [];
          cancelWaitState(wait, cleanupErr => cleanupErrors.push(cleanupErr));
          task.scope.close(this.world, cleanupErr => cleanupErrors.push(cleanupErr));
          this.onError(err, { kind: "fiber", name: task.name, entity: task.entity });
          for(let j = 0; j < branchErrors.length; j++) {
            this.onError(branchErrors[j], { kind: "fiber", name: task.name, entity: task.entity });
          }
          for(let j = 0; j < cleanupErrors.length; j++) {
            this.onError(cleanupErrors[j], { kind: "fiber", name: task.name, entity: task.entity });
          }
          continue;
        }

        for(let j = 0; j < branchErrors.length; j++) {
          this.onError(branchErrors[j], { kind: "fiber", name: task.name, entity: task.entity });
        }
      }
    } finally {
      // Compact completed/cancelled tasks in place
      let writeIdx = 0;
      for(let i = 0; i < this.tasks.length; i++) {
        const t = this.tasks[i]!;
        if(!t.done && !t.cancelled) {
          this.tasks[writeIdx++] = t;
        }
      }
      this.tasks.length = writeIdx;
      this.scratch.length = 0;
    }
  }
}

export const Fibers = defineResource<FiberScheduler, FiberScheduler>("Fibers");
export type Fibers = FiberScheduler;
