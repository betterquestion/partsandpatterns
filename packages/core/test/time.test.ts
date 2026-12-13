import { describe, expect, it } from "bun:test";
import { FixedClock, RealClock, Stopwatch, Timer, VirtualClock } from "../src/time/index.ts";

describe("partsandpatterns/time", () => {
  it("tracks RealClock, VirtualClock with composable scales, and FixedClock accumulator", () => {
    const real = new RealClock();
    const virtual = new VirtualClock();
    const fixed = new FixedClock(1 / 60);

    real._advance(0.05);
    expect(real.delta).toBeCloseTo(0.05);
    expect(real.frameCount).toBe(1);

    virtual.addScale("slowmo", 0.5);
    virtual.addScale("hitstop", 0.5);
    expect(virtual.scale).toBeCloseTo(0.25);
    virtual._advance(0.04);
    expect(virtual.delta).toBeCloseTo(0.01);

    virtual.pause();
    virtual._advance(0.1);
    expect(virtual.delta).toBe(0);
    virtual.unpause();
    virtual.removeScale("hitstop");
    expect(virtual.scale).toBeCloseTo(0.5);

    fixed._accumulate(0.04); // 2.4 ticks at 60Hz
    let ticks = 0;
    while(fixed._consumeStep()) ticks++;
    fixed._finalizeAlpha();
    expect(ticks).toBe(2);
    expect(fixed.tick).toBe(2);
    expect(fixed.alpha).toBeCloseTo(0.4, 2);
  });

  it("supports once and repeating Timers and Stopwatch", () => {
    const once = new Timer(1.0, "once");
    once.tick(0.5);
    expect(once.fraction).toBeCloseTo(0.5);
    expect(once.justFinished).toBe(false);
    once.tick(0.6);
    expect(once.finished).toBe(true);
    expect(once.justFinished).toBe(true);
    once.tick(0.2);
    expect(once.justFinished).toBe(false);

    const rep = new Timer(0.25, "repeating");
    rep.tick(0.6);
    expect(rep.justFinished).toBe(true);
    expect(rep.timesFinishedThisTick).toBe(2);
    expect(rep.elapsed).toBeCloseTo(0.1, 5);

    const sw = new Stopwatch();
    sw.tick(0.3);
    sw.pause();
    sw.tick(0.5);
    expect(sw.elapsed).toBeCloseTo(0.3, 5);
    sw.reset();
    expect(sw.elapsed).toBe(0);
  });

  it("guards clocks, timers, and stopwatch against NaN and non-finite inputs", () => {
    const real = new RealClock();
    const virtual = new VirtualClock();
    const fixed = new FixedClock(1 / 60);
    const timer = new Timer(1.0, "once");
    const sw = new Stopwatch();

    real._advance(0.05);
    real._advance(Number.NaN);
    real._advance(Number.POSITIVE_INFINITY);
    real._advance(Number.NEGATIVE_INFINITY);
    real._advance(-1);
    expect(real.delta).toBe(0);
    expect(real.elapsed).toBeCloseTo(0.05, 6);
    expect(real.frameCount).toBe(5);

    virtual._advance(0.05);
    virtual._advance(Number.NaN);
    virtual._advance(Number.POSITIVE_INFINITY);
    virtual._advance(-0.5);
    expect(virtual.delta).toBe(0);
    expect(virtual.elapsed).toBeCloseTo(0.05, 6);
    virtual.scale = Number.MAX_VALUE;
    virtual._advance(2);
    expect(Number.isFinite(virtual.delta)).toBe(true);
    expect(virtual.delta).toBe(0);
    expect(Number.isFinite(virtual.elapsed)).toBe(true);
    expect(virtual.elapsed).toBeCloseTo(0.05, 6);
    virtual.scale = 1;
    expect(() => { virtual.scale = Number.NaN; }).toThrow();
    expect(() => { virtual.scale = Number.POSITIVE_INFINITY; }).toThrow();
    expect(() => { virtual.addScale("bad", Number.NaN); }).toThrow();
    expect(() => { virtual.addScale("inf", Number.POSITIVE_INFINITY); }).toThrow();

    expect(() => new FixedClock(Number.NaN)).toThrow();
    expect(() => new FixedClock(Number.POSITIVE_INFINITY)).toThrow();
    fixed._accumulate(0.01);
    fixed._accumulate(Number.NaN);
    fixed._accumulate(Number.POSITIVE_INFINITY);
    fixed._accumulate(-1);
    fixed._finalizeAlpha();
    expect(Number.isFinite(fixed.overstep)).toBe(true);
    expect(fixed.overstep).toBeCloseTo(0.01, 6);
    expect(Number.isFinite(fixed.alpha)).toBe(true);

    timer.tick(0.25);
    timer.tick(Number.NaN);
    timer.tick(Number.POSITIVE_INFINITY);
    expect(timer.elapsed).toBeCloseTo(0.25, 6);
    expect(timer.finished).toBe(false);

    sw.tick(0.25);
    sw.tick(Number.NaN);
    sw.tick(Number.POSITIVE_INFINITY);
    expect(sw.elapsed).toBeCloseTo(0.25, 6);
  });
});
