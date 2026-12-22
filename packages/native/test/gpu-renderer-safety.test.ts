import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const nativeDir = resolve(import.meta.dir, "..");

function findNaga(): string | null {
  const fromPath = Bun.which("naga");
  if(fromPath) return fromPath;
  const cargoBin = join(homedir(), ".cargo", "bin", process.platform === "win32" ? "naga.exe" : "naga");
  if(existsSync(cargoBin)) return cargoBin;
  return null;
}

describe("Native GPU renderer safety & WGSL shaders", () => {
  it("passes C fault-injection, checked arithmetic, white_texture protection, gizmo append, and UI stride tests", () => {
    const cc = Bun.which("cc") ?? Bun.which("gcc") ?? Bun.which("clang");
    expect(cc).toBeTruthy();

    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-gpu-safety-"));
    try {
      const testBin = join(tmp, "gpu_renderer_safety_test");
      const testSrc = join(nativeDir, "test", "gpu_renderer_safety_test.c");
      const mockInc = join(nativeDir, "test", "mock_sdl");
      const nativeInc = join(nativeDir, "include");
      const genInc = join(nativeDir, "generated");

      const compile = Bun.spawnSync(
        [
          cc!,
          "-std=c11",
          "-Wall",
          "-Wextra",
          "-Wpedantic",
          "-Werror",
          `-I${mockInc}`,
          `-I${nativeInc}`,
          `-I${genInc}`,
          testSrc,
          join(nativeDir, "src", "gpu_uploads.c"),
          "-o",
          testBin
        ],
        { stdout: "pipe", stderr: "pipe" }
      );
      if(compile.exitCode !== 0) {
        throw new Error(`Failed to compile gpu_renderer_safety_test.c:\n${compile.stderr.toString("utf8")}`);
      }

      const run = Bun.spawnSync([testBin], { stdout: "pipe", stderr: "pipe" });
      if(run.exitCode !== 0) {
        throw new Error(`gpu_renderer_safety_test failed:\n${run.stderr.toString("utf8")}\n${run.stdout.toString("utf8")}`);
      }
      expect(run.stdout.toString("utf8")).toContain("ALL GPU RENDERER SAFETY TESTS PASSED");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("compiles all WGSL shaders cleanly with naga and keeps embedded SPIR-V in sync", () => {
    const naga = findNaga();
    if(!naga) return;

    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-wgsl-check-"));
    try {
      const shaders = ["pbr.wgsl", "sprite.wgsl", "motion.wgsl", "taa.wgsl", "inspect.wgsl", "gizmo.wgsl", "shadow.wgsl", "ui.wgsl", "post.wgsl", "easu.wgsl", "rcas.wgsl"];
      for(const file of shaders) {
        const wgslPath = join(nativeDir, "shaders", file);
        const entries =
          file === "taa.wgsl" || file === "inspect.wgsl" || file === "easu.wgsl" || file === "rcas.wgsl"
            ? ["fs_main"]
            : file === "sprite.wgsl"
              ? ["vs_main", "fs_main", "vs_hdr", "fs_hdr"]
              : ["vs_main", "fs_main"];
        for(const entry of entries) {
          const outPath = join(tmp, `${file}.${entry}.spv`);
          const res = Bun.spawnSync(
            [naga, wgslPath, outPath, "--entry-point", entry, "--keep-coordinate-space"],
            { stdout: "pipe", stderr: "pipe" }
          );
          if(res.exitCode !== 0) {
            throw new Error(`naga failed for ${file} (${entry}):\n${res.stderr.toString("utf8")}`);
          }
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // Verify embedded header matches fresh shader compilation
    const embedPath = join(nativeDir, "generated", "shaders_embed.h");
    const before = readFileSync(embedPath, "utf8");
    const compile = Bun.spawnSync(["bun", "scripts/compile-shaders.ts"], {
      cwd: nativeDir,
      stdout: "pipe",
      stderr: "pipe"
    });
    expect(compile.exitCode).toBe(0);
    const after = readFileSync(embedPath, "utf8");
    expect(after).toBe(before);
  });
});
