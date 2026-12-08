import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

describe("examples/basic end-to-end", () => {
  it("bundles and runs 10 frames of examples/basic inside the native SDL3 + quickjs-ng host", () => {
    const repoRoot = resolve(import.meta.dir, "..", "..", "..");
    const runScript = resolve(repoRoot, "examples", "basic", "scripts", "run.ts");

    const proc = Bun.spawnSync(
      ["bun", runScript, "--frames", "10", "--width", "960", "--height", "540"],
      {
        cwd: repoRoot,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
      }
    );

    if(proc.exitCode !== 0) {
      throw new Error(`examples/basic failed:\n${proc.stderr.toString("utf8")}`);
    }

    const summary = JSON.parse(proc.stdout.toString("utf8").trim()) as {
      example: string,
      backend: string,
      frames: number,
      entities: number,
      drawCalls: number,
      triangles: number
    };

    expect(summary.example).toBe("basic");
    expect(summary.frames).toBe(10);
    // 1 camera + 2 lights + 4 meshes = 7 entities
    expect(summary.entities).toBe(7);
    // 4 meshes + 1 gizmo batch = 5 draw calls
    expect(summary.drawCalls).toBe(5);
    expect(summary.triangles).toBeGreaterThan(100);
  });
});
