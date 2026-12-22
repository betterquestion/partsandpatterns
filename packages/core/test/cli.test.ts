import { describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { API } from "typescript/async";
import {
  CliUsageError,
  createAssetSignalWriter,
  createBootstrapSource,
  createSerializedRebuildQueue,
  parseArgs,
  resolveNativePluginPath,
  validatePositiveInt,
  writeFileAtomic
} from "../src/cli/helpers.ts";
import { assertNativeHostBuilt } from "../src/native/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const CLI_ENTRY = resolve(REPO_ROOT, "packages", "core", "src", "cli", "index.ts");
const CORE_INDEX = resolve(REPO_ROOT, "packages", "core", "src", "index.ts");

function makeTempWorkspace(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function listRunTempDirs(tmpRoot: string): string[] {
  if(!existsSync(tmpRoot)) return [];
  return readdirSync(tmpRoot).filter(name => name.startsWith("partsandpatterns-run-"));
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

async function waitForOutput(
  getOutput: () => string,
  predicate: (out: string) => boolean,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while(Date.now() < deadline) {
    if(predicate(getOutput())) return true;
    await sleep(30);
  }
  return predicate(getOutput());
}

describe("CLI argument and path helpers", () => {
  it("reports missing flag values instead of falling through to Unknown argument", () => {
    const valueFlags = [
      "--root",
      "--entry",
      "--assets",
      "--save-dir",
      "--title",
      "--width",
      "--height",
      "--screenshot",
      "--frames",
      "--max-fps",
      "--plugin"
    ];
    for(const flag of valueFlags) {
      expect(() => parseArgs(["run", flag])).toThrow(CliUsageError);
      expect(() => parseArgs(["run", flag])).toThrow(`Missing value for ${flag}`);
    }
  });

  it("resolves screenshots from the invocation directory and rejects build capture", () => {
    const result = parseArgs(["dev", "--root", "demo", "--screenshot", "frame test.png"]);
    expect(result.help || result.args.screenshot).toBe(resolve("frame test.png"));
    expect(() => parseArgs(["build", "--screenshot", "frame.png"])).toThrow(/run or dev/);
  });

  it("parses and validates --target for build commands only", () => {
    expect(() => parseArgs(["run", "--target", "all"])).toThrow(CliUsageError);
    expect(() => parseArgs(["dev", "--target", "windows-x64"])).toThrow(CliUsageError);
    expect(() => parseArgs(["build", "--target"])).toThrow("Missing value for --target");
    expect(() => parseArgs(["build", "--target", "bogus"])).toThrow("Invalid value for --target");
    expect(() => parseArgs(["build", "--target", ""])).toThrow("Invalid value for --target");

    const win = parseArgs(["build", "--target", "Windows-X64"]);
    expect(win.help).toBe(false);
    if(!win.help) {
      expect(win.args.command).toBe("build");
      expect(win.args.target).toBe("windows-x64");
    }

    const all = parseArgs(["build", "--target", "all"]);
    expect(all.help).toBe(false);
    if(!all.help) {
      expect(all.args.target).toBe("all");
    }
  });

  it("rejects non-numeric, negative, zero, and non-integer numeric CLI flags", () => {
    const badCases: Array<[string, string]> = [
      ["--width", "abc"],
      ["--width", "-5"],
      ["--width", "0"],
      ["--width", "12.5"],
      ["--height", ""],
      ["--height", "-10"],
      ["--frames", "0"],
      ["--frames", "NaN"],
      ["--max-fps", "Infinity"],
      ["--max-fps", "-60"]
    ];
    for(const [flag, badVal] of badCases) {
      expect(() => parseArgs(["run", flag, badVal])).toThrow(CliUsageError);
      expect(() => parseArgs(["run", flag, badVal])).toThrow(`Invalid value for ${flag}`);
    }

    expect(() => validatePositiveInt(0, "width")).toThrow(CliUsageError);
    expect(() => validatePositiveInt(-10, "height")).toThrow(CliUsageError);
    expect(() => validatePositiveInt(Number.NaN, "width")).toThrow(CliUsageError);
    expect(() => validatePositiveInt(12.5, "height")).toThrow(CliUsageError);
    expect(validatePositiveInt(1280, "width")).toBe(1280);

    const ok = parseArgs([
      "dev",
      "--width",
      "800",
      "--height",
      "600",
      "--frames",
      "10",
      "--max-fps",
      "60",
      "--no-vsync",
      "--summary"
    ]);
    expect(ok.help).toBe(false);
    if(!ok.help) {
      expect(ok.args.command).toBe("dev");
      expect(ok.args.watch).toBe(true);
      expect(ok.args.width).toBe(800);
      expect(ok.args.height).toBe(600);
      expect(ok.args.frames).toBe(10);
      expect(ok.args.maxFps).toBe(60);
      expect(ok.args.vsync).toBe(false);
      expect(ok.args.printSummary).toBe(true);
    }
  });

  it("treats Windows drive and UNC paths as filesystem paths in resolveNativePluginPath", () => {
    expect(resolveNativePluginPath("/project", "C:\\plugins\\physics.dll")).toBe("C:\\plugins\\physics.dll");
    expect(resolveNativePluginPath("/project", "D:/plugins/physics.dll")).toBe("D:/plugins/physics.dll");
    expect(resolveNativePluginPath("/project", "\\\\server\\share\\plugin.dll")).toBe("\\\\server\\share\\plugin.dll");
    expect(resolveNativePluginPath("/project", "/opt/plugins/libfoo.so")).toBe("/opt/plugins/libfoo.so");
    expect(resolveNativePluginPath("/project", "./libfoo.so")).toBe(resolve("/project", "./libfoo.so"));
  });

  it("safely quotes Windows backslashes, quotes, and newlines in generated bootstrap source", async () => {
    const evilEntry = "src\\sub\\\"evil\"\n+process.exit(99)+//.ts";
    const src = createBootstrapSource({
      entryAbs: "/tmp/project/src/main.ts",
      entryRel: evilEntry,
      appImport: "partsandpatterns/app",
      diagImport: "partsandpatterns/diagnostics",
      renderImport: "partsandpatterns/render",
      printSummary: true
    });
    const api = new API();
    try {
      const result = await api.transpileModule(src, {
        fileName: "bootstrap.ts",
        reportDiagnostics: true
      });
      expect(result.diagnostics ?? []).toEqual([]);
    } finally {
      await api.close();
    }
    expect(src).toContain(JSON.stringify(
      `Invalid partsandpatterns entrypoint (${evilEntry}): module must default-export a Game instance created with createGame().`
    ));
  });
});

describe("CLI entrypoint loading", () => {
  const nodeBin = Bun.which("node");
  const env = { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" };

  function runCli(runtime: string, entrySource: string[], cliArgs: string[]) {
    const root = makeTempWorkspace("partsandpatterns-entry-");
    try {
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src/main.ts"), entrySource.join("\n"), "utf8");
      return spawnSync(runtime, [CLI_ENTRY, ...cliArgs, "--root", root], { env, encoding: "utf8", timeout: 15000 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it.skipIf(!nodeBin)("runs a project under Node.js (runtime-agnostic CLI)", () => {
    const result = runCli(nodeBin!, [
      "import { Component, createGame, Startup, system } from " + JSON.stringify(CORE_INDEX) + ";",
      "const Marker = Component.Tag(\"Marker\");",
      "const game = createGame();",
      "game.addSystem(Startup, system({}, () => { game.world.spawn(Marker); }));",
      "export default game;"
    ], ["--frames", "5", "--summary"]);

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ entry: "src/main.ts", frames: 5, entities: 1 });
  }, 20000);

  it("runs a project in dev mode with the exported schedule subpath", () => {
    const result = runCli(process.execPath, [
      "import { createGame, system } from \"partsandpatterns/app\";",
      "import * as Schedule from \"partsandpatterns/app/schedule\";",
      "import { Component } from \"partsandpatterns/ecs\";",
      "const Marker = Component.Tag(\"Marker\");",
      "const game = createGame();",
      "game.addSystem(Schedule.Startup, system({}, () => { game.world.spawn(Marker); }));",
      "export default game;"
    ], ["dev", "--frames", "3", "--summary"]);

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ frames: 3, entities: 1 });
  }, 20000);

  it("fails with a clear error when the entrypoint does not default-export a Game", () => {
    const result = runCli(process.execPath, ["export const notDefault = 42;", ""], ["--frames", "1"]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("must default-export a Game instance");
  }, 20000);
});

describe("serialized atomic rebuilds and lossless asset signal writer", () => {
  it("serializes overlapping rebuilds, coalesces bursts, writes atomically, and recovers from errors", async () => {
    const dir = makeTempWorkspace("partsandpatterns-queue-test-");
    try {
      const target = join(dir, "reload.bundle.js");
      let active = 0;
      let maxActive = 0;
      let buildCount = 0;
      const errors: unknown[] = [];

      const queue = createSerializedRebuildQueue({
        targetPath: target,
        debounceMs: 15,
        runBuild: async tempOut => {
          active++;
          maxActive = Math.max(maxActive, active);
          const id = ++buildCount;
          try {
            // Make build 1 slower than build 2 so an unserialized runner would overwrite build 2
            await sleep(id === 1 ? 70 : 15);
            if(id === 2) {
              writeFileSync(tempOut, "// partial invalid output", "utf8");
              throw new Error("simulated compile failure");
            }
            writeFileSync(tempOut, `// build-${id}`, "utf8");
          } finally {
            active--;
          }
        },
        onError: err => {
          errors.push(err);
        }
      });

      // Trigger build 1 immediately, then burst multiple schedules while build 1 is running
      queue.triggerNow();
      await sleep(10);
      queue.triggerNow();
      queue.triggerNow();
      queue.triggerNow();
      await queue.waitForIdle();

      expect(maxActive).toBe(1);
      // Build 1 ran, burst coalesced into build 2 (which failed), target still holds build 1!
      expect(buildCount).toBe(2);
      expect(errors.length).toBe(1);
      expect(readFileSync(target, "utf8")).toBe("// build-1");
      expect(readdirSync(dir).filter(f => f.includes(".tmp"))).toEqual([]);

      // Subsequent build 3 succeeds and atomically updates target
      queue.schedule();
      await sleep(30);
      await queue.waitForIdle();
      expect(buildCount).toBe(3);
      expect(readFileSync(target, "utf8")).toBe("// build-3");
      expect(readdirSync(dir).filter(f => f.includes(".tmp"))).toEqual([]);

      await queue.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes lossless monotonically sequenced asset notifications atomically", () => {
    const dir = makeTempWorkspace("partsandpatterns-asset-signal-test-");
    try {
      const signalPath = join(dir, "asset.signal");
      const writer = createAssetSignalWriter(signalPath);

      expect(writer.notify("textures\\hero.png")).toBe(1);
      expect(writer.notify("sounds/jump.wav")).toBe(2);
      expect(writer.notify("config/v1..bak.json")).toBe(3);
      expect(writer.notify("../escape.txt")).toBeNull();
      expect(writer.notify("a/../escape.txt")).toBeNull();
      expect(writer.notify("bad\npath.txt")).toBeNull();
      expect(writer.count).toBe(3);

      const content = readFileSync(signalPath, "utf8");
      expect(content).toBe("1\ttextures/hero.png\n2\tsounds/jump.wav\n3\tconfig/v1..bak.json\n");
      expect(readdirSync(dir).filter(f => f.includes(".tmp"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("real CLI and native host lifecycle integration", () => {
  it("maps QuickJS failures to user TypeScript even after identity wrapping", () => {
    const root = makeTempWorkspace("pp-traces-");
    try {
      mkdirSync(join(root, "src"));
      const env = { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" };
      for(const command of ["run", "dev"]) {
        const mod = command === "run" ? CORE_INDEX : "partsandpatterns";
        const entry = [
          "import { createGame, Component, Update, system } from " + JSON.stringify(mod) + ";",
          "const Marker = Component.Tag(\"Marker\");",
          "function broken() {",
          "  throw new Error(\"mapped failure\");",
          "}",
          "export default createGame().addSystem(Update, system({}, broken));"
        ];
        writeFileSync(join(root, "src/main.ts"), entry.join("\n"));
        const result = spawnSync(process.execPath, [CLI_ENTRY, command, "--root", root, "--frames", "2"], {
          env,
          encoding: "utf8",
          timeout: 8000
        });
        expect(result.stderr).toContain("mapped failure");
        expect(result.stderr.replaceAll("\\", "/")).toContain("at broken (src/main.ts:4:13)");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);

  it("cleans up temp dirs on normal run, compile failure, and SIGTERM", async () => {
    const root = makeTempWorkspace("partsandpatterns-cli-int-");
    const localTmp = join(root, "tmp");
    const srcDir = join(root, "src");
    mkdirSync(localTmp, { recursive: true });
    mkdirSync(srcDir, { recursive: true });

    const env = {
      ...process.env,
      TMPDIR: localTmp,
      TEMP: localTmp,
      TMP: localTmp,
      SDL_VIDEODRIVER: "dummy",
      SDL_AUDIODRIVER: "dummy"
    };

    try {
      // 1. Normal run with --frames 3 --summary
      writeFileSync(
        join(srcDir, "main.ts"),
        `import { createGame, system, Update } from ${JSON.stringify(CORE_INDEX)};
export default createGame({ mode: "dev" }).addSystem(Update, system({}, () => {}).named("noop"));
`,
        "utf8"
      );

      const runOk = spawnSync(
        process.execPath,
        [CLI_ENTRY, "run", "--root", root, "--frames", "3", "--summary"],
        { env, encoding: "utf8" }
      );
      expect(runOk.status).toBe(0);
      expect(runOk.stdout).toContain("\"frames\":3");
      expect(listRunTempDirs(localTmp)).toEqual([]);

      // 2. Compile failure still cleans up temp dir
      writeFileSync(join(srcDir, "main.ts"), "export default const broken = (((;\n", "utf8");
      const runFail = spawnSync(
        process.execPath,
        [CLI_ENTRY, "run", "--root", root, "--frames", "2"],
        { env, encoding: "utf8" }
      );
      expect(runFail.status).toBe(1);
      expect(listRunTempDirs(localTmp)).toEqual([]);

      // 3. SIGTERM during active run cleans up temp dir and exits cleanly
      writeFileSync(
        join(srcDir, "main.ts"),
        `import { createGame, system, Update } from ${JSON.stringify(CORE_INDEX)};
let printed = false;
export default createGame({ mode: "dev" }).addSystem(Update, system({}, () => {
  if(!printed) {
    printed = true;
    console.log("READY_FOR_SIGTERM");
  }
}).named("ready"));
`,
        "utf8"
      );

      const proc = spawn(
        process.execPath,
        [CLI_ENTRY, "run", "--root", root, "--max-fps", "60"],
        { env, stdio: ["ignore", "pipe", "pipe"] }
      );
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", chunk => { stdout += String(chunk); });
      proc.stderr.on("data", chunk => { stderr += String(chunk); });

      const ready = await waitForOutput(() => stdout, out => out.includes("READY_FOR_SIGTERM"), 8000);
      expect(ready).toBe(true);
      expect(listRunTempDirs(localTmp).length).toBe(1);

      proc.kill("SIGTERM");
      const exitCode = await new Promise<number | null>(r => proc.on("exit", code => r(code)));
      expect(exitCode).not.toBeNull();
      expect(stderr).not.toContain("Unhandled");
      expect(listRunTempDirs(localTmp)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);

  it("re-reads replaced onFrame/onShutdown callbacks and delivers lossless asset bursts in native host", async () => {
    const dir = makeTempWorkspace("partsandpatterns-host-live-");
    try {
      const hostBin = assertNativeHostBuilt();
      const appPath = join(dir, "app.js");
      const reloadPath = join(dir, "reload.bundle.js");
      const signalPath = join(dir, "asset.signal");

      writeFileSync(
        appPath,
        `
let tick = 0;
globalThis.__partsAndPatternsApp = {
  onFrame() {
    tick++;
    if(tick === 1) console.log("HOST_INITIAL_FRAME");
  },
  onShutdown() {
    console.log("HOST_OLD_SHUTDOWN");
  },
  onAssetChanged(p) {
    console.log("ASSET:" + p);
  }
};
`,
        "utf8"
      );

      const proc = spawn(
        hostBin,
        [
          "--app",
          appPath,
          "--reload-bundle",
          reloadPath,
          "--asset-signal",
          signalPath,
          "--max-fps",
          "60"
        ],
        {
          env: {
            ...process.env,
            SDL_VIDEODRIVER: "dummy",
            SDL_AUDIODRIVER: "dummy"
          },
          stdio: ["ignore", "pipe", "pipe"]
        }
      );

      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", chunk => { stdout += String(chunk); });
      proc.stderr.on("data", chunk => { stderr += String(chunk); });

      expect(await waitForOutput(() => stdout, out => out.includes("HOST_INITIAL_FRAME"), 5000)).toBe(true);

      // Atomically write reload bundle that replaces both onFrame and onShutdown on __partsAndPatternsApp
      writeFileAtomic(
        reloadPath,
        `
let newFrameLogged = false;
globalThis.__partsAndPatternsApp.onFrame = function() {
  if(!newFrameLogged) {
    newFrameLogged = true;
    console.log("HOST_REPLACED_FRAME");
  }
};
globalThis.__partsAndPatternsApp.onShutdown = function() {
  console.log("HOST_REPLACED_SHUTDOWN");
};
`
      );

      expect(await waitForOutput(() => stdout, out => out.includes("HOST_REPLACED_FRAME"), 5000)).toBe(true);

      // Send a burst of 3 sequenced asset notifications in rapid succession
      const writer = createAssetSignalWriter(signalPath);
      writer.notify("textures/a.png");
      writer.notify("textures/b.png");
      writer.notify("audio/c.wav");

      expect(
        await waitForOutput(
          () => stdout,
          out => (
            out.includes("ASSET:textures/a.png") &&
            out.includes("ASSET:textures/b.png") &&
            out.includes("ASSET:audio/c.wav")
          ),
          5000
        )
      ).toBe(true);

      // Request clean shutdown via SIGTERM (SDL translates SIGTERM -> SDL_EVENT_QUIT -> onShutdown)
      proc.kill("SIGTERM");
      const code = await new Promise<number | null>(r => proc.on("exit", c => r(c)));
      expect(code).toBe(0);
      expect(stderr).toBe("");
      expect(stdout).toContain("HOST_REPLACED_SHUTDOWN");
      expect(stdout).not.toContain("HOST_OLD_SHUTDOWN");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("handles real dev watch mode hot-reload bursts, compile failures, asset updates, and SIGTERM cleanup", async () => {
    const root = makeTempWorkspace("partsandpatterns-dev-live-");
    const localTmp = join(root, "tmp");
    const srcDir = join(root, "src");
    const assetsDir = join(root, "assets");
    mkdirSync(localTmp, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });

    const env = {
      ...process.env,
      TMPDIR: localTmp,
      TEMP: localTmp,
      TMP: localTmp,
      SDL_VIDEODRIVER: "dummy",
      SDL_AUDIODRIVER: "dummy"
    };

    try {
      function makeEntry(tag: string): string {
        return `import { createGame, system, Update } from "partsandpatterns";
let seen = false;
globalThis.__partsAndPatternsAssetReloadHandler = p => {
  console.log("DEV_ASSET:" + p);
};
export default createGame({ mode: "dev" }).addSystem(
  Update,
  system({}, () => {
    if(!seen) {
      seen = true;
      console.log(${JSON.stringify(`DEV_TICK:${tag}`)});
    }
  })
);
`;
      }
      writeFileSync(join(srcDir, "main.ts"), makeEntry("v1"), "utf8");
      writeFileSync(join(assetsDir, "a.txt"), "a1", "utf8");

      const proc = spawn(
        process.execPath,
        [CLI_ENTRY, "dev", "--root", root, "--max-fps", "60"],
        { env, stdio: ["ignore", "pipe", "pipe"] }
      );
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", chunk => { stdout += String(chunk); });
      proc.stderr.on("data", chunk => { stderr += String(chunk); });

      expect(await waitForOutput(() => stdout, out => out.includes("DEV_TICK:v1"), 10000)).toBe(true);
      expect(listRunTempDirs(localTmp).length).toBe(1);

      // Burst of rapid source edits: v2 -> broken syntax -> v3
      writeFileSync(join(srcDir, "main.ts"), makeEntry("v2"), "utf8");
      await sleep(15);
      writeFileSync(join(srcDir, "main.ts"), "export default (((syntax error", "utf8");
      expect(await waitForOutput(() => stderr, out => out.includes("[partsandpatterns:hot-reload] Rebuild failed:"), 10000)).toBe(true);
      writeFileSync(join(srcDir, "main.ts"), makeEntry("v3"), "utf8");

      expect(await waitForOutput(() => stdout, out => out.includes("DEV_TICK:v3"), 10000)).toBe(true);

      // Asset change burst
      writeFileSync(join(assetsDir, "a.txt"), "a2", "utf8");
      writeFileSync(join(assetsDir, "b.txt"), "b1", "utf8");

      expect(
        await waitForOutput(
          () => stdout,
          out => out.includes("DEV_ASSET:a.txt") && out.includes("DEV_ASSET:b.txt"),
          10000
        )
      ).toBe(true);

      writeFileSync(join(srcDir, "main.ts"), "\n\nfunction explode() { throw Error(42); }\nexplode();\n" + makeEntry("bad"));
      expect(await waitForOutput(
        () => stderr,
        out => /at explode \(src[\\/]main.ts:3:/.test(out),
        10000
      )).toBe(true);

      // Clean shutdown via SIGTERM
      proc.kill("SIGTERM");
      const exitCode = await new Promise<number | null>(r => proc.on("exit", c => r(c)));
      expect(exitCode).not.toBeNull();
      expect(listRunTempDirs(localTmp)).toEqual([]);
      // Ensure compile error was logged cleanly without crashing the dev server
      expect(stderr).toContain("[partsandpatterns:hot-reload] Rebuild failed:");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
});

it.skipIf(process.env.PP_TEST_VULKAN !== "1")("captures the final window frame and reports write failures", () => {
  const root = makeTempWorkspace("pp-capture-");
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/main.ts"), [
      "import { createGame, DefaultFeatures, Startup, Update, system } from " + JSON.stringify(CORE_INDEX) + ";",
      "import { Camera3D, camera3D } from " + JSON.stringify(join(REPO_ROOT, "packages/core/src/render/index.ts")) + ";",
      "const game = createGame().use(DefaultFeatures);",
      "let frame = 0, camera;",
      "game.addSystem(Startup, system({}, () => { camera = game.world.spawn(camera3D()); }));",
      "game.addSystem(Update, system({}, () => { game.world.get(camera, Camera3D).clearColor.set(++frame === 1 ? 1 : 0, 0, 1); }));",
      "export default game;"
    ].join("\n"));
    function capture(frames: number, name: string) {
      return spawnSync(process.execPath, [
        CLI_ENTRY,
        "run",
        "--root",
        root,
        "--width",
        "161",
        "--height",
        "97",
        "--frames",
        String(frames),
        "--screenshot",
        join(root, name)
      ], { encoding: "utf8", timeout: 15000 });
    }
    function image(frames: number) {
      const result = capture(frames, "frame.png");
      expect(result.status, result.stderr).toBe(0);
      const png = readFileSync(join(root, "frame.png"));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect(png.readUInt32BE(16)).toBe(161);
      expect(png.readUInt32BE(20)).toBe(97);
      return png;
    }
    const first = image(1);
    const second = image(2);
    expect(second).not.toEqual(first);
    expect(image(3)).toEqual(second);
    const failed = capture(1, "missing/frame.png");
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("Cannot save screenshot");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

function motionCaptures(name: string, check: (capture: (frame: number) => Buffer) => void) {
  const root = makeTempWorkspace("pp-motion-");
  const fixture = join(import.meta.dir, "fixtures", name, "src/main.ts");
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/main.ts"), "export { default } from " + JSON.stringify(fixture) + ";");
    function capture(frames: number) {
      const file = join(root, frames + ".png");
      const result = spawnSync(process.execPath, [
        CLI_ENTRY,
        "run",
        "--root",
        root,
        "--width",
        "161",
        "--height",
        "97",
        "--frames",
        String(frames),
        "--screenshot",
        file
      ], { encoding: "utf8", timeout: 15000 });
      expect(result.status, result.stderr).toBe(0);
      return readFileSync(file);
    }
    check(capture);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.skipIf(process.env.PP_TEST_VULKAN !== "1")("captures rigid motion and skinning independently of jitter and resets on cuts", () => {
  motionCaptures("motion", capture => {
    // Same final pose and jitter phase. Only the preceding transforms differ.
    const invalid = capture(1);
    const still = capture(2);
    const right = capture(4);
    expect(still.equals(invalid)).toBe(false);
    expect(right.equals(still)).toBe(false);
    expect(capture(6).equals(right)).toBe(true);
    expect(capture(8).equals(right)).toBe(false);
    expect(capture(9).equals(invalid)).toBe(true);
    expect(capture(11).equals(invalid)).toBe(true);
    // Moving both joints must match rigid motion. Moving just the upper
    // joint must produce a gradient instead of a uniform velocity.
    expect(capture(12).equals(right)).toBe(true);
    const bend = capture(14);
    for(const uniform of [still, right, invalid]) expect(bend.equals(uniform)).toBe(false);
    expect(capture(16).equals(still)).toBe(true);
  });
}, 60000);

it.skipIf(process.env.PP_TEST_VULKAN !== "1")("captures custom motion and visible reactive coverage", () => {
  motionCaptures("custom-motion", capture => {
    const invalid = capture(1);
    const still = capture(2);
    const rigid = capture(4);
    expect(still.equals(invalid)).toBe(false);
    expect(rigid.equals(still)).toBe(false);
    expect(capture(6).equals(still)).toBe(true);
    expect(capture(8).equals(rigid)).toBe(true);
    expect(capture(9).equals(invalid)).toBe(true);
    expect(capture(10).equals(invalid)).toBe(true); // Occluded glass
    const half = capture(12);
    expect(half.equals(still)).toBe(true); // Half coverage and zero velocity are both mid-gray.
    expect(capture(14).equals(half)).toBe(true); // Additive
    expect(capture(16).equals(half)).toBe(true); // Custom alpha
    const overlap = capture(18);
    const full = capture(20);
    for(const other of [invalid, half, full]) expect(overlap.equals(other)).toBe(false);
    expect(capture(22).equals(full)).toBe(true); // Explicit standard and custom masks
    expect(capture(26).equals(still)).toBe(false); // Glass attenuates background motion confidence.
  });
}, 60000);

it.skipIf(process.env.PP_TEST_VULKAN !== "1")("resolves TAA history and restarts after a cut or removal", () => {
  motionCaptures("taa", capture => {
    const first = capture(1);
    expect(capture(5).equals(first)).toBe(false);
    expect(capture(7).equals(first)).toBe(true);
    expect(capture(9).equals(first)).toBe(false);
    expect(capture(10).equals(first)).toBe(true);
  });
}, 60000);
