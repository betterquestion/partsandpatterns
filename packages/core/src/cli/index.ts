#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { assertNativeHostBuilt } from "../native/index.ts";
import type { PartsAndPatternsConfig } from "./config.ts";
import {
  createDevEsbuildPlugins,
  createDevRuntimePreamble,
  createSharedModulesRegistration,
  readDevRuntimeModules
} from "./dev-hot-reload.ts";

const CLI_DIR = dirname(fileURLToPath(import.meta.url));

interface CliArgs {
  readonly command: "run" | "dev" | "build",
  readonly rootDir: string,
  readonly entry?: string,
  readonly assetsDir?: string,
  readonly saveDir?: string,
  readonly title?: string,
  readonly width?: number,
  readonly height?: number,
  readonly frames?: number,
  readonly vsync: boolean,
  readonly maxFps?: number,
  readonly plugins: string[],
  readonly printSummary: boolean,
  readonly watch: boolean
}

function printHelp(): void {
  console.log("Usage: partsandpatterns [run|dev|build] [options]");
  console.log("");
  console.log("Options:");
  console.log("  --root <dir>       Project root directory (default: cwd)");
  console.log("  --entry <file>     Entrypoint file default-exporting a Game (default: src/main.ts)");
  console.log("  --assets <dir>     Assets directory (default: assets)");
  console.log("  --save-dir <dir>   Save-data directory (default: .partsandpatterns-save)");
  console.log("  --title <title>    Window title");
  console.log("  --width <px>       Window width (default: 1280)");
  console.log("  --height <px>      Window height (default: 720)");
  console.log("  --frames <n>       Exit after N frames (useful for headless/CI runs)");
  console.log("  --no-vsync         Disable swapchain VSync (use immediate/mailbox present mode)");
  console.log("  --max-fps <n>      Explicit frame rate cap (deadline-based wait)");
  console.log("  --plugin <path>    Load a native plugin shared library (repeatable)");
  console.log("  --watch            Watch src/ and assets/ for live hot-reload (enabled by `partsandpatterns dev`)");
  console.log("  --summary          Print JSON diagnostics summary on shutdown");
  console.log("  -h, --help         Show this help");
}

function parseArgs(argv: readonly string[]): CliArgs {
  let command: "run" | "dev" | "build" = "run";
  let rootDir = process.cwd();
  let entry: string | undefined;
  let assetsDir: string | undefined;
  let saveDir: string | undefined;
  let title: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let frames: number | undefined;
  let vsync = true;
  let maxFps: number | undefined;
  let printSummary = false;
  let watchMode = false;
  const plugins: string[] = [];

  let i = 0;
  if(argv[0] === "run") {
    command = "run";
    i = 1;
  } else if(argv[0] === "dev") {
    command = "dev";
    watchMode = true;
    i = 1;
  } else if(argv[0] === "build") {
    command = "build";
    i = 1;
  }

  for(; i < argv.length; i++) {
    const arg = argv[i]!;
    if(arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else if(arg === "--root" && i + 1 < argv.length) {
      rootDir = resolve(argv[++i]!);
    } else if(arg === "--entry" && i + 1 < argv.length) {
      entry = argv[++i]!;
    } else if(arg === "--assets" && i + 1 < argv.length) {
      assetsDir = argv[++i]!;
    } else if(arg === "--save-dir" && i + 1 < argv.length) {
      saveDir = argv[++i]!;
    } else if(arg === "--title" && i + 1 < argv.length) {
      title = argv[++i]!;
    } else if(arg === "--width" && i + 1 < argv.length) {
      width = Number(argv[++i]!);
    } else if(arg === "--height" && i + 1 < argv.length) {
      height = Number(argv[++i]!);
    } else if(arg === "--frames" && i + 1 < argv.length) {
      frames = Number(argv[++i]!);
    } else if(arg === "--no-vsync") {
      vsync = false;
    } else if(arg === "--max-fps" && i + 1 < argv.length) {
      maxFps = Number(argv[++i]!);
    } else if(arg === "--plugin" && i + 1 < argv.length) {
      plugins.push(argv[++i]!);
    } else if(arg === "--watch") {
      watchMode = true;
    } else if(arg === "--summary") {
      printSummary = true;
    } else {
      console.error(`[partsandpatterns] Unknown argument: ${arg}`);
      printHelp();
      process.exit(1);
    }
  }

  return {
    command,
    rootDir,
    entry,
    assetsDir,
    saveDir,
    title,
    width,
    height,
    frames,
    vsync,
    maxFps,
    plugins,
    printSummary,
    watch: watchMode
  };
}

function resolveNativePluginPath(rootDir: string, spec: string): string {
  const direct = resolve(rootDir, spec);
  if(spec.startsWith(".") || spec.startsWith("/") || existsSync(direct)) {
    return direct;
  }

  const req = createRequire(join(rootDir, "package.json"));
  let pkgJsonPath: string | null = null;
  try {
    pkgJsonPath = req.resolve(`${spec}/package.json`);
  } catch {
    try {
      let dir = dirname(req.resolve(spec));
      while(true) {
        const candidate = join(dir, "package.json");
        if(existsSync(candidate)) {
          pkgJsonPath = candidate;
          break;
        }
        const parent = dirname(dir);
        if(parent === dir) break;
        dir = parent;
      }
    } catch {
      pkgJsonPath = null;
    }
  }
  if(!pkgJsonPath) {
    throw new Error(`[partsandpatterns] Could not resolve native plugin "${spec}" as a file or package from ${rootDir}`);
  }

  const pkgDir = dirname(pkgJsonPath);
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    partsAndPatterns?: { nativePlugin?: string | Record<string, string> }
  };
  const entry = pkg.partsAndPatterns?.nativePlugin;
  let relLib: string | undefined;
  if(typeof entry === "string") {
    relLib = entry;
  } else if(entry && typeof entry === "object") {
    relLib = entry[process.platform];
  }
  if(!relLib) {
    throw new Error(
      `[partsandpatterns] Package "${spec}" does not declare "partsAndPatterns.nativePlugin" for platform "${process.platform}" in package.json`
    );
  }
  const resolved = resolve(pkgDir, relLib);
  if(!existsSync(resolved)) {
    throw new Error(
      `[partsandpatterns] Native plugin binary for "${spec}" not found at ${resolved}. Build the package's native target first.`
    );
  }
  return resolved;
}

async function loadProjectConfig(rootDir: string): Promise<PartsAndPatternsConfig> {
  const candidates = ["partsandpatterns.config.ts", "partsandpatterns.config.js"];
  for(const filename of candidates) {
    const full = join(rootDir, filename);
    if(!existsSync(full)) continue;

    // Bundle config with esbuild so TypeScript configs load on all Node and Bun versions
    const tempDir = join(tmpdir(), `partsandpatterns-cfg-${process.pid}-${Date.now()}`);
    mkdirSync(tempDir, { recursive: true });
    const outFile = join(tempDir, "config.mjs");
    try {
      await esbuild({
        entryPoints: [full],
        bundle: true,
        platform: "node",
        format: "esm",
        target: "es2022",
        outfile: outFile,
        logLevel: "silent"
      });
      const mod = await import(pathToFileURL(outFile).href) as { default?: PartsAndPatternsConfig };
      if(!mod.default || typeof mod.default !== "object") {
        throw new Error(`Config file "${full}" must default-export a PartsAndPatternsConfig object (use defineConfig({...})).`);
      }
      return mod.default;
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
  return {};
}

function readPackageName(rootDir: string): string | undefined {
  const pkgPath = join(rootDir, "package.json");
  if(!existsSync(pkgPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string };
    return parsed.name;
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = await loadProjectConfig(args.rootDir);

  const entryRel = args.entry ?? config.entry ?? "src/main.ts";
  const entryAbs = resolve(args.rootDir, entryRel);
  if(!existsSync(entryAbs)) {
    console.error(`[partsandpatterns] Entrypoint not found: ${entryAbs}`);
    console.error(`[partsandpatterns] Create "${entryRel}" with \`export default createGame()...\` or set \`entry\` in partsandpatterns.config.ts.`);
    process.exit(1);
  }

  const title = args.title ?? config.title ?? readPackageName(args.rootDir) ?? "partsandpatterns";
  const width = args.width ?? config.width ?? 1280;
  const height = args.height ?? config.height ?? 720;
  const assetsDir = resolve(args.rootDir, args.assetsDir ?? config.assetsDir ?? "assets");
  const saveDir = resolve(args.rootDir, args.saveDir ?? config.saveDir ?? ".partsandpatterns-save");
  const plugins = [...(config.plugins ?? []), ...args.plugins];

  const coreSrcDir = resolve(CLI_DIR, "..");
  const appModulePath = resolve(coreSrcDir, "app", "index.ts");
  const diagModulePath = resolve(coreSrcDir, "diagnostics", "index.ts");
  const renderModulePath = resolve(coreSrcDir, "render", "index.ts");

  const outDir = args.command === "build"
    ? join(args.rootDir, "dist")
    : join(tmpdir(), `partsandpatterns-run-${process.pid}-${Date.now()}`);
  mkdirSync(outDir, { recursive: true });

  const appImport = args.watch ? "partsandpatterns/app" : appModulePath;
  const diagImport = args.watch ? "partsandpatterns/diagnostics" : diagModulePath;
  const renderImport = args.watch ? "partsandpatterns/render" : renderModulePath;

  const bootstrapSource = `import * as entryModule from ${JSON.stringify(entryAbs)};
import { mountNativeApp } from ${JSON.stringify(appImport)};
import { Diagnostics } from ${JSON.stringify(diagImport)};
import { RenderBackendResource } from ${JSON.stringify(renderImport)};

const game = entryModule.default;
if(!game || typeof game !== "object" || typeof game.start !== "function" || typeof game.frame !== "function") {
  throw new Error(
    "Invalid partsandpatterns entrypoint (${entryRel}): module must default-export a Game instance created with createGame()."
  );
}

const hooks = mountNativeApp(game);
${args.printSummary ? `
const origShutdown = hooks.onShutdown;
let framesRun = 0;
const origFrame = hooks.onFrame;
hooks.onFrame = (dt, events) => {
  framesRun++;
  origFrame(dt, events);
};
hooks.onShutdown = () => {
  const active = hooks.getActiveGame();
  const diag = active.world.getResource(Diagnostics);
  const backend = active.world.getResource(RenderBackendResource);
  origShutdown();
  console.log(JSON.stringify({
    entry: ${JSON.stringify(entryRel)},
    backend: backend ? backend.name : "none",
    frames: framesRun,
    entities: diag ? diag.entityCount : active.world.entityCount,
    drawCalls: diag ? diag.drawCalls : 0,
    triangles: diag ? diag.triangles : 0
  }));
};
` : ""}
`;

  const bootstrapFile = join(outDir, "__partsandpatterns_bootstrap.ts");
  const bundleName = args.command === "build" ? "game.js" : "game.bundle.js";
  const bundlePath = join(outDir, bundleName);

  writeFileSync(bootstrapFile, bootstrapSource, "utf8");

  try {
    const devModules = args.watch ? readDevRuntimeModules(resolve(coreSrcDir, "..")) : null;
    try {
      if(devModules) {
        // Build shared engine runtime once, then compile user code against it so
        // initial and reloaded bundles share identical module references & codegen.
        const devRuntimeFile = join(outDir, "__partsandpatterns_dev_runtime.ts");
        const devRuntimeOut = join(outDir, "__partsandpatterns_dev_runtime.js");
        const userEntryOut = join(outDir, "__partsandpatterns_user_entry.js");
        writeFileSync(
          devRuntimeFile,
          `${createDevRuntimePreamble()}\n${createSharedModulesRegistration(devModules)}`,
          "utf8"
        );
        await esbuild({
          entryPoints: [devRuntimeFile],
          bundle: true,
          platform: "browser",
          format: "iife",
          target: "es2022",
          outfile: devRuntimeOut,
          absWorkingDir: args.rootDir
        });
        await esbuild({
          entryPoints: [bootstrapFile],
          bundle: true,
          platform: "browser",
          format: "iife",
          target: "es2022",
          outfile: userEntryOut,
          absWorkingDir: args.rootDir,
          plugins: createDevEsbuildPlugins(args.rootDir, coreSrcDir, devModules)
        });
        writeFileSync(
          bundlePath,
          `${readFileSync(devRuntimeOut, "utf8")}\n${readFileSync(userEntryOut, "utf8")}`,
          "utf8"
        );
      } else {
        await esbuild({
          entryPoints: [bootstrapFile],
          bundle: true,
          platform: "browser",
          format: "iife",
          target: "es2022",
          outfile: bundlePath,
          absWorkingDir: args.rootDir
        });
      }
    } catch (err) {
      console.error("[partsandpatterns] Failed to compile TypeScript entrypoint:", err);
      process.exit(1);
    }

    if(args.command === "build") {
      rmSync(bootstrapFile, { force: true });
      console.log(`[partsandpatterns] Built ${bundlePath}`);
      return;
    }

    const hostBin = assertNativeHostBuilt();
    const hostArgs = [
      "--title",
      title,
      "--width",
      String(width),
      "--height",
      String(height),
      "--assets",
      assetsDir,
      "--save-dir",
      saveDir,
      "--app",
      bundlePath
    ];

    if(args.frames !== undefined && Number.isFinite(args.frames) && args.frames > 0) {
      hostArgs.push("--frames", String(args.frames));
    }
    if(!args.vsync) {
      hostArgs.push("--no-vsync");
    }
    if(args.maxFps !== undefined && Number.isFinite(args.maxFps) && args.maxFps > 0) {
      hostArgs.push("--max-fps", String(args.maxFps));
    }
    for(const plugin of plugins) {
      hostArgs.push("--plugin", resolveNativePluginPath(args.rootDir, plugin));
    }

    if(!devModules) {
      const proc = spawnSync(hostBin, hostArgs, {
        cwd: args.rootDir,
        stdio: "inherit"
      });
      process.exit(proc.status ?? 1);
    }

    // Dev watch mode: watch src/ and assets/ and push live hot-reloads to the running host
    const reloadResetFlag = join(outDir, "__partsandpatterns_reload_reset.ts");
    const reloadBootstrap = join(outDir, "__partsandpatterns_reload.ts");
    const reloadBundle = join(outDir, "reload.bundle.js");
    const assetSignal = join(outDir, "asset.signal");
    writeFileSync(
      reloadResetFlag,
      "if(globalThis.__partsandpatternsDevRegistry) { globalThis.__partsandpatternsDevRegistry.needsFullReset = false; }\n",
      "utf8"
    );
    writeFileSync(
      reloadBootstrap,
      `import "./__partsandpatterns_reload_reset.ts";
import * as nextEntry from ${JSON.stringify(entryAbs)};
const nextGame = nextEntry.default;
if(nextGame && globalThis.__partsAndPatternsApp && typeof globalThis.__partsAndPatternsApp.onHotReload === "function") {
  const forceReset = Boolean(globalThis.__partsandpatternsDevRegistry && globalThis.__partsandpatternsDevRegistry.needsFullReset);
  const res = globalThis.__partsAndPatternsApp.onHotReload(nextGame, { forceReset });
  if(res.mode === "full-reset") {
    console.log("[partsandpatterns:hot-reload] Structural change detected — reset World (cancelled " + res.cancelledFibers + " fiber(s))");
  } else {
    console.log("[partsandpatterns:hot-reload] Swapped " + res.swappedSystems + " system(s), cancelled " + res.cancelledFibers + " fiber(s)");
  }
}
`,
      "utf8"
    );
    hostArgs.push("--reload-bundle", reloadBundle, "--asset-signal", assetSignal);

    const watchers: FSWatcher[] = [];
    let rebuildTimer: ReturnType<typeof setTimeout> | null = null;
    const srcDir = dirname(entryAbs);
    if(existsSync(srcDir)) {
      watchers.push(
        watch(srcDir, { recursive: true }, () => {
          if(rebuildTimer) clearTimeout(rebuildTimer);
          rebuildTimer = setTimeout(() => {
            void esbuild({
              entryPoints: [reloadBootstrap],
              bundle: true,
              platform: "browser",
              format: "iife",
              target: "es2022",
              outfile: reloadBundle,
              absWorkingDir: args.rootDir,
              logLevel: "silent",
              plugins: createDevEsbuildPlugins(args.rootDir, coreSrcDir, devModules)
            }).catch(err => {
              console.error("[partsandpatterns:hot-reload] Rebuild failed:", err);
            });
          }, 80);
        })
      );
    }
    if(existsSync(assetsDir)) {
      watchers.push(
        watch(assetsDir, { recursive: true }, (_evt, filename) => {
          if(!filename) return;
          const rel = relative(assetsDir, join(assetsDir, String(filename))).replaceAll("\\", "/");
          writeFileSync(assetSignal, rel, "utf8");
        })
      );
    }

    const exitCode = await new Promise<number>(resolveExit => {
      const child = spawn(hostBin, hostArgs, { cwd: args.rootDir, stdio: "inherit" });
      child.on("exit", code => resolveExit(code ?? 1));
    });
    for(const w of watchers) w.close();
    process.exit(exitCode);
  } finally {
    if(args.command !== "build") {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

await main();
