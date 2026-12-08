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
  private readonly world: World;
  private readonly scheduler: FiberScheduler;
  private readonly scope: FiberScope;
  private readonly schedule: FiberSchedule;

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

  require<C extends StructComponentDef<any, any>>(component: C): ViewOf<C> {
    if(this.entity === undefined) {
      throw new Error(`Fiber ctx.require(${component.name}) requires an entity-bound fiber`);
    }
    const view = this.world.get(this.entity, component);
    if(view === undefined) {
      throw new Error(`Entity ${this.entity} is missing required component "${component.name}"`);
    }
    return view;
  }

  get<C extends StructComponentDef<any, any>>(component: C): ViewOf<C> | undefined {
    if(this.entity === undefined) return undefined;
    return this.world.get(this.entity, component);
  }

  has(component: StructComponentDef<any, any> | TagComponentDef): boolean {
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
    const handle = this.scheduler.spawn(child, {
      entity: options?.entity ?? this.entity,
      slot: options?.slot,
      schedule: this.schedule
    });
    this.scope.children.push(handle);
    return handle;
  }

  * nextFrame(): FiberOp<void> {
    yield { kind: "nextFrame" };
  }

  * wait(seconds: number): FiberOp<void> {
    yield { kind: "wait", seconds: Math.max(0, seconds) };
  }

  * waitRealtime(seconds: number): FiberOp<void> {
    yield { kind: "waitRealtime", seconds: Math.max(0, seconds) };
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
    if(typeof promiseOrFactory === "function") {
      controller = new AbortController();
      this.scope.abortControllers.push(controller);
      promise = promiseOrFactory(controller.signal);
    } else {
      promise = promiseOrFactory;
    }
    return (yield { kind: "await", promise, controller }) as T;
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
  readonly children: FiberHandle[] = [];
  readonly abortControllers: AbortController[] = [];
  private closed = false;

  close(world: World): void {
    if(this.closed) return;
    this.closed = true;

    for(let i = this.abortControllers.length - 1; i >= 0; i--) {
      this.abortControllers[i]!.abort();
    }
    this.abortControllers.length = 0;

    for(let i = this.children.length - 1; i >= 0; i--) {
      this.children[i]!.cancel();
    }
    this.children.length = 0;

    for(let i = this.heldTags.length - 1; i >= 0; i--) {
      const { entity, tag } = this.heldTags[i]!;
      if(world.alive(entity)) {
        world.remove(entity, tag);
      }
    }
    this.heldTags.length = 0;

    for(let i = this.exitCallbacks.length - 1; i >= 0; i--) {
      this.exitCallbacks[i]!();
    }
    this.exitCallbacks.length = 0;
  }
}

interface WaitState {
  readonly kind: FiberYield["kind"],
  remaining: number,
  predicate?: () => boolean,
  settled: boolean,
  resolvedValue?: unknown,
  rejected?: boolean,
  rejectedError?: unknown,
  branches?: Array<{ gen: FiberOp, wait: WaitState | null, done: boolean, value: unknown }>
}

function createWaitState(y: FiberYield): WaitState {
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
    case "race":
    case "all": {
      const branches = y.branches.map(gen => {
        const res = gen.next();
        return {
          gen,
          wait: res.done ? null : createWaitState(res.value),
          done: Boolean(res.done),
          value: res.done ? res.value : undefined
        };
      });
      return { kind: y.kind, remaining: 0, settled: false, branches };
    }
  }
}

function advanceWaitState(state: WaitState, dt: number, realDt: number): boolean {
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
      for(let i = 0; i < branches.length; i++) {
        const b = branches[i]!;
        if(b.done) {
          state.settled = true;
          state.resolvedValue = b.value;
          return true;
        }
        if(b.wait && advanceWaitState(b.wait, dt, realDt)) {
          const res = b.wait.rejected ? b.gen.throw(b.wait.rejectedError) : b.gen.next(b.wait.resolvedValue);
          if(res.done) {
            b.done = true;
            b.value = res.value;
            state.settled = true;
            state.resolvedValue = res.value;
            return true;
          }
          b.wait = createWaitState(res.value);
        }
      }
      return false;
    }
    case "all": {
      const branches = state.branches!;
      let allDone = true;
      for(let i = 0; i < branches.length; i++) {
        const b = branches[i]!;
        if(b.done) continue;
        if(b.wait && advanceWaitState(b.wait, dt, realDt)) {
          const res = b.wait.rejected ? b.gen.throw(b.wait.rejectedError) : b.gen.next(b.wait.resolvedValue);
          if(res.done) {
            b.done = true;
            b.value = res.value;
            b.wait = null;
          } else {
            b.wait = createWaitState(res.value);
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
    const schedule: FiberSchedule = options?.schedule ?? FixedUpdate;
    const entity = options?.entity;
    const slot = options?.slot;
    const slotKey = slot !== undefined ? `${slot.id}:${entity ?? "global"}` : undefined;

    if(slot && slotKey) {
      const existing = this.slots.get(slotKey);
      if(existing && !existing.done && !existing.cancelled) {
        if(slot.onConflict === "ignore") {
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
    for(let i = 0; i < this.tasks.length; i++) {
      this.cancelTask(this.tasks[i]!);
    }
    this.tasks.length = 0;
    this.slots.clear();
    return count;
  }

  private cancelTask(task: ActiveTask): void {
    if(task.done || task.cancelled) return;
    task.cancelled = true;
    task.done = true;
    if(task.slotKey && this.slots.get(task.slotKey) === task) {
      this.slots.delete(task.slotKey);
    }
    try {
      task.gen.return(undefined);
    } finally {
      task.scope.close(this.world);
    }
  }

  private finishTask(task: ActiveTask): void {
    task.done = true;
    if(task.slotKey && this.slots.get(task.slotKey) === task) {
      this.slots.delete(task.slotKey);
    }
    task.scope.close(this.world);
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

    for(let i = 0; i < this.scratch.length; i++) {
      const task = this.scratch[i]!;
      if(task.done || task.cancelled) continue;

      // Cancel if bound entity was despawned
      if(task.entity !== undefined && !this.world.alive(task.entity)) {
        this.cancelTask(task);
        continue;
      }

      try {
        if(!task.started) {
          task.started = true;
          const res = task.gen.next();
          if(res.done) {
            this.finishTask(task);
          } else {
            task.wait = createWaitState(res.value);
          }
          continue;
        }

        if(task.wait && advanceWaitState(task.wait, dt, realDt)) {
          const wait = task.wait;
          task.wait = null;
          const res = wait.rejected ? task.gen.throw(wait.rejectedError) : task.gen.next(wait.resolvedValue);
          if(res.done) {
            this.finishTask(task);
          } else {
            task.wait = createWaitState(res.value);
          }
        }
      } catch (err) {
        task.cancelled = true;
        this.finishTask(task);
        this.onError(err, { kind: "fiber", name: task.name, entity: task.entity });
      }
    }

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

export const Fibers = defineResource<FiberScheduler, FiberScheduler>("Fibers");
export type Fibers = FiberScheduler;
