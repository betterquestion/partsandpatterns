import type { EventReader, Events, EventToken } from "./events.ts";
import type { SystemParamsSchema } from "./system.ts";

export interface IntervalTrigger {
  readonly __kind: "every",
  readonly clock: "virtual" | "real" | "frames",
  readonly period: number
}

export type SystemTrigger = IntervalTrigger | EventToken<any>;

type Identical<A, B> = (<G>() => G extends A ? 1 : 2) extends (<G>() => G extends B ? 1 : 2) ? true : false;

/** Makes `addSystem(event, sys)` a type error when `sys` is known to have no `read()` of that event. */
export type EventReadCheck<P extends SystemParamsSchema, T> = string extends keyof P
  ? unknown
  : true extends {
    [K in keyof P]: P[K] extends { readonly __kind: "read", readonly event: infer E } ? Identical<E, EventToken<T>> : false
  }[keyof P]
    ? unknown
    : { readonly missingReadOfTriggeringEvent: never };

export interface Interval {
  /** Time since this system's last run, in the trigger clock's seconds, or in frames for `Every.frames`. */
  readonly delta: number,
  /** Intervals elapsed since this system's last run. */
  readonly count: number
}

export interface IntervalParam {
  readonly __kind: "interval"
}

export const Interval: IntervalParam = { __kind: "interval" };

function secondsTrigger(clock: "virtual" | "real", seconds: number): IntervalTrigger {
  if(!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Interval seconds must be a finite number > 0, received ${seconds}`);
  }
  return { __kind: "every", clock, period: seconds };
}

export const Every = {
  seconds(seconds: number): IntervalTrigger {
    return secondsTrigger("virtual", seconds);
  },
  realSeconds(seconds: number): IntervalTrigger {
    return secondsTrigger("real", seconds);
  },
  frames(frames: number): IntervalTrigger {
    if(!Number.isInteger(frames) || frames < 1) {
      throw new Error(`Interval frames must be an integer >= 1, received ${frames}`);
    }
    return { __kind: "every", clock: "frames", period: frames };
  }
};

export interface IntervalState {
  readonly kind: "every",
  readonly trigger: IntervalTrigger,
  readonly clock: { readonly elapsed: number },
  readonly origin: number,
  readonly interval: { delta: number, count: number },
  reachedIndex: number,
  ranIndex: number,
  ranAt: number
}

export interface EventState {
  readonly kind: "event",
  readonly store: Events<any>,
  /** The system's readers of the triggering event. */
  readonly readers: Array<EventReader<any>>,
  consumedSeq: number
}

export type TriggerState = IntervalState | EventState;

export function createEventState(store: Events<any>): EventState {
  return { kind: "event", store, readers: [], consumedSeq: 0 };
}

export function createIntervalState(trigger: IntervalTrigger, clock: { readonly elapsed: number }): IntervalState {
  return {
    kind: "every",
    trigger,
    clock,
    origin: clock.elapsed,
    interval: { delta: 0, count: 0 },
    reachedIndex: 0,
    ranIndex: 0,
    ranAt: clock.elapsed
  };
}

/** Returns true when the system is due. Deadlines are consumed here, events only by `markTriggerRun`. */
export function pollTrigger(state: TriggerState): boolean {
  if(state.kind === "event") return state.store._hasUnreadSince(state.consumedSeq);
  const now = state.clock.elapsed;
  // Absorbs the rounding error of a clock that sums frame deltas, which grows with elapsed time
  const tolerance = state.trigger.clock === "frames" ? 0 : 1e-6 + now * 1e-9;
  const index = Math.floor((now - state.origin + tolerance) / state.trigger.period);
  if(index <= state.reachedIndex) return false;
  state.reachedIndex = index;
  return true;
}

export function markTriggerRun(state: TriggerState): void {
  if(state.kind === "event") {
    const end = state.store._latestSeq();
    for(let i = 0; i < state.readers.length; i++) state.readers[i]!._setBatch(state.consumedSeq, end);
    state.consumedSeq = end;
    return;
  }
  const now = state.clock.elapsed;
  state.interval.delta = now - state.ranAt;
  state.interval.count = state.reachedIndex - state.ranIndex;
  state.ranAt = now;
  state.ranIndex = state.reachedIndex;
}
