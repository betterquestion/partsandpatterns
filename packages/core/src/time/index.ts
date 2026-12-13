import { defineResource, type ExclusiveReadonly } from "../ecs/index.ts";

export class RealClock {
  delta = 0;
  elapsed = 0;
  frameCount = 0;

  _advance(rawDelta: number): void {
    const dt = Number.isFinite(rawDelta) && rawDelta > 0 ? rawDelta : 0;
    this.delta = dt;
    this.elapsed += dt;
    this.frameCount++;
  }
}

export class VirtualClock {
  delta = 0;
  elapsed = 0;
  private baseScale = 1;
  private pausedFlag = false;
  private readonly scaleTokens = new Map<string, number>();

  get paused(): boolean {
    return this.pausedFlag;
  }

  get scale(): number {
    if(this.pausedFlag) return 0;
    let total = this.baseScale;
    for(const factor of this.scaleTokens.values()) {
      total *= factor;
    }
    return total;
  }

  set scale(value: number) {
    if(!Number.isFinite(value) || value < 0) {
      throw new Error(`Time scale must be a finite number >= 0, received ${value}`);
    }
    this.baseScale = value;
  }

  pause(): void {
    this.pausedFlag = true;
  }

  unpause(): void {
    this.pausedFlag = false;
  }

  addScale(id: string, factor: number): void {
    if(!Number.isFinite(factor) || factor < 0) {
      throw new Error(`Scale token "${id}" factor must be a finite number >= 0, received ${factor}`);
    }
    this.scaleTokens.set(id, factor);
  }

  removeScale(id: string): void {
    this.scaleTokens.delete(id);
  }

  _advance(rawDelta: number): void {
    const safeRaw = Number.isFinite(rawDelta) && rawDelta > 0 ? rawDelta : 0;
    const scaled = safeRaw * this.scale;
    const dt = Number.isFinite(scaled) && scaled > 0 ? scaled : 0;
    this.delta = dt;
    this.elapsed += dt;
  }
}

export class FixedClock {
  readonly dt: number;
  tick = 0;
  elapsed = 0;
  overstep = 0;
  alpha = 0;

  constructor(dt = 1 / 60) {
    if(!Number.isFinite(dt) || dt <= 0) {
      throw new Error(`FixedTime dt must be a finite number > 0, received ${dt}`);
    }
    this.dt = dt;
  }

  _accumulate(virtualDelta: number, maxAccumulation = this.dt * 8): void {
    const safeDelta = Number.isFinite(virtualDelta) && virtualDelta > 0 ? virtualDelta : 0;
    const safeMax = Number.isFinite(maxAccumulation) && maxAccumulation >= 0 ? maxAccumulation : this.dt * 8;
    this.overstep = Math.min(this.overstep + safeDelta, safeMax);
  }

  _consumeStep(): boolean {
    if(this.overstep + 1e-12 < this.dt) {
      return false;
    }
    this.overstep = Math.max(0, this.overstep - this.dt);
    this.tick++;
    this.elapsed += this.dt;
    return true;
  }

  _finalizeAlpha(): void {
    this.alpha = Math.max(0, Math.min(1, this.overstep / this.dt));
  }
}

export type TimerMode = "once" | "repeating";

export class Timer {
  readonly mode: TimerMode;
  duration: number;
  elapsed = 0;
  paused = false;
  private finishedFlag = false;
  private justFinishedFlag = false;
  private timesFinished = 0;

  constructor(duration: number, mode: TimerMode = "once") {
    if(duration < 0) {
      throw new Error(`Timer duration must be >= 0, received ${duration}`);
    }
    this.duration = duration;
    this.mode = mode;
  }

  get finished(): boolean {
    return this.finishedFlag;
  }

  get justFinished(): boolean {
    return this.justFinishedFlag;
  }

  get timesFinishedThisTick(): number {
    return this.timesFinished;
  }

  get fraction(): number {
    if(this.duration === 0) return 1;
    return Math.max(0, Math.min(1, this.elapsed / this.duration));
  }

  tick(dt: number): this {
    this.justFinishedFlag = false;
    this.timesFinished = 0;
    if(this.paused || !Number.isFinite(dt) || dt <= 0) return this;

    if(this.mode === "once") {
      if(this.finishedFlag) return this;
      this.elapsed += dt;
      if(this.elapsed >= this.duration) {
        this.elapsed = this.duration;
        this.finishedFlag = true;
        this.justFinishedFlag = true;
        this.timesFinished = 1;
      }
    } else {
      this.elapsed += dt;
      if(this.duration === 0) {
        this.finishedFlag = true;
        this.justFinishedFlag = true;
        this.timesFinished = 1;
      } else if(this.elapsed >= this.duration) {
        const count = Math.floor(this.elapsed / this.duration);
        this.elapsed -= count * this.duration;
        this.finishedFlag = true;
        this.justFinishedFlag = true;
        this.timesFinished = count;
      }
    }
    return this;
  }

  pause(): void {
    this.paused = true;
  }

  unpause(): void {
    this.paused = false;
  }

  reset(): void {
    this.elapsed = 0;
    this.finishedFlag = false;
    this.justFinishedFlag = false;
    this.timesFinished = 0;
  }
}

export class Stopwatch {
  elapsed = 0;
  paused = false;

  tick(dt: number): this {
    if(!this.paused && Number.isFinite(dt) && dt > 0) {
      this.elapsed += dt;
    }
    return this;
  }

  pause(): void {
    this.paused = true;
  }

  unpause(): void {
    this.paused = false;
  }

  reset(): void {
    this.elapsed = 0;
  }
}

export type ReadonlyRealClock = ExclusiveReadonly<RealClock, "_advance">;
export type ReadonlyVirtualClock = ExclusiveReadonly<
  VirtualClock,
  "pause" | "unpause" | "addScale" | "removeScale" | "_advance"
>;
export type ReadonlyFixedClock = ExclusiveReadonly<
  FixedClock,
  "_accumulate" | "_consumeStep" | "_finalizeAlpha"
>;

export const RealTime = defineResource<RealClock, ReadonlyRealClock>("RealTime", () => new RealClock());
export type RealTime = ReadonlyRealClock;
export const Time = defineResource<VirtualClock, ReadonlyVirtualClock>("Time", () => new VirtualClock());
export type Time = ReadonlyVirtualClock;
export const FixedTime = defineResource<FixedClock, ReadonlyFixedClock>("FixedTime", () => new FixedClock());
export type FixedTime = ReadonlyFixedClock;
