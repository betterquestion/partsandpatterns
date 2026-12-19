import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createGame } from "partsandpatterns/app";
import { AssetFeature } from "partsandpatterns/assets";
import type { CapabilityStatus, RuntimeCapabilityInfo } from "partsandpatterns/platform";
import { Camera3D, camera3D, HeadlessRenderBackend, RenderBackendResource, RenderFeature, TAA } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
import { exportGame } from "../../core/src/cli/export-game.ts";
import { resolveUpscalingPlugins } from "../../core/src/cli/helpers.ts";
import { assertNativeHostBuilt } from "../../core/src/native/index.ts";
import {
  computeInternalResolution,
  getQualityRenderScale,
  isUpscalingQuality,
  UPSCALING_QUALITIES,
  Upscaler,
  Upscaling,
  UpscalingFeature,
  UpscalingManager,
  type UpscalingCapabilitySource
} from "../src/index.ts";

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

function createMockCapabilities(
  runtimeInfo: Partial<RuntimeCapabilityInfo> = {},
  reports: Record<string, CapabilityStatus> = {}
): UpscalingCapabilitySource {
  const rt: RuntimeCapabilityInfo = {
    os: runtimeInfo.os ?? "linux",
    arch: runtimeInfo.arch ?? "x64",
    gpuBackend: runtimeInfo.gpuBackend ?? "vulkan",
    gpuDevice: runtimeInfo.gpuDevice ?? "Intel(R) Graphics (ADL-N)",
    gpuDriver: runtimeInfo.gpuDriver ?? "Mesa 26.2.5",
    shaderFormats: runtimeInfo.shaderFormats ?? 1,
    fp16: runtimeInfo.fp16 ?? true
  };
  return {
    has(name: string): boolean {
      return reports[name]?.supported === true;
    },
    inspect(name: string): CapabilityStatus {
      return reports[name] ?? { supported: false, reason: "not-registered" };
    },
    runtime(): RuntimeCapabilityInfo {
      return rt;
    }
  };
}

describe("quality presets", () => {
  test("provides consistent scale ratios and internal resolutions", () => {
    expect(UPSCALING_QUALITIES).toEqual([
      "native",
      "quality",
      "balanced",
      "performance",
      "ultra-performance"
    ]);
    expect(getQualityRenderScale("native")).toBe(1);
    expect(getQualityRenderScale("quality")).toBeCloseTo(1 / 1.5, 6);
    expect(getQualityRenderScale("balanced")).toBeCloseTo(1 / 1.7, 6);
    expect(getQualityRenderScale("performance")).toBe(0.5);
    expect(getQualityRenderScale("ultra-performance")).toBeCloseTo(1 / 3, 6);

    expect(computeInternalResolution(1920, 1080, "quality")).toEqual({
      width: 1280,
      height: 720,
      scale: 1 / 1.5
    });
    expect(computeInternalResolution(1280, 720, "performance")).toEqual({
      width: 640,
      height: 360,
      scale: 0.5
    });
    expect(isUpscalingQuality("balanced")).toBe(true);
    expect(isUpscalingQuality("bogus")).toBe(false);
  });
});

describe("UpscalingManager detection and selection", () => {
  test("detects portable providers on Linux Intel GPU and reports structured diagnostics for reserved providers", () => {
    const caps = createMockCapabilities();
    const manager = new UpscalingManager({ capabilities: caps });

    expect(manager.available()).toEqual(["taau", "fsr1", "bilinear"]);
    expect(manager.active()).toBe("taau");
    expect(manager.method()).toBe("auto");
    expect(manager.quality()).toBe("quality");

    expect(manager.inspect("dlss")).toMatchObject({
      id: "dlss",
      implemented: false,
      supported: false,
      available: false,
      reason: "unsupported-gpu"
    });
    expect(manager.inspect("metalfx")).toMatchObject({
      id: "metalfx",
      implemented: false,
      supported: false,
      available: false,
      reason: "unsupported-os"
    });
    expect(manager.inspect("fsr")).toMatchObject({
      id: "fsr",
      implemented: false,
      supported: false,
      available: false,
      reason: "not-implemented"
    });
    expect(manager.inspect("xess")).toMatchObject({
      id: "xess",
      implemented: false,
      supported: false,
      available: false,
      reason: "not-implemented"
    });
    expect(manager.inspect("taau")).toMatchObject({
      id: "taau",
      portable: true,
      implemented: true,
      supported: true,
      available: true
    });
    expect(manager.inspect("taau").detail).toContain("FP16");
  });

  test("automatically selects a supported native provider when reported by Capabilities", () => {
    const caps = createMockCapabilities(
      { gpuDevice: "NVIDIA GeForce RTX 4070" },
      {
        "upscaling.dlss": { supported: true, detail: "DLSS 3.7" },
        "upscaling.fsr": { supported: true, detail: "FSR 3.1" },
        "upscaling.xess": { supported: false, reason: "missing-dependency", detail: "libxess missing" }
      }
    );
    const manager = new UpscalingManager({ capabilities: caps });

    expect(manager.available()).toEqual(["dlss", "fsr", "taau", "fsr1", "bilinear"]);
    expect(manager.active()).toBe("dlss");
    expect(manager.inspect("dlss")).toMatchObject({
      implemented: true,
      supported: true,
      available: true,
      detail: "DLSS 3.7"
    });
    expect(manager.inspect("xess")).toMatchObject({
      implemented: true,
      supported: false,
      available: false,
      reason: "missing-dependency",
      detail: "libxess missing"
    });

    expect(manager.set("fsr")).toBe("fsr");
    expect(manager.active()).toBe("fsr");
    expect(manager.set("auto")).toBe("dlss");
    expect(manager.active()).toBe("dlss");
  });

  test("allows enumerating, overriding, and validating provider selection", () => {
    const manager = new UpscalingManager({ capabilities: createMockCapabilities() });

    expect(manager.set("fsr1")).toBe("fsr1");
    expect(manager.active()).toBe("fsr1");
    expect(manager.method()).toBe("fsr1");

    expect(manager.set("bilinear")).toBe("bilinear");
    expect(manager.active()).toBe("bilinear");

    expect(manager.trySet("dlss")).toBe(false);
    expect(manager.active()).toBe("bilinear");

    expect(() => manager.set("dlss")).toThrow(/not available.*Available providers: taau, fsr1, bilinear/);
    expect(() => manager.setQuality("invalid" as never)).toThrow(/Unknown upscaling quality preset/);

    manager.setQuality("performance");
    expect(manager.quality()).toBe("performance");
  });
});

describe("UpscalingFeature ECS integration", () => {
  test("adapts render packets independently and resets to fixed presets", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .use(new UpscalingFeature({ capabilities: createMockCapabilities() }));
    const camera = game.world.spawn(...camera3D(), Upscaler({
      method: "fsr1",
      quality: "native",
      dynamicResolution: { minScale: 0.6, maxScale: 0.8 }
    }));
    const other = game.world.spawn(...camera3D(), Upscaler({
      method: "bilinear",
      quality: "quality",
      dynamicResolution: { targetFps: 30 }
    }));
    game.start();

    function frames(count: number, fps: number) {
      for(let i = 0; i < count; i++) game.frame(1 / fps);
      return backend.lastPacket!.cameras.find(cam => cam.entity === camera)!.renderScale;
    }

    frames(1, 2);
    expect(frames(11, 60)).toBeCloseTo(0.8);
    expect(frames(24, 58)).toBeCloseTo(0.8);
    const otherScale = game.world.get(other, Camera3D)!.renderScale;
    expect(otherScale).toBeGreaterThan(2 / 3);
    expect(frames(12, 30)).toBeCloseTo(0.75);
    expect(frames(60, 30)).toBeCloseTo(0.6);
    expect(game.world.get(other, Camera3D)!.renderScale).toBe(otherScale);
    expect(frames(72, 90)).toBeCloseTo(0.8);

    const settings = game.world.get(camera, Upscaler)!;
    settings.quality = "performance";
    expect(frames(1, 60)).toBeCloseTo(0.6);
    settings.dynamicResolution = null;
    expect(frames(1, 60)).toBe(0.5);
    settings.dynamicResolution = {};
    expect(frames(12, 120)).toBeCloseTo(0.55);
    settings.enabled = false;
    expect(frames(1, 120)).toBe(1);
    settings.enabled = true;
    expect(frames(1, 120)).toBe(0.5);
  });

  test("applies resolved provider settings to Camera3D and manages TAA lifecycle", () => {
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, new HeadlessRenderBackend())
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .use(new UpscalingFeature({
        capabilities: createMockCapabilities(),
        quality: "quality"
      }));

    const camEntity = game.world.spawn(
      ...camera3D(),
      Upscaler({ sharpness: 0.35, reset: 1 })
    );

    game.start();
    game.frame(1 / 60);

    const upscaling = game.world.requireResource(Upscaling);
    expect(upscaling.active()).toBe("taau");

    const cam = game.world.get(camEntity, Camera3D)!;
    expect(cam.renderScale).toBeCloseTo(1 / 1.5, 5);
    expect(cam.upscaling).toBe("bilinear");
    const taa = game.world.get(camEntity, TAA);
    expect(taa).toBeDefined();
    expect(taa!.sharpness).toBeCloseTo(0.35, 5);
    expect(taa!.reset).toBe(1);

    // Switch globally to FSR 1 -> removes managed TAA and sets Camera3D.upscaling = "fsr1"
    upscaling.set("fsr1");
    upscaling.setQuality("performance");
    game.frame(1 / 60);
    expect(cam.renderScale).toBeCloseTo(0.5, 5);
    expect(cam.upscaling).toBe("fsr1");
    expect(game.world.has(camEntity, TAA)).toBe(false);

    // Per-camera unavailable method ("dlss") falls back gracefully without crashing
    const upscaler = game.world.get(camEntity, Upscaler)!;
    upscaler.method = "dlss";
    upscaler.quality = "balanced";
    game.frame(1 / 60);
    expect(cam.renderScale).toBeCloseTo(1 / 1.7, 5);
    expect(cam.upscaling).toBe("bilinear");
    expect(game.world.has(camEntity, TAA)).toBe(true);

    // Disabling Upscaler restores native scale and removes managed TAA
    upscaler.enabled = false;
    game.frame(1 / 60);
    expect(cam.renderScale).toBe(1);
    expect(cam.upscaling).toBe("bilinear");
    expect(game.world.has(camEntity, TAA)).toBe(false);
  });
});

describe("export configuration filtering (upscaling.include)", () => {
  test("bundles only enabled, target-applicable native upscaling providers", () => {
    const root = makeTempDir("pp-upscaling-export-");
    const pkgDir = join(root, "node_modules", "@partsandpatterns", "upscaling");
    mkdirSync(join(pkgDir, "native", "linux-x64", "dlss"), { recursive: true });
    mkdirSync(join(pkgDir, "native", "linux-x64", "fsr"), { recursive: true });
    mkdirSync(join(pkgDir, "native", "windows-x64", "dlss"), { recursive: true });

    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
      name: "@partsandpatterns/upscaling",
      version: "0.0.0",
      partsAndPatterns: {
        upscalingProviders: {
          dlss: { optional: true, redistributable: true },
          fsr: { optional: true, redistributable: true },
          xess: { optional: true, redistributable: true },
          metalfx: { optional: true, redistributable: true }
        }
      }
    }));
    writeFileSync(join(pkgDir, "native", "linux-x64", "dlss", "libpp_dlss.so"), "dlss-plugin");
    writeFileSync(join(pkgDir, "native", "linux-x64", "dlss", "libnvidia_ngx_dlss.so.1"), "dlss-sdk");
    writeFileSync(join(pkgDir, "native", "linux-x64", "fsr", "libpp_fsr.so"), "fsr-plugin");
    writeFileSync(join(pkgDir, "native", "windows-x64", "dlss", "pp_dlss.dll"), "win-dlss");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "upscaling-test-game" }));

    // Default includes all applicable redistributable providers for linux-x64
    const allLinux = resolveUpscalingPlugins(root, undefined, "linux-x64");
    expect(allLinux.map(p => p.spec)).toEqual([
      "@partsandpatterns/upscaling:dlss",
      "@partsandpatterns/upscaling:fsr"
    ]);
    expect(allLinux[0]!.optional).toBe(true);
    expect(allLinux[0]!.dependencies).toEqual([
      join(pkgDir, "native", "linux-x64", "dlss", "libnvidia_ngx_dlss.so.1")
    ]);

    // Restricted include bundles only FSR
    const fsrOnly = resolveUpscalingPlugins(root, { include: ["fsr"] }, "linux-x64");
    expect(fsrOnly.map(p => p.spec)).toEqual(["@partsandpatterns/upscaling:fsr"]);

    // Portable-only include resolves zero native plugins
    expect(resolveUpscalingPlugins(root, { include: ["taau", "fsr1"] }, "linux-x64")).toEqual([]);

    // Unknown provider throws actionable error
    expect(() => resolveUpscalingPlugins(root, { include: ["bogus"] }, "linux-x64"))
      .toThrow(/Unknown upscaling provider "bogus"/);

    // Verify exportGame writes only the included provider into dist/plugins
    const assets = join(root, "assets");
    const staging = join(root, "staging");
    mkdirSync(assets, { recursive: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(assets, "a.txt"), "ok");
    const bundle = join(staging, "game.js");
    writeFileSync(bundle, "console.log('ok');");

    exportGame({
      root,
      staging,
      assets,
      bundle,
      plugins: fsrOnly,
      title: "UpscalingExportTest",
      width: 640,
      height: 480,
      vsync: true,
      fps: 0,
      build: { name: "upscaling-export-test" }
    });

    const exported = readdirSync(join(root, "dist", "plugins")).sort();
    expect(exported).toEqual(["plugin-0.so"]);
    expect(existsSync(join(root, "dist", "plugins", "libnvidia_ngx_dlss.so.1"))).toBe(false);
  });
});

describe("native host capability integration", () => {
  const cc = process.platform === "linux" ? (Bun.which("cc") ?? Bun.which("gcc") ?? Bun.which("clang")) : null;

  test.skipIf(!cc)("detects native upscaling capability and declines unsupported providers without failing startup", () => {
    const dir = makeTempDir("pp-upscaling-native-");
    const hostBin = assertNativeHostBuilt();

    function compile(name: string, src: string): string {
      const cPath = join(dir, `${name}.c`);
      const soPath = join(dir, `lib${name}.so`);
      writeFileSync(cPath, src);
      const res = Bun.spawnSync(
        [cc!, "-shared", "-fPIC", "-I", NATIVE_INCLUDE, "-I", NATIVE_GEN, cPath, "-o", soPath],
        { stdout: "pipe", stderr: "pipe" }
      );
      if(res.exitCode !== 0) {
        throw new Error(`Failed to compile ${name}:\n${res.stderr.toString("utf8")}`);
      }
      return soPath;
    }

    const fsrStub = compile("test_fsr", `
      #include "parts_and_patterns_plugin_abi.h"
      int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
        api->report_capability("upscaling.fsr", 1, NULL, "Test FSR provider");
        return PARTS_AND_PATTERNS_PLUGIN_OK;
      }
    `);

    const dlssUnsupported = compile("test_dlss", `
      #include "parts_and_patterns_plugin_abi.h"
      int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
        api->report_capability("upscaling.dlss", 0, "unsupported-gpu", "Requires NVIDIA RTX GPU");
        return PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_HARDWARE;
      }
    `);

    const run = Bun.spawnSync([
      hostBin,
      "--optional-plugin",
      dlssUnsupported,
      "--optional-plugin",
      fsrStub,
      "--eval",
      `
        const c = __partsAndPatternsHost.capabilities;
        console.log(JSON.stringify({
          fsr: c.inspect("upscaling.fsr"),
          dlss: c.inspect("upscaling.dlss"),
          rt: c.runtime()
        }));
      `
    ], { stdout: "pipe", stderr: "pipe" });

    expect(run.exitCode).toBe(0);
    const data = JSON.parse(run.stdout.toString("utf8").trim().split("\n").pop()!) as {
      fsr: CapabilityStatus | null,
      dlss: CapabilityStatus | null,
      rt: RuntimeCapabilityInfo
    };

    const manager = new UpscalingManager({
      capabilities: createMockCapabilities(data.rt, {
        ...(data.fsr ? { "upscaling.fsr": data.fsr } : {}),
        ...(data.dlss ? { "upscaling.dlss": data.dlss } : {})
      })
    });

    expect(manager.available()).toEqual(["fsr", "taau", "fsr1", "bilinear"]);
    expect(manager.active()).toBe("fsr");
    expect(manager.inspect("dlss")).toMatchObject({
      supported: false,
      available: false,
      reason: "unsupported-gpu",
      detail: "Requires NVIDIA RTX GPU"
    });
  });
});
