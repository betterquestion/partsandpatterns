import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

interface RunSummary {
  entry: string,
  backend: string,
  frames: number,
  entities: number,
  drawCalls: number,
  triangles: number
}

function runExample(exampleDir: string, frames = 10): RunSummary {
  const proc = Bun.spawnSync(
    ["bun", "partsandpatterns", "--frames", String(frames), "--summary"],
    {
      cwd: exampleDir,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
    }
  );
  if(proc.exitCode !== 0) {
    throw new Error(`bun partsandpatterns failed in ${exampleDir}:\n${proc.stderr.toString("utf8")}`);
  }
  return JSON.parse(proc.stdout.toString("utf8").trim()) as RunSummary;
}

describe("examples suite", () => {
  const repoRoot = resolve(import.meta.dir, "..", "..", "..");

  it("runs examples/basic with PBR meshes, orbit camera, lights, and gizmos", () => {
    const summary = runExample(resolve(repoRoot, "examples", "basic"), 10);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // 1 camera + 2 lights + 4 meshes = 7 entities
    expect(summary.entities).toBe(7);
    // 4 meshes + 1 gizmo batch = 5 draw calls
    expect(summary.drawCalls).toBe(5);
    expect(summary.triangles).toBeGreaterThan(100);
  });

  it("runs examples/solar-system with 4-level hierarchy, point light, and orbit gizmos", () => {
    const summary = runExample(resolve(repoRoot, "examples", "solar-system"), 10);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // Camera + point light + sun + 3 planets + 3 moons + 1 station = 10+ entities
    expect(summary.entities).toBeGreaterThanOrEqual(8);
    expect(summary.drawCalls).toBeGreaterThanOrEqual(7);
    expect(summary.triangles).toBeGreaterThan(200);
  });

  it("runs examples/sprites-2d with Camera2D, Z-sorted sprites, actions, and fibers", () => {
    const summary = runExample(resolve(repoRoot, "examples", "sprites-2d"), 10);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // 1 camera + 45 bg tiles + 8 gems + 4 drones + 1 player = 59 entities
    expect(summary.entities).toBe(59);
    // 58 sprites + 1 gizmo batch = 59 draw calls
    expect(summary.drawCalls).toBe(59);
    expect(summary.triangles).toBe(58 * 2);
  });

  it("runs examples/materials-gallery with 5x3 PBR sphere grid, shadows, and mood states", () => {
    const summary = runExample(resolve(repoRoot, "examples", "materials-gallery"), 10);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // 1 camera + 2 lights + 1 floor + 15 grid spheres + 1 hero sphere = 20 entities
    expect(summary.entities).toBe(20);
    // 17 meshes + 1 gizmo batch = 18 draw calls
    expect(summary.drawCalls).toBe(18);
    expect(summary.triangles).toBeGreaterThan(1000);
  });

  it("runs examples/ui-audio with 3D scene, spatial audio, and ECS Flexbox UI HUD", () => {
    const summary = runExample(resolve(repoRoot, "examples", "ui-audio"), 10);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // 3D scene (5 entities) + UI tree (11 entities) = 16 entities
    expect(summary.entities).toBe(16);
    expect(summary.drawCalls).toBeGreaterThanOrEqual(6);
    expect(summary.triangles).toBeGreaterThan(200);
  });

  it("runs examples/platformer-2d with Box2D v3 native plugin, HUD, fibers, and audio", () => {
    const summary = runExample(resolve(repoRoot, "examples", "platformer-2d"), 10);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // 1 camera + 4 platforms + 1 player + 4 coins + 1 HUD panel + 3 HUD text nodes = 14 entities
    expect(summary.entities).toBe(14);
    expect(summary.drawCalls).toBeGreaterThanOrEqual(10);
  });

  it("runs examples/marble-3d with Box3D native plugin, PBR shadows, HUD, 3D keyframes, and spatial audio", () => {
    const summary = runExample(resolve(repoRoot, "examples", "marble-3d"), 10);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // 1 camera + 1 sun + 1 floor + 4 walls + 1 marble + 3 bumpers + 4 crates + 1 checkpoint + 1 HUD panel + 3 HUD text nodes = 20 entities
    expect(summary.entities).toBe(20);
    expect(summary.drawCalls).toBeGreaterThanOrEqual(10);
    expect(summary.triangles).toBeGreaterThan(300);
  });

  it("runs examples/match-3 with Kenney 2D PNG sprites, WAV audio, and Match-3 board", () => {
    const summary = runExample(resolve(repoRoot, "examples", "match-3"), 15);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(15);
    // 1 camera + 1 bg + 1 cursor + 64 tiles + 6 HUD nodes = 73+ entities
    expect(summary.entities).toBeGreaterThanOrEqual(70);
    // Offscreen startup tiles dropping from above the camera are culled; exact count depends on real-time dt
    expect(summary.drawCalls).toBeGreaterThanOrEqual(35);
    expect(summary.triangles).toBeGreaterThanOrEqual(70);
  });

  it("runs examples/rally-racer-3d with Kenney 3D GLB trucks/track, colormap texture, and spatial WAV audio", () => {
    const summary = runExample(resolve(repoRoot, "examples", "rally-racer-3d"), 20);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(20);
    // Track tiles + forest ring + 4 multi-part trucks + camera/sun/HUD
    expect(summary.entities).toBeGreaterThanOrEqual(50);
    expect(summary.drawCalls).toBeGreaterThanOrEqual(15);
    expect(summary.triangles).toBeGreaterThan(500);
  });

  it("runs examples/island-hopper-3d with Kenney 3D GLB islands/character, Box3D physics, and WAV audio", () => {
    const summary = runExample(resolve(repoRoot, "examples", "island-hopper-3d"), 20);
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(20);
    // Islands + coins + clouds + articulated character rig + camera/sun/HUD
    expect(summary.entities).toBeGreaterThanOrEqual(45);
    expect(summary.drawCalls).toBeGreaterThanOrEqual(15);
    expect(summary.triangles).toBeGreaterThan(500);
  });
});
