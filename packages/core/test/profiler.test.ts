import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGame, FixedUpdate, system, Update } from "../src/app/index.ts";
import { inspectArchetypes, Profiler } from "../src/diagnostics/index.ts";
import { Component, f32, managed, World } from "../src/ecs/index.ts";

describe("frame profiling", () => {
  it("keeps repeated ticks, skips inactive systems and rolls over history in order", () => {
    let time = 0;
    const profiler = new Profiler({ history: 2, now: () => time });
    const game = createGame({ fixedDt: 0.01 }).use(profiler)
      .addSystem(FixedUpdate, system({}, () => { time += 2; }).named("step"))
      .addSystem(Update, system({}, () => {}).named("off").runIf(() => false));
    game.start();
    game.frame(0.021);
    expect(profiler.latest?.durationMs).toBe(4);
    const events = profiler.toTrace().traceEvents;
    expect(events.filter(e => e.name === "step").map(e => e.dur)).toEqual([2000, 2000]);
    expect(events.filter(e => e.name === "FixedUpdate")).toHaveLength(2);
    expect(events.some(e => e.name === "off")).toBe(false);
    game.frame(0.01);
    game.frame(0.01);
    expect(profiler.snapshot().frames.map(f => f.number)).toEqual([2, 3]);
    game.destroy();
    expect(game.frameObserver).toBeUndefined();
  });

  it("closes failed frames and counts truncated spans", () => {
    expect(() => new Profiler({ history: 0 })).toThrow();
    const profiler = new Profiler({ maxSpans: 1 });
    const game = createGame({ mode: "test" }).use(profiler)
      .addSystem(Update, system({}, () => { throw Error("broken"); }).named("explode"));
    game.start();
    expect(() => game.frame(0)).toThrow("broken");
    expect(profiler.latest?.spans[0]?.name).toBe("explode");
    expect(profiler.latest?.droppedSpans).toBe(1);
    game.destroy();
  });

  it("accounts for reserved backing stores separately from managed values", () => {
    const world = new World();
    const Data = Component.Struct("Data", { value: f32(), label: managed(() => "test") });
    for(let i = 0; i < 17; i++) world.spawn(Data());
    const row = inspectArchetypes(world).find(a => a.components.includes("Data"))!;
    expect(row.count).toBe(17);
    expect(row.allocatedBytes).toBe(row.capacity * (8 + 4 + 4));
    expect(row.managedSlots).toBe(row.capacity);
  });

  it("records native CPU and render spans to a readable trace in run and dev", () => {
    const root = join(import.meta.dir, "../../..");
    const dir = mkdtempSync(join(tmpdir(), "pp-trace-"));
    try {
      for(const mode of ["run", "dev"]) {
        const args = [
          join(root, "packages/core/src/cli/index.ts"),
          mode,
          "--profile",
          "--root",
          join(root, "examples/basic"),
          "--frames",
          "4",
          "--save-dir",
          join(dir, mode)
        ];
        const result = spawnSync(process.execPath, args, {
          env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" },
          encoding: "utf8",
          timeout: 10000
        });
        expect(result.status).toBe(0);
        const trace: ReturnType<Profiler["toTrace"]> = JSON.parse(readFileSync(join(dir, mode, "profile.trace.json"), "utf8"));
        expect(trace.traceEvents.filter(e => e.cat === "frame")).toHaveLength(4);
        expect(trace.traceEvents.some(e => e.cat === "render" && e.dur > 0)).toBe(true);
        expect(trace.archetypes.some(row => row.fieldBytes > 0)).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25000);
});
