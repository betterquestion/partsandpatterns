import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..", "..", "..");
const nativeDir = resolve(repoRoot, "packages", "native");

function findNaga(): string | null {
  const fromPath = Bun.which("naga");
  if(fromPath) return fromPath;
  const cargoBin = join(homedir(), ".cargo", "bin", process.platform === "win32" ? "naga.exe" : "naga");
  if(existsSync(cargoBin)) return cargoBin;
  return null;
}

describe("Native GPU renderer safety (#8) & WGSL shaders (#12)", () => {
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

  it("enforces WGSL shader invariants (#12) and keeps deleted ocean shaders absent", () => {
    expect(existsSync(join(nativeDir, "shaders", "ocean.wgsl"))).toBe(false);
    expect(existsSync(join(nativeDir, "src", "ocean_gpu.h"))).toBe(false);

    const pbr = readFileSync(join(nativeDir, "shaders", "pbr.wgsl"), "utf8");
    // Cofactor normal transform with negative determinant handling for mirrored scales
    expect(pbr).toContain("cross(c1, c2)");
    expect(pbr).toContain("select(1.0, -1.0, det < 0.0)");
    // Safe normalization (no raw normalize() calls left in pbr.wgsl)
    expect(pbr).toContain("fn safe_normalize(");
    expect(pbr).not.toMatch(/[^_]normalize\(/);
    // Unlit sRGB gamma encoding
    expect(pbr).toContain("unlit_srgb");
    expect(pbr).toContain("1.0 / 2.2");
    expect(pbr).toContain("textureSample(u_base_tex");
    expect(pbr).toContain("textureSampleCompareLevel(");
    expect(pbr).toContain("uv_min + half_texel");

    const sprite = readFileSync(join(nativeDir, "shaders", "sprite.wgsl"), "utf8");
    // Swapchain sprite fragment shader must not call pow(); linear-to-sRGB tint happens in vs_main.
    // Atlas UV mapping and half-texel bounds are hoisted into vs_main / vs_hdr, so neither fragment
    // shader should query textureDimensions().
    const spriteFsMain = sprite.slice(sprite.indexOf("fn fs_main("), sprite.indexOf("fn fs_hdr("));
    const spriteFsHdr = sprite.slice(sprite.indexOf("fn fs_hdr("));
    expect(spriteFsMain).not.toContain("pow(");
    expect(spriteFsMain).not.toContain("textureDimensions");
    expect(spriteFsHdr).not.toContain("textureDimensions");
    expect(spriteFsMain).not.toContain("mix(");
    expect(spriteFsHdr).not.toContain("mix(");
    expect(sprite).toContain("1.0 / 2.2");
    expect(sprite).toContain("uv_min + half_texel");
    expect(sprite).toContain("textureSampleLevel(");
  });
});
