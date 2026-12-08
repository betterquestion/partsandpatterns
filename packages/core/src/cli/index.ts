#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { assertNativeHostBuilt } from "../native/index.ts";
import type { TsdlConfig } from "./config.ts";

const CLI_DIR = dirname(fileURLToPath(import.meta.url));

interface CliArgs {
  readonly command: "run" | "build",
  readonly rootDir: string,
  readonly entry?: string,
  readonly assetsDir?: string,
  readonly saveDir?: string,
  readonly title?: string,
  readonly width?: number,
  readonly height?: number,
  readonly frames?: number,
  readonly plugins: string[],
  readonly printSummary: boolean
}

function printHelp(): void {
  console.log("Usage: tsdl [run|build] [options]");
  console.log("");
  console.log("Options:");
  console.log("  --root <dir>       Project root directory (default: cwd)");
  console.log("  --entry <file>     Entrypoint file default-exporting a Game (default: src/main.ts)");
  console.log("  --assets <dir>     Assets directory (default: assets)");
  console.log("  --save-dir <dir>   Save-data directory (default: .tsdl-save)");
  console.log("  --title <title>    Window title");
  console.log("  --width <px>       Window width (default: 1280)");
  console.log("  --height <px>      Window height (default: 720)");
  console.log("  --frames <n>       Exit after N frames (useful for headless/CI runs)");
  console.log("  --plugin <path>    Load a native plugin shared library (repeatable)");
  console.log("  --summary          Print JSON diagnostics summary on shutdown");
  console.log("  -h, --help         Show this help");
}

function parseArgs(argv: readonly string[]): CliArgs {
  let command: "run" | "build" = "run";
  let rootDir = process.cwd();
  let entry: string | undefined;
  let assetsDir: string | undefined;
  let saveDir: string | undefined;
  let title: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let frames: number | undefined;
  let printSummary = false;
  const plugins: string[] = [];

  let i = 0;
  if(argv[0] === "run" || argv[0] === "dev") {
    command = "run";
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
    } else if(arg === "--plugin" && i + 1 < argv.length) {
      plugins.push(argv[++i]!);
    } else if(arg === "--summary") {
      printSummary = true;
    } else {
      console.error(`[tsdl] Unknown argument: ${arg}`);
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
    plugins,
    printSummary
  };
}

async function loadProjectConfig(rootDir: string): Promise<TsdlConfig> {
  const candidates = ["tsdl.config.ts", "tsdl.config.js", "sdl-ts.config.ts"];
  for(const filename of candidates) {
    const full = join(rootDir, filename);
    if(!existsSync(full)) continue;

    // Bundle config with esbuild so TypeScript configs load on all Node and Bun versions
    const tempDir = join(tmpdir(), `tsdl-cfg-${process.pid}-${Date.now()}`);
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
      const mod = await import(pathToFileURL(outFile).href) as { default?: TsdlConfig };
      if(!mod.default || typeof mod.default !== "object") {
        throw new Error(`Config file "${full}" must default-export a TsdlConfig object (use defineConfig({...})).`);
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
    console.error(`[tsdl] Entrypoint not found: ${entryAbs}`);
    console.error(`[tsdl] Create "${entryRel}" with \`export default createGame()...\` or set \`entry\` in tsdl.config.ts.`);
    process.exit(1);
  }

  const title = args.title ?? config.title ?? readPackageName(args.rootDir) ?? "tsdl";
  const width = args.width ?? config.width ?? 1280;
  const height = args.height ?? config.height ?? 720;
  const assetsDir = resolve(args.rootDir, args.assetsDir ?? config.assetsDir ?? "assets");
  const saveDir = resolve(args.rootDir, args.saveDir ?? config.saveDir ?? ".tsdl-save");
  const plugins = [...(config.plugins ?? []), ...args.plugins];

  const appModulePath = resolve(CLI_DIR, "..", "app", "index.ts");
  const diagModulePath = resolve(CLI_DIR, "..", "diagnostics", "index.ts");
  const renderModulePath = resolve(CLI_DIR, "..", "render", "index.ts");

  const bootstrapSource = `
import * as entryModule from ${JSON.stringify(entryAbs)};
import { mountNativeApp } from ${JSON.stringify(appModulePath)};
import { Diagnostics } from ${JSON.stringify(diagModulePath)};
import { RenderBackendResource } from ${JSON.stringify(renderModulePath)};

const game = entryModule.default;
if(!game || typeof game !== "object" || typeof game.start !== "function" || typeof game.frame !== "function") {
  throw new Error(
    "Invalid tsdl entrypoint (${entryRel}): module must default-export a Game instance created with createGame()."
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
  const diag = game.world.getResource(Diagnostics);
  const backend = game.world.getResource(RenderBackendResource);
  origShutdown();
  console.log(JSON.stringify({
    entry: ${JSON.stringify(entryRel)},
    backend: backend ? backend.name : "none",
    frames: framesRun,
    entities: diag ? diag.entityCount : game.world.entityCount,
    drawCalls: diag ? diag.drawCalls : 0,
    triangles: diag ? diag.triangles : 0
  }));
};
` : ""}
`;

  const outDir = args.command === "build"
    ? join(args.rootDir, "dist")
    : join(tmpdir(), `tsdl-run-${process.pid}-${Date.now()}`);
  mkdirSync(outDir, { recursive: true });

  const bootstrapFile = join(outDir, "__tsdl_bootstrap.ts");
  const bundleName = args.command === "build" ? "game.js" : "game.bundle.js";
  const bundlePath = join(outDir, bundleName);

  writeFileSync(bootstrapFile, bootstrapSource, "utf8");

  try {
    try {
      await esbuild({
        entryPoints: [bootstrapFile],
        bundle: true,
        platform: "browser",
        format: "iife",
        target: "es2022",
        outfile: bundlePath,
        absWorkingDir: args.rootDir
      });
    } catch (err) {
      console.error("[tsdl] Failed to compile TypeScript entrypoint:", err);
      process.exit(1);
    }

    if(args.command === "build") {
      rmSync(bootstrapFile, { force: true });
      console.log(`[tsdl] Built ${bundlePath}`);
      return;
    }

    const hostBin = assertNativeHostBuilt();
    const hostArgs = [
      "--title", title,
      "--width", String(width),
      "--height", String(height),
      "--assets", assetsDir,
      "--save-dir", saveDir,
      "--app", bundlePath
    ];

    if(args.frames !== undefined && Number.isFinite(args.frames) && args.frames > 0) {
      hostArgs.push("--frames", String(args.frames));
    }
    for(const plugin of plugins) {
      hostArgs.push("--plugin", resolve(args.rootDir, plugin));
    }

    const proc = spawnSync(hostBin, hostArgs, {
      cwd: args.rootDir,
      stdio: "inherit"
    });

    process.exit(proc.status ?? 1);
  } finally {
    if(args.command === "run") {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

await main();
