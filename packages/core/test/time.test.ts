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
});
