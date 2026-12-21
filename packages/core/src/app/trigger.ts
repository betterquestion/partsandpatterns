export interface IntervalTrigger {
  readonly __kind: "every",
  readonly clock: "virtual" | "real" | "frames",
  readonly period: number
}

export type SystemTrigger = IntervalTrigger;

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

export interface TriggerState {
  readonly trigger: SystemTrigger,
  readonly clock: { readonly elapsed: number },
  readonly origin: number,
  readonly interval: { delta: number, count: number },
  reachedIndex: number,
  ranIndex: number,
  ranAt: number
}

export function createTriggerState(trigger: SystemTrigger, clock: { readonly elapsed: number }): TriggerState {
  return {
    trigger,
    clock,
    origin: clock.elapsed,
    interval: { delta: 0, count: 0 },
    reachedIndex: 0,
    ranIndex: 0,
    ranAt: clock.elapsed
  };
}

/** Returns true when a new deadline has been reached, and consumes it. */
export function pollTrigger(state: TriggerState): boolean {
  const now = state.clock.elapsed;
  // Absorbs the rounding error of a clock that sums frame deltas, which grows with elapsed time
  const tolerance = state.trigger.clock === "frames" ? 0 : 1e-6 + now * 1e-9;
  const index = Math.floor((now - state.origin + tolerance) / state.trigger.period);
  if(index <= state.reachedIndex) return false;
  state.reachedIndex = index;
  return true;
}

export function markTriggerRun(state: TriggerState): void {
  const now = state.clock.elapsed;
  state.interval.delta = now - state.ranAt;
  state.interval.count = state.reachedIndex - state.ranIndex;
  state.ranAt = now;
  state.ranIndex = state.reachedIndex;
}
