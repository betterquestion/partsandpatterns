import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

describe("partsandpatterns CLI & examples/basic", () => {
  const repoRoot = resolve(import.meta.dir, "..", "..", "..");
  const basicDir = resolve(repoRoot, "examples", "basic");

  it("runs examples/basic via `bun partsandpatterns` using partsandpatterns.config.ts and default-exported Game", () => {
    const proc = Bun.spawnSync(
      ["bun", "partsandpatterns", "--frames", "10", "--summary"],
      {
        cwd: basicDir,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
      }
    );

    if(proc.exitCode !== 0) {
      throw new Error(`bun partsandpatterns failed:\n${proc.stderr.toString("utf8")}`);
    }

    const summary = JSON.parse(proc.stdout.toString("utf8").trim()) as {
      entry: string,
      backend: string,
      frames: number,
      entities: number,
      drawCalls: number,
      triangles: number
    };

    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(10);
    // 1 camera + 2 lights + 4 meshes = 7 entities
    expect(summary.entities).toBe(7);
    // 4 meshes + 1 gizmo batch = 5 draw calls
    expect(summary.drawCalls).toBe(5);
    expect(summary.triangles).toBeGreaterThan(100);
  });

  it("also runs examples/basic under Node.js (runtime-agnostic CLI)", () => {
    const nodeBin = Bun.which("node");
    if(!nodeBin) return;

    const cliPath = resolve(repoRoot, "packages", "core", "src", "cli", "index.ts");
    const proc = Bun.spawnSync(
      [nodeBin, cliPath, "--frames", "5", "--summary"],
      {
        cwd: basicDir,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
      }
    );

    if(proc.exitCode !== 0) {
      throw new Error(`node partsandpatterns failed:\n${proc.stderr.toString("utf8")}`);
    }

    const summary = JSON.parse(proc.stdout.toString("utf8").trim()) as {
      entry: string,
      frames: number,
      entities: number
    };
    expect(summary.entry).toBe("src/main.ts");
    expect(summary.frames).toBe(5);
    expect(summary.entities).toBe(7);
  });

  it("runs examples/basic in dev mode with the exported schedule subpath", () => {
    const proc = Bun.spawnSync(["bun", "partsandpatterns", "dev", "--frames", "3", "--summary"], {
      cwd: basicDir,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
    });

    if(proc.exitCode !== 0) {
      throw new Error(`bun partsandpatterns dev failed:\n${proc.stderr.toString("utf8")}`);
    }

    expect(JSON.parse(proc.stdout.toString("utf8").trim())).toMatchObject({
      frames: 3,
      entities: 7,
      drawCalls: 5
    });
  });

  it("fails with a clear error when the entrypoint does not default-export a Game", () => {
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-bad-entry-"));
    try {
      const srcDir = join(tmp, "src");
      Bun.spawnSync(["mkdir", "-p", srcDir]);
      writeFileSync(join(srcDir, "main.ts"), "export const notDefault = 42;\n", "utf8");

      const proc = Bun.spawnSync(
        ["bun", "partsandpatterns", "--root", tmp, "--frames", "1"],
        {
          cwd: basicDir,
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
        }
      );

      expect(proc.exitCode).not.toBe(0);
      const stderr = proc.stderr.toString("utf8");
      expect(stderr).toContain("must default-export a Game instance");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
