import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";

import { resolveNativePluginPath } from "../src/cli/helpers.ts";

test("installed games launch without tooling, read packed assets, isolate saves and detect corruption", () => {
  const dir = mkdtempSync(join(tmpdir(), "export-"));
  const project = join(dir, "project");
  const assets = join(project, "assets");
  const output = join(project, "dist");
  const install = join(dir, "installed game");
  const cli = resolve(import.meta.dir, "../src/cli/index.ts");
  const app = resolve(import.meta.dir, "../src/app/index.ts");
  const plugin = resolveNativePluginPath(resolve(import.meta.dir, "../../../examples/platformer-2d"), "@partsandpatterns/physics-2d");
  const exe = process.platform === "win32" ? "Probe.exe" : "Probe";
  function build() {
    return spawnSync(process.execPath, [cli, "build", "--summary"], { cwd: project, encoding: "utf8" });
  }
  function launch() {
    return spawnSync(join(install, exe), ["--frames", "15"], {
      cwd: dir,
      encoding: "utf8",
      timeout: 10000,
      env: {
        ...process.env,
        SDL_VIDEODRIVER: "dummy",
        SDL_AUDIODRIVER: "dummy",
        XDG_DATA_HOME: join(dir, "saves"),
        PATH: ""
      }
    });
  }
  try {
    mkdirSync(join(project, "src"), { recursive: true });
    mkdirSync(join(assets, "music"), { recursive: true });
    writeFileSync(join(assets, "music", "sound"), "x".repeat(1024));
    writeFileSync(join(assets, "value"), new Uint8Array([42]));
    writeFileSync(join(project, "partsandpatterns.config.ts"), `
      export default { plugins: [${JSON.stringify(plugin)}], build: { name: "Probe", assets: {
        packs: { music: ["music/**"] }, compression: "deflate"
      } } };
    `);
    writeFileSync(join(project, "src/main.ts"), `
      import { createGame } from ${JSON.stringify(app)};
      console.log("physics-" + globalThis.__partsAndPatternsHost.addons.has("physics2d"));
      const fs = globalThis.__partsAndPatternsHost.fs;
      fs.writeSaveBytes("value", new Uint8Array([7]));
      console.log(JSON.stringify([fs.readSaveBytes("value")[0], fs.readAssetBytes("value")[0],
        fs.readAssetText("music/sound").length, fs.assetExists("value"), fs.assetExists("loose")]));
      fs.readAssetBytesAsync("music/sound").then(bytes => console.log("worker-" + bytes.length));
      export default createGame();
    `);
    expect(build().status).toBe(0);
    const initial = readFileSync(join(output, exe));
    expect(build().status).toBe(0);
    expect(initial.equals(readFileSync(join(output, exe)))).toBe(true);
    writeFileSync(join(output, "keep"), "untouched");
    expect(build().status).not.toBe(0);
    expect(readFileSync(join(output, "keep"), "utf8")).toBe("untouched");
    rmSync(join(output, "keep"));
    renameSync(output, install);
    rmSync(project, { recursive: true });
    writeFileSync(join(dir, "loose"), "loose");
    const result = launch();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("[7,42,1024,true,false]");
    expect(result.stdout).toContain("worker-1024");
    expect(result.stdout).toContain("physics-true");
    const library = join(install, "plugins", "plugin-0" + extname(plugin));
    renameSync(library, library + ".missing");
    expect(launch().status).not.toBe(0);
    renameSync(library + ".missing", library);
    expect(result.stdout).toContain("\"frames\":15");
    const pack = join(install, "data", "game-000.pak");
    const bytes = readFileSync(pack);
    bytes[0] = 90;
    writeFileSync(pack, bytes);
    expect(launch().stderr).toContain("corrupt asset");
    writeFileSync(pack, bytes.subarray(0, 10));
    expect(launch().status).not.toBe(0);
    rmSync(pack);
    expect(launch().stderr).toContain("game-000.pak");
    initial[initial.length - 1] = 0;
    writeFileSync(join(install, exe), initial);
    expect(launch().stderr).toContain("checksum mismatch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
