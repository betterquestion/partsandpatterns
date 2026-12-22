import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGame, FixedUpdate, system, Update } from "../src/app/index.ts";
import { inspectArchetypes, Profiler, ProfilerHud } from "../src/diagnostics/index.ts";
import { DefaultFeatures } from "../src/index.ts";
import { ScanCode } from "../src/input/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import { UiNode } from "../src/ui/index.ts";
import { Component, f32, managed, query, World } from "../src/ecs/index.ts";

describe("frame profiling", () => {
  it("toggles the overlay while collecting frames with the original profiler", () => {
    const profiler = new Profiler({ history: 3 });
    const game = createGame().use(DefaultFeatures).use(profiler).use(ProfilerHud);
    game.start();
    const input = game.world.requireResource(PlatformResource).input;
    const nodes = game.world.query(query({ node: UiNode }));
    function visible() {
      for(const { node } of nodes) {
        if(node.zIndex === 99999) return node.display !== "none";
      }
      throw new Error("Missing HUD panel");
    }
    game.frame(0.02);
    expect(visible()).toBe(true);
    input.push({ kind: "keyDown", scanCode: ScanCode.F3, keyCode: "F3" });
    game.frame(0.02);
    expect(visible()).toBe(false);
    input.push({ kind: "keyUp", scanCode: ScanCode.F3, keyCode: "F3" });
    game.frame(0.02);
    input.push({ kind: "keyDown", scanCode: ScanCode.F3, keyCode: "F3" });
    game.frame(0.02);
    expect(visible()).toBe(true);
    expect(profiler.recentFrames(2).map(f => f.number)).toEqual([3, 4]);
    game.destroy();
  });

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
      const project = join(dir, "project");
      mkdirSync(join(project, "src"), { recursive: true });
      const core = join(root, "packages/core/src");
      writeFileSync(join(project, "src/main.ts"), [
        "import { createGame, DefaultFeatures, Startup, system } from " + JSON.stringify(join(core, "index.ts")) + ";",
        "import { camera3D } from " + JSON.stringify(join(core, "render/index.ts")) + ";",
        "const game = createGame().use(DefaultFeatures);",
        "game.addSystem(Startup, system({}, () => {",
        "  game.world.spawn(camera3D());",
        "}));",
        "export default game;",
        ""
      ].join("\n"));

      for(const mode of ["run", "dev"]) {
        const args = [
          join(root, "packages/core/src/cli/index.ts"),
          mode,
          "--profile",
          "--root",
          project,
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
        expect(trace.traceEvents.some(e => e.cat === "render" && (e.dur ?? 0) > 0)).toBe(true);
        expect(trace.archetypes.some(row => row.fieldBytes > 0)).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25000);
});

it.skipIf(process.env.PP_TEST_VULKAN !== "1")("collects Vulkan query results after submission and drains the last frame", () => {
  const dir = mkdtempSync(join(tmpdir(), "pp-vulkan-"));
  const root = join(import.meta.dir, "../../..");
  try {
    mkdirSync(join(dir, "src"));
    const core = join(root, "packages/core/src");
    const source = [
      "import { createGame, DefaultFeatures, Startup, Update, system } from " + JSON.stringify(join(core, "index.ts")) + ";",
      "import { camera3D, Camera3D } from " + JSON.stringify(join(core, "render/index.ts")) + ";",
      "const game = createGame().use(DefaultFeatures);",
      "let camera, frame = 0;",
      "game.addSystem(Startup, system({}, () => {",
      "  camera = game.world.spawn(camera3D({ bloom: {}, fxaa: true, upscaling: \"fsr1\" }));",
      "}));",
      "game.addSystem(Update, system({}, () => {",
      "  game.world.get(camera, Camera3D).renderScale = ++frame <= 4 ? 0.73 : 1;",
      "}));",
      "export default game;"
    ];
    writeFileSync(join(dir, "src/main.ts"), source.join("\n"));
    const result = spawnSync(process.execPath, [
      join(root, "packages/core/src/cli/index.ts"),
      "run",
      "--root",
      dir,
      "--width",
      "321",
      "--height",
      "241",
      "--profile",
      "--frames",
      "8"
    ], { encoding: "utf8", timeout: 30000 });
    expect(result.status).toBe(0);
    const file = join(dir, ".partsandpatterns-save/profile.trace.json");
    const trace: ReturnType<Profiler["toTrace"]> = JSON.parse(readFileSync(file, "utf8"));
    const gpu = trace.traceEvents.filter(e => e.cat === "gpu");
    for(const name of ["HDR", "Bloom extract", "Blur X", "Blur Y", "Composite"]) {
      expect(gpu.some(e => e.name === "GPU " + name + " (ms)" && (e.args?.ms ?? 0) > 0)).toBe(true);
    }
    const frames = trace.traceEvents.filter(e => e.cat === "frame");
    const scaled = frames.slice(0, 4).map(frame => frame.ts);
    for(const pass of ["EASU", "RCAS"]) {
      expect(gpu.filter(e => e.name === "GPU " + pass + " (ms)").map(e => e.ts)).toEqual(scaled);
    }
    expect(gpu.at(-1)?.ts).toBe(frames.at(-1)?.ts);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 35000);
