import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNativeHostBuilt, resolveNativeHostArtifact } from "../src/native/index.ts";

describe("monorepo foundation & quickjs-ng host", () => {
  it("resolves and runs the built @partsandpatterns/native quickjs-ng host artifact", () => {
    expect(isNativeHostBuilt()).toBe(true);

    const artifact = resolveNativeHostArtifact();
    expect(artifact.manifest).not.toBeNull();
    expect(artifact.manifest?.name).toBe("partsandpatterns-host");
    expect(artifact.manifest?.platform).toBe(process.platform);
    expect(artifact.manifest?.arch).toBe(process.arch);

    const proc = Bun.spawnSync([artifact.path, "--info"], {
      stdout: "pipe",
      stderr: "pipe"
    });

    expect(proc.exitCode).toBe(0);
    const info = JSON.parse(proc.stdout.toString("utf8")) as {
      version: string,
      abiVersion: number,
      jsRuntime: string,
      sdlVersion: string
    };
    expect(info.version).toBe("0.2.0");
    expect(info.abiVersion).toBe(1);
    expect(info.jsRuntime).toBe("quickjs-ng");
    expect(info.sdlVersion).toMatch(/^3\.2\./);
  });

  it("runs a real SDL3 window + frame loop (--app) with mountNativeApp and worker-thread async fs under SDL_VIDEODRIVER=dummy", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-sdl3-app-"));

    try {
      const assetsDir = join(tmp, "assets");
      const entryTs = join(tmp, "app.ts");
      const bundleJs = join(tmp, "app.bundle.js");

      Bun.spawnSync(["mkdir", "-p", assetsDir]);
      writeFileSync(join(assetsDir, "hello.txt"), "from-sdl3-worker-thread", "utf8");

      const coreSrc = join(import.meta.dir, "..", "src");
      writeFileSync(
        entryTs,
        `
import { createGame, mountNativeApp, Update, system } from "${join(coreSrc, "app", "index.ts")}";
import { AssetFeature, Assets, AssetServer, TextAsset } from "${join(coreSrc, "assets", "index.ts")}";
import { InputFeature } from "${join(coreSrc, "input", "index.ts")}";
import { getNativeHostGlobal } from "${join(coreSrc, "platform", "index.ts")}";

let frames = 0;
let loadedText = "";
let handle = 0;

const game = createGame({ mode: "release" })
  .use(AssetFeature)
  .use(InputFeature)
  .addSystem(Update, system({ assets: AssetServer, texts: Assets(TextAsset) }, ({ assets, texts }) => {
    if(frames === 0) {
      handle = assets.load(TextAsset, "hello.txt");
    }
    frames++;
    const val = texts.get(handle);
    if(val) loadedText = val;
  }));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  const host = getNativeHostGlobal();
  console.log(JSON.stringify({
    frames,
    loadedText,
    sdlVersion: host.sdlVersion,
    windowSize: host.getWindowSize()
  }));
};
`,
        "utf8"
      );

      const buildRes = await Bun.build({
        entrypoints: [entryTs],
        outdir: tmp,
        naming: "app.bundle.js",
        target: "browser",
        format: "iife"
      });
      expect(buildRes.success).toBe(true);

      const runProc = Bun.spawnSync(
        [artifact.path, "--assets", assetsDir, "--width", "800", "--height", "600", "--frames", "10", "--app", bundleJs],
        {
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
        }
      );

      if(runProc.exitCode !== 0) {
        throw new Error(`SDL3 app mode failed:\n${runProc.stderr.toString("utf8")}`);
      }

      const out = JSON.parse(runProc.stdout.toString("utf8").trim()) as {
        frames: number,
        loadedText: string,
        sdlVersion: string,
        windowSize: { width: number, height: number }
      };
      expect(out.frames).toBe(10);
      expect(out.loadedText).toBe("from-sdl3-worker-thread");
      expect(out.sdlVersion).toMatch(/^3\.2\./);
      expect(out.windowSize).toEqual({ width: 800, height: 600 });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("executes a bundled partsandpatterns ECS + Transform + Assets game inside quickjs-ng with zero-copy buffer handoff and sandboxed fs", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-qjs-"));

    try {
      const assetsDir = join(tmp, "assets");
      const saveDir = join(tmp, "save");
      const entryTs = join(tmp, "game.ts");
      const bundleJs = join(tmp, "game.bundle.js");

      Bun.spawnSync(["mkdir", "-p", assetsDir, saveDir]);
      writeFileSync(join(assetsDir, "config.json"), JSON.stringify({ speed: 5 }), "utf8");

      const coreSrc = join(import.meta.dir, "..", "src");
      writeFileSync(
        entryTs,
        `
import { createGame, Startup, Update, system } from "${join(coreSrc, "app", "index.ts")}";
import { Component, mut, query } from "${join(coreSrc, "ecs", "index.ts")}";
import { AssetFeature, AssetServer, JsonAsset } from "${join(coreSrc, "assets", "index.ts")}";
import { Transform, GlobalTransform, TransformFeature } from "${join(coreSrc, "transform", "index.ts")}";
import { getNativeHostGlobal, PlatformResource } from "${join(coreSrc, "platform", "capabilities.ts").replace("capabilities.ts", "index.ts")}";

const Mover = Component.Tag("Mover");

async function main() {
  const game = createGame({ mode: "release" })
    .use(AssetFeature)
    .use(TransformFeature)
    .addSystem(Startup, system({ assets: AssetServer }, ({ assets }) => {
      assets.load(JsonAsset, "config.json");
    }))
    .addSystem(Update, system({ movers: query({ t: mut(Transform) }).where(Mover) }, ({ movers }) => {
      for(const [, { t }] of movers) {
        Transform.translate(t, 2, 3, 4);
      }
    }))
    .start();

  const e = game.world.spawn(Mover, Transform.fromXYZ(1, 1, 1));
  game.frame(1 / 60);
  await Promise.resolve();
  game.frame(1 / 60);

  const worldMat = game.world.get(e, GlobalTransform).matrix.toMat4();
  const host = getNativeHostGlobal();
  const sum = host.sumFloat32Buffer(worldMat.data);

  const plat = game.world.requireResource(PlatformResource);
  await plat.fs.writeSaveText("state.txt", "saved-ok");
  const readBack = await plat.fs.readSaveText("state.txt");
  const cfgText = await plat.fs.readAssetText("config.json");

  console.log(JSON.stringify({
    runtime: host.jsRuntime,
    abiVersion: host.abiVersion,
    posX: worldMat.data[12],
    posY: worldMat.data[13],
    posZ: worldMat.data[14],
    matSum: sum,
    readBack,
    speed: JSON.parse(cfgText).speed
  }));
}

main();
`,
        "utf8"
      );

      const buildRes = await Bun.build({
        entrypoints: [entryTs],
        outdir: tmp,
        naming: "game.bundle.js",
        target: "browser",
        format: "iife"
      });
      expect(buildRes.success).toBe(true);

      const runProc = Bun.spawnSync(
        [artifact.path, "--assets", assetsDir, "--save-dir", saveDir, "--run", bundleJs],
        { stdout: "pipe", stderr: "pipe" }
      );

      if(runProc.exitCode !== 0) {
        throw new Error(`quickjs-ng host failed:\n${runProc.stderr.toString("utf8")}`);
      }

      const out = JSON.parse(runProc.stdout.toString("utf8").trim()) as {
        runtime: string,
        abiVersion: number,
        posX: number,
        posY: number,
        posZ: number,
        matSum: number,
        readBack: string,
        speed: number
      };

      expect(out.runtime).toBe("quickjs-ng");
      expect(out.abiVersion).toBe(1);
      // Started at (1,1,1), translated by (2,3,4) twice -> (5, 7, 9)
      expect(out.posX).toBe(5);
      expect(out.posY).toBe(7);
      expect(out.posZ).toBe(9);
      // Identity diagonal (4) + translation (5+7+9 = 21) = 25
      expect(out.matSum).toBe(25);
      expect(out.readBack).toBe("saved-ok");
      expect(out.speed).toBe(5);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("loads a real .glb binary via cgltf with sub-asset path (#Mesh0) inside quickjs-ng", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-glb-"));

    try {
      const assetsDir = join(tmp, "assets");
      const entryTs = join(tmp, "glb-test.ts");
      const bundleJs = join(tmp, "glb-test.bundle.js");
      Bun.spawnSync(["mkdir", "-p", assetsDir]);

      // Build a minimal valid GLB 2.0 binary with 1 triangle (3 vertices, 3 indices)
      const binPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const binIdx = new Uint16Array([0, 1, 2]);
      const binBytes = new Uint8Array(44); // 36 bytes pos + 6 bytes idx + 2 pad = 44 (4-byte aligned)
      binBytes.set(new Uint8Array(binPos.buffer), 0);
      binBytes.set(new Uint8Array(binIdx.buffer), 36);

      const gltfJson = JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ byteLength: 42 }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
          { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 }
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }
        ],
        meshes: [{ name: "Triangle", primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }]
      });
      const jsonRaw = new TextEncoder().encode(gltfJson);
      const jsonPaddedLen = (jsonRaw.length + 3) & ~3;
      const jsonChunk = new Uint8Array(jsonPaddedLen);
      jsonChunk.fill(0x20); // space padding per GLB spec
      jsonChunk.set(jsonRaw);

      const totalLen = 12 + 8 + jsonPaddedLen + 8 + binBytes.length;
      const glb = new Uint8Array(totalLen);
      const dv = new DataView(glb.buffer);
      dv.setUint32(0, 0x46546c67, true); // "glTF"
      dv.setUint32(4, 2, true);
      dv.setUint32(8, totalLen, true);
      dv.setUint32(12, jsonPaddedLen, true);
      dv.setUint32(16, 0x4e4f534a, true); // "JSON"
      glb.set(jsonChunk, 20);
      const binOffset = 20 + jsonPaddedLen;
      dv.setUint32(binOffset, binBytes.length, true);
      dv.setUint32(binOffset + 4, 0x004e4942, true); // "BIN\0"
      glb.set(binBytes, binOffset + 8);

      writeFileSync(join(assetsDir, "tri.glb"), glb);

      const coreSrc = join(import.meta.dir, "..", "src");
      writeFileSync(
        entryTs,
        `
import { createGame, mountNativeApp, Startup, system, Update } from "${join(coreSrc, "app", "index.ts")}";
import { AssetFeature, Assets, AssetServer } from "${join(coreSrc, "assets", "index.ts")}";
import { Mesh, RenderFeature } from "${join(coreSrc, "render", "index.ts")}";
import { TransformFeature } from "${join(coreSrc, "transform", "index.ts")}";

let meshHandle = 0;
let result = null;

const game = createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(RenderFeature)
  .addSystem(Startup, system({ assets: AssetServer }, ({ assets }) => {
    meshHandle = assets.load(Mesh, "tri.glb#Mesh0");
  }))
  .addSystem(Update, system({ meshes: Assets(Mesh) }, ({ meshes }) => {
    const m = meshes.get(meshHandle);
    if(m && !result) {
      result = { vertexCount: m.vertexCount, indexCount: m.indexCount, maxX: m.bounds.max.x };
    }
  }));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  if(!result) throw new Error("GLB mesh failed to load");
  console.log(JSON.stringify(result));
};
`,
        "utf8"
      );

      const buildRes = await Bun.build({
        entrypoints: [entryTs],
        outdir: tmp,
        naming: "glb-test.bundle.js",
        target: "browser",
        format: "iife"
      });
      expect(buildRes.success).toBe(true);

      const proc = Bun.spawnSync(
        [artifact.path, "--assets", assetsDir, "--frames", "15", "--app", bundleJs],
        {
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
        }
      );
      if(proc.exitCode !== 0) {
        throw new Error(`GLB host test failed:\n${proc.stderr.toString("utf8")}`);
      }
      const out = JSON.parse(proc.stdout.toString("utf8").trim()) as {
        vertexCount: number,
        indexCount: number,
        maxX: number
      };
      expect(out.vertexCount).toBe(3);
      expect(out.indexCount).toBe(3);
      expect(out.maxX).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
