import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exportGame } from "../src/cli/export-game.ts";
import { nativePluginTarget, resolveNativePlugin } from "../src/cli/helpers.ts";
import { assertNativeHostBuilt } from "../src/native/index.ts";
import { Capabilities } from "../src/platform/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const NATIVE_INCLUDE = join(REPO_ROOT, "packages/native/include");
const NATIVE_GEN = join(REPO_ROOT, "packages/native/generated");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while(tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("platform-specific native plugin packaging (#128)", () => {
  test("selects only target platform binaries and bundles sibling dependencies in exportGame", () => {
    const root = makeTempDir("pp-plugin-pkg-");
    const pkgDir = join(root, "node_modules", "sample-upscaler");
    mkdirSync(join(pkgDir, "native", "linux-x64"), { recursive: true });
    mkdirSync(join(pkgDir, "native", "windows-x64"), { recursive: true });
    mkdirSync(join(pkgDir, "native", "macos-arm64"), { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
      name: "sample-upscaler",
      version: "1.0.0"
    }));
    writeFileSync(join(pkgDir, "native", "linux-x64", "libsample_upscaler.so"), "linux-plugin-binary");
    writeFileSync(join(pkgDir, "native", "linux-x64", "libvendor_sdk.so.1"), "linux-vendor-dep");
    writeFileSync(join(pkgDir, "native", "windows-x64", "sample_upscaler.dll"), "win-plugin-binary");
    writeFileSync(join(pkgDir, "native", "windows-x64", "vendor_sdk.dll"), "win-vendor-dep");
    writeFileSync(join(pkgDir, "native", "macos-arm64", "libsample_upscaler.dylib"), "mac-plugin-binary");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "test-game" }));

    const linuxResolved = resolveNativePlugin(root, "sample-upscaler", "linux-x64");
    expect(linuxResolved).not.toBeNull();
    expect(linuxResolved!.entry).toBe(join(pkgDir, "native", "linux-x64", "libsample_upscaler.so"));
    expect(linuxResolved!.dependencies).toEqual([join(pkgDir, "native", "linux-x64", "libvendor_sdk.so.1")]);

    const macResolved = resolveNativePlugin(root, "sample-upscaler", "macos-arm64");
    expect(macResolved).not.toBeNull();
    expect(macResolved!.entry).toBe(join(pkgDir, "native", "macos-arm64", "libsample_upscaler.dylib"));
    expect(macResolved!.dependencies).toEqual([]);

    // Required plugin missing for an unsupported target produces an actionable error listing available targets.
    expect(() => resolveNativePlugin(root, "sample-upscaler", "linux-arm64"))
      .toThrow(/does not provide binaries for "linux-arm64".*available: linux-x64, macos-arm64, windows-x64/);

    // Optional plugin missing for target skips cleanly.
    expect(resolveNativePlugin(root, { plugin: "sample-upscaler", optional: true }, "linux-arm64")).toBeNull();

    // Export includes only the target platform binary and its sibling dependencies.
    const assets = join(root, "assets");
    const staging = join(root, "staging");
    mkdirSync(assets, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(assets, "hello.txt"), "hi");
    const bundle = join(staging, "game.js");
    writeFileSync(bundle, "console.log('ok');");

    exportGame({
      root,
      staging,
      assets,
      bundle,
      plugins: [linuxResolved!],
      title: "PluginExportTest",
      width: 640,
      height: 480,
      vsync: true,
      fps: 0,
      build: { name: "plugin-export-test" }
    });

    const exportedPlugins = readdirSync(join(root, "dist", "plugins")).sort();
    expect(exportedPlugins).toEqual(["libvendor_sdk.so.1", "plugin-0.so"]);
    expect(existsSync(join(root, "dist", "plugins", "vendor_sdk.dll"))).toBe(false);
    const layout = JSON.parse(readFileSync(join(root, ".cache", "partsandpatterns", "pack-layout.json"), "utf8")) as {
      files: string[]
    };
    expect(layout.files).toContain("plugins/plugin-0.so");
    expect(layout.files).toContain("plugins/libvendor_sdk.so.1");
  });

  test("preserves legacy package.json partsAndPatterns.nativePlugin resolution", () => {
    const root = makeTempDir("pp-legacy-plugin-");
    const pkgDir = join(root, "node_modules", "legacy-physics");
    mkdirSync(join(pkgDir, "dist"), { recursive: true });
    const ext = process.platform === "win32" ? ".dll" : process.platform === "darwin" ? ".dylib" : ".so";
    const rel = `dist/liblegacy${ext}`;
    writeFileSync(join(pkgDir, rel), "legacy-binary");
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
      name: "legacy-physics",
      version: "1.0.0",
      partsAndPatterns: { nativePlugin: { [process.platform]: rel } }
    }));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "legacy-game" }));

    const resolved = resolveNativePlugin(root, "legacy-physics", nativePluginTarget());
    expect(resolved).not.toBeNull();
    expect(resolved!.entry).toBe(join(pkgDir, rel));
    expect(resolved!.dependencies).toEqual([]);
  });
});

describe("runtime capability checks and Capabilities API (#128)", () => {
  test("Capabilities falls back cleanly when host capabilities binding is absent", () => {
    expect(Capabilities.has("upscaling.dlss")).toBe(false);
    expect(Capabilities.inspect("upscaling.dlss")).toEqual({ supported: false, reason: "not-registered" });
    expect(Capabilities.list()).toEqual([]);
    expect(Capabilities.runtime().os).toBe("unknown");
  });

  const cc = process.platform === "linux" ? (Bun.which("cc") ?? Bun.which("gcc") ?? Bun.which("clang")) : null;

  test.skipIf(!cc)("handles supported capabilities, unsupported hardware, and missing dependencies in native host", () => {
    const dir = makeTempDir("pp-native-cap-");
    const hostBin = assertNativeHostBuilt();

    function compilePlugin(name: string, source: string, extraFlags: string[] = []): string {
      const srcPath = join(dir, `${name}.c`);
      const outPath = join(dir, `lib${name}.so`);
      writeFileSync(srcPath, source);
      const res = Bun.spawnSync(
        [cc!, "-shared", "-fPIC", "-I", NATIVE_INCLUDE, "-I", NATIVE_GEN, srcPath, "-o", outPath, ...extraFlags],
        { stdout: "pipe", stderr: "pipe" }
      );
      if(res.exitCode !== 0) {
        throw new Error(`Failed to compile test plugin ${name}:\n${res.stderr.toString("utf8")}`);
      }
      return outPath;
    }

    const supportedSo = compilePlugin("supported_cap", `
      #include "parts_and_patterns_plugin_abi.h"
      int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
        PartsAndPatternsRuntimeInfo rt;
        api->get_runtime_info(&rt);
        if (!rt.os || !rt.arch) return PARTS_AND_PATTERNS_PLUGIN_ERR_INIT_FAILED;
        api->report_capability("ray-tracing", 1, NULL, rt.os);
        return PARTS_AND_PATTERNS_PLUGIN_OK;
      }
    `);

    const unsupportedHwSo = compilePlugin("unsupported_hw", `
      #include "parts_and_patterns_plugin_abi.h"
      int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
        api->report_capability("upscaling.dlss", 0, "unsupported-gpu", "Requires NVIDIA RTX GPU");
        return PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_HARDWARE;
      }
    `);

    const missingDepSo = join(dir, "libmissing_dep_plugin.so");

    // 1. Optional unsupported-hardware & missing-dependency plugins decline gracefully;
    //    supported capabilities and failure diagnostics remain queryable from JS.
    const okRun = Bun.spawnSync([
      hostBin,
      "--plugin",
      supportedSo,
      "--optional-plugin",
      unsupportedHwSo,
      "--optional-plugin",
      missingDepSo,
      "--eval",
      `
        const c = __partsAndPatternsHost.capabilities;
        console.log(JSON.stringify({
          hasRt: c.has("ray-tracing"),
          hasDlss: c.has("upscaling.dlss"),
          rt: c.inspect("ray-tracing"),
          dlss: c.inspect("upscaling.dlss"),
          missing: c.inspect("nonexistent"),
          runtime: c.runtime()
        }));
      `
    ], { stdout: "pipe", stderr: "pipe" });

    expect(okRun.exitCode).toBe(0);
    const out = JSON.parse(okRun.stdout.toString("utf8").trim().split("\n").pop()!);
    expect(out.hasRt).toBe(true);
    expect(out.hasDlss).toBe(false);
    expect(out.rt).toMatchObject({ name: "ray-tracing", supported: true, detail: "linux" });
    expect(out.dlss).toEqual({
      name: "upscaling.dlss",
      supported: false,
      reason: "unsupported-gpu",
      detail: "Requires NVIDIA RTX GPU"
    });
    expect(out.missing).toBeNull();
    expect(out.runtime.os).toBe("linux");

    // 2. Required plugin with unsupported hardware fails startup with actionable error.
    const reqHwFail = Bun.spawnSync([
      hostBin,
      "--plugin",
      unsupportedHwSo,
      "--eval",
      "console.log('should not run');"
    ], { stdout: "pipe", stderr: "pipe" });
    expect(reqHwFail.exitCode).not.toBe(0);
    expect(reqHwFail.stderr.toString("utf8")).toContain("unsupported-hardware");

    // 3. Required plugin with missing dependency fails startup with actionable error.
    const reqDepFail = Bun.spawnSync([
      hostBin,
      "--plugin",
      missingDepSo,
      "--eval",
      "console.log('should not run');"
    ], { stdout: "pipe", stderr: "pipe" });
    expect(reqDepFail.exitCode).not.toBe(0);
    expect(reqDepFail.stderr.toString("utf8")).toContain("missing dependency");
  });
});
