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

const examplesDir = resolve(import.meta.dir, "..");

function runExample(name: string, frames: number): RunSummary {
  const proc = Bun.spawnSync(
    ["bun", "partsandpatterns", "--frames", String(frames), "--summary"],
    {
      cwd: resolve(examplesDir, name),
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
    }
  );
  if(proc.exitCode !== 0) {
    throw new Error(`bun partsandpatterns failed in examples/${name}:\n${proc.stderr.toString("utf8")}`);
  }
  return JSON.parse(proc.stdout.toString("utf8").trim()) as RunSummary;
}

describe("examples smoke tests", () => {
  const examples: Array<[name: string, frames: number]> = [
    ["basic", 10],
    ["solar-system", 10],
    ["sprites-2d", 10],
    ["materials-gallery", 10],
    ["ui-audio", 10],
    ["platformer-2d", 10],
    ["marble-3d", 10],
    ["match-3", 15],
    ["rally-racer-3d", 20],
    ["island-hopper-3d", 20]
  ];

  for(const [name, frames] of examples) {
    it(`boots examples/${name}, runs frames, and renders output`, () => {
      const summary = runExample(name, frames);
      expect(summary.entry).toBe("src/main.ts");
      expect(summary.frames).toBe(frames);
      expect(summary.entities).toBeGreaterThan(0);
      expect(summary.drawCalls).toBeGreaterThan(0);
      expect(summary.triangles).toBeGreaterThan(0);
    });
  }
});
