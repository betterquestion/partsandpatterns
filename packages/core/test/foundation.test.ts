import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNativeHostBuilt, resolveNativeHostArtifact } from "../src/native/index.ts";

describe("monorepo foundation & quickjs-ng host", () => {
  it("resolves and runs the built @sdl-ts/native quickjs-ng host artifact", () => {
    expect(isNativeHostBuilt()).toBe(true);

    const artifact = resolveNativeHostArtifact();
    expect(artifact.manifest).not.toBeNull();
    expect(artifact.manifest?.name).toBe("sdl-ts-host");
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
      jsRuntime: string
    };
    expect(info.version).toBe("0.2.0");
    expect(info.abiVersion).toBe(1);
    expect(info.jsRuntime).toBe("quickjs-ng");
  });

  it("executes a bundled sdl-ts ECS + Transform + Assets game inside quickjs-ng with zero-copy buffer handoff and sandboxed fs", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "sdl-ts-qjs-"));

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
import { AssetPlugin, AssetServer, JsonAsset } from "${join(coreSrc, "assets", "index.ts")}";
import { Transform, GlobalTransform, TransformPlugin } from "${join(coreSrc, "transform", "index.ts")}";
import { getNativeHostGlobal, PlatformResource } from "${join(coreSrc, "platform", "capabilities.ts").replace("capabilities.ts", "index.ts")}";

const Mover = Component.Tag("Mover");

async function main() {
  const game = createGame({ mode: "release" })
    .use(AssetPlugin)
    .use(TransformPlugin)
    .addSystem(Startup, system({ assets: AssetServer }, ({ assets }) => {
      assets.load(JsonAsset, "config.json");
    }))
    .addSystem(Update, system({ movers: query({ t: mut(Transform) }).where(Mover) }, ({ movers }) => {
      for(const [, { t }] of movers) {
        t.translate(2, 3, 4);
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
});
