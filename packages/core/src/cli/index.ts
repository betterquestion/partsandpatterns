#!/usr/bin/env node
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { shaderPlugin, shaderTarget } from "./wgsl.ts";
import {
  compileCModulesShared,
  compileCModulesStaticObjects,
  createCModulesPlugin,
  linkStaticHostWithCModules,
  nativeSharedLibExtension,
  type CompiledCModule
} from "./c-esbuild.ts";
import { exportGame } from "./export-game.ts";
import { StackTraces } from "./stack-traces.ts";
import { assertNativeHostBuilt } from "../native/index.ts";
import type { PartsAndPatternsConfig } from "./config.ts";
import {
  createDevEsbuildPlugins,
  createDevRuntimePreamble,
  createSharedModulesRegistration,
  readDevRuntimeModules
} from "./dev-hot-reload.ts";
import {
  CliUsageError,
  createAssetSignalWriter,
  createBootstrapSource,
  createSerializedRebuildQueue,
  formatHelpText,
  parseArgs,
  resolveNativePlugin,
  resolveUpscalingPlugins,
  validatePositiveInt,
  type SerializedRebuildQueue
} from "./helpers.ts";

const CLI_DIR = dirname(fileURLToPath(import.meta.url));

function printHelp(): void {
  console.log(formatHelpText());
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

function signalExitCode(signal: NodeJS.Signals): number {
  if(signal === "SIGINT") return 130;
  if(signal === "SIGTERM") return 143;
  return 1;
}

async function runHostProcess(
  hostBin: string,
  hostArgs: readonly string[],
  cwd: string,
  traces: StackTraces,
  onSignalCleanup?: () => void
): Promise<number> {
  return await new Promise<number>(resolveExit => {
    let settled = false;
    let receivedSignal: NodeJS.Signals | null = null;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let child: ChildProcess;

    function finish(code: number): void {
      if(settled) return;
      settled = true;
      if(killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      process.off("SIGINT", onSigInt);
      process.off("SIGTERM", onSigTerm);
      resolveExit(code);
    }

    function handleSignal(sig: NodeJS.Signals): void {
      if(receivedSignal) return;
      receivedSignal = sig;
      if(onSignalCleanup) {
        try {
          onSignalCleanup();
        } catch {
          // Best-effort cleanup before child exits
        }
      }
      if(child && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(sig);
        } catch {
          // Ignore ESRCH if child already exited
        }
        killTimer = setTimeout(() => {
          if(!settled && child.exitCode === null && child.signalCode === null) {
            try {
              child.kill("SIGKILL");
            } catch {
              // Ignore if already exited
            }
          }
        }, 2000);
        killTimer.unref();
      } else {
        finish(signalExitCode(sig));
      }
    }

    function onSigInt(): void {
      handleSignal("SIGINT");
    }

    function onSigTerm(): void {
      handleSignal("SIGTERM");
    }

    process.on("SIGINT", onSigInt);
    process.on("SIGTERM", onSigTerm);

    try {
      child = spawn(hostBin, hostArgs, { cwd, stdio: ["inherit", "inherit", "pipe"] });
    } catch (err) {
      console.error("[partsandpatterns] Failed to launch native host:", err);
      finish(1);
      return;
    }

    child.on("error", err => {
      console.error("[partsandpatterns] Failed to launch native host:", err);
      finish(1);
    });

    let pending = "";
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop()!;
      for(const line of lines) process.stderr.write(traces.format(line) + "\n");
      if(pending.length > 65536) {
        process.stderr.write(pending);
        pending = "";
      }
    });
    child.on("close", (code, sig) => {
      if(pending) process.stderr.write(traces.format(pending));
      if(receivedSignal) {
        finish(signalExitCode(receivedSignal));
      } else if(code !== null) {
        finish(code);
      } else if(sig) {
        finish(signalExitCode(sig));
      } else {
        finish(1);
      }
    });
  });
}

async function main(): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    if(err instanceof CliUsageError) {
      console.error(`[partsandpatterns] ${err.message}`);
      printHelp();
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  if(parsed.help) {
    printHelp();
    return;
  }

  const args = parsed.args;
  if(args.command === "build" && args.watch) throw new Error("Use dev for live reload");
  const config = await loadProjectConfig(args.rootDir);

  const entryRel = args.entry ?? config.entry ?? "src/main.ts";
  const entryAbs = resolve(args.rootDir, entryRel);
  if(!existsSync(entryAbs)) {
    console.error(`[partsandpatterns] Entrypoint not found: ${entryAbs}`);
    console.error(`[partsandpatterns] Create "${entryRel}" with \`export default createGame()...\` or set \`entry\` in partsandpatterns.config.ts.`);
    process.exitCode = 1;
    return;
  }

  const title = args.title ?? config.title ?? readPackageName(args.rootDir) ?? "partsandpatterns";
  let width: number;
  let height: number;
  try {
    width = validatePositiveInt(args.width ?? config.width ?? 1280, "width");
    height = validatePositiveInt(args.height ?? config.height ?? 720, "height");
  } catch (err) {
    if(err instanceof CliUsageError) {
      console.error(`[partsandpatterns] ${err.message}`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  const assetsDir = resolve(args.rootDir, args.assetsDir ?? config.assetsDir ?? "assets");
  const saveDir = resolve(args.rootDir, args.saveDir ?? config.saveDir ?? ".partsandpatterns-save");
  const plugins = [...(config.plugins ?? []), ...args.plugins];

  const coreSrcDir = resolve(CLI_DIR, "..");
  const appModulePath = resolve(coreSrcDir, "app", "index.ts");
  const diagModulePath = resolve(coreSrcDir, "diagnostics", "index.ts");
  const renderModulePath = resolve(coreSrcDir, "render", "index.ts");

  const outDir = args.command === "build"
    ? mkdtempSync(join(args.rootDir, ".pp-build-"))
    : join(tmpdir(), `partsandpatterns-run-${process.pid}-${Date.now()}`);
  mkdirSync(outDir, { recursive: true });

  const appImport = args.watch ? "partsandpatterns/app" : appModulePath;
  const diagImport = args.watch ? "partsandpatterns/diagnostics" : diagModulePath;
  const renderImport = args.watch ? "partsandpatterns/render" : renderModulePath;

  const bootstrapSource = createBootstrapSource({
    entryAbs,
    entryRel,
    appImport,
    diagImport,
    renderImport,
    profile: args.profile,
    profileHud: args.profileHud,
    printSummary: args.printSummary
  });

  const bootstrapFile = join(outDir, "__partsandpatterns_bootstrap.ts");
  const bundleName = args.command === "build" ? "game.js" : "game.bundle.js";
  const bundlePath = join(outDir, bundleName);

  writeFileSync(bootstrapFile, bootstrapSource, "utf8");

  const wgsl = shaderPlugin(args.watch, shaderTarget(args.command, process.platform, process.env.SDL_GPU_DRIVER, args.target));
  const cModules = new Map<string, CompiledCModule>();
  const cPlugin = createCModulesPlugin({
    rootDir: args.rootDir,
    onModule: mod => {
      cModules.set(mod.filePath, mod);
    }
  });
  const traces = new StackTraces(args.rootDir);
  const watchers: FSWatcher[] = [];
  let rebuildQueue: SerializedRebuildQueue | null = null;

  function closeWatchers(): void {
    while(watchers.length > 0) {
      const w = watchers.pop()!;
      try {
        w.close();
      } catch {
        // Ignore already-closed watcher
      }
    }
  }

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
          sourcemap: "external",
          sourcesContent: false,
          outfile: devRuntimeOut,
          absWorkingDir: args.rootDir
        });
        await esbuild({
          entryPoints: [bootstrapFile],
          bundle: true,
          platform: "browser",
          format: "iife",
          target: "es2022",
          sourcemap: "external",
          sourcesContent: false,
          outfile: userEntryOut,
          absWorkingDir: args.rootDir,
          plugins: [wgsl, cPlugin, ...createDevEsbuildPlugins(args.rootDir, coreSrcDir, devModules)]
        });
        const runtime = readFileSync(devRuntimeOut, "utf8");
        traces.register(bundlePath, devRuntimeOut);
        traces.register(bundlePath, userEntryOut, runtime.split("\n").length);
        writeFileSync(
          bundlePath,
          `${runtime}\n${readFileSync(userEntryOut, "utf8")}`,
          "utf8"
        );
      } else {
        traces.register(bundlePath);
        await esbuild({
          entryPoints: [bootstrapFile],
          bundle: true,
          platform: "browser",
          format: "iife",
          target: "es2022",
          minifyWhitespace: args.command === "build",
          sourcemap: args.command === "run" ? "external" : false,
          sourcesContent: false,
          outfile: bundlePath,
          plugins: [wgsl, cPlugin],
          absWorkingDir: args.rootDir
        });
      }
    } catch (err) {
      console.error("[partsandpatterns] Failed to compile TypeScript entrypoint:", err);
      process.exitCode = 1;
      return;
    }

    if(args.command === "build") {
      if((args.assetsDir ?? config.assetsDir) !== undefined && !existsSync(assetsDir)) throw new Error("Missing assets directory: " + assetsDir);
      let hostBinary: string | undefined;
      if(cModules.size > 0) {
        const cObjDir = join(outDir, "c-obj");
        const staticObjects = compileCModulesStaticObjects([...cModules.values()], cObjDir);
        const hostName = `partsandpatterns-host-static${process.platform === "win32" ? ".exe" : ""}`;
        hostBinary = linkStaticHostWithCModules(staticObjects, join(outDir, hostName));
        console.log(`[partsandpatterns] Statically linked ${cModules.size} C module(s) (${staticObjects.length} object(s)) into ${hostBinary}`);
      }
      const explicitPlugins = plugins
        .map(plugin => resolveNativePlugin(args.rootDir, plugin))
        .filter((p): p is NonNullable<typeof p> => p !== null);
      const seenEntries = new Set(explicitPlugins.map(p => p.entry));
      const upscalingPlugins = resolveUpscalingPlugins(args.rootDir, config.upscaling)
        .filter(p => !seenEntries.has(p.entry));
      const resolvedPlugins = [...explicitPlugins, ...upscalingPlugins];
      const executable = exportGame({
        root: args.rootDir,
        staging: outDir,
        assets: assetsDir,
        bundle: bundlePath,
        plugins: resolvedPlugins,
        hostBinary,
        title,
        width,
        height,
        vsync: args.vsync,
        fps: args.maxFps ?? 0,
        build: config.build
      });
      console.log(`[partsandpatterns] Built ${executable}`);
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
    if(args.screenshot) hostArgs.push("--screenshot", args.screenshot);
    if(!args.vsync) {
      hostArgs.push("--no-vsync");
    }
    if(args.maxFps !== undefined && Number.isFinite(args.maxFps) && args.maxFps > 0) {
      hostArgs.push("--max-fps", String(args.maxFps));
    }
    const seenHostEntries = new Set<string>();
    for(const plugin of plugins) {
      const resolved = resolveNativePlugin(args.rootDir, plugin);
      if(!resolved) continue;
      seenHostEntries.add(resolved.entry);
      hostArgs.push(resolved.optional ? "--optional-plugin" : "--plugin", resolved.entry);
    }
    for(const resolved of resolveUpscalingPlugins(args.rootDir, config.upscaling)) {
      if(seenHostEntries.has(resolved.entry)) continue;
      seenHostEntries.add(resolved.entry);
      hostArgs.push(resolved.optional ? "--optional-plugin" : "--plugin", resolved.entry);
    }

    if(cModules.size > 0) {
      const cModulePath = join(outDir, `game-c-modules${nativeSharedLibExtension(process.platform)}`);
      compileCModulesShared([...cModules.values()], cModulePath);
      hostArgs.push("--c-module", cModulePath);
    }

    if(!devModules) {
      process.exitCode = await runHostProcess(hostBin, hostArgs, args.rootDir, traces);
      return;
    }

    // Dev watch mode: watch src/ and assets/ and push live hot-reloads to the running host
    const reloadResetFlag = join(outDir, "__partsandpatterns_reload_reset.ts");
    const capture = args.profileHud ? "ProfilerHud" : "Profiler";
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
${args.profile ? "import { " + capture + " } from \"partsandpatterns/diagnostics\"; nextGame.use(" + capture + ");" : ""}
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

    const srcDir = dirname(entryAbs);
    let revision = 0;
    rebuildQueue = createSerializedRebuildQueue({
      targetPath: reloadBundle,
      debounceMs: 80,
      runBuild: async tempOutPath => {
        const reloadCModules = new Map<string, CompiledCModule>();
        const reloadCPlugin = createCModulesPlugin({
          rootDir: args.rootDir,
          onModule: mod => {
            reloadCModules.set(mod.filePath, mod);
          }
        });
        await esbuild({
          entryPoints: [reloadBootstrap],
          bundle: true,
          platform: "browser",
          format: "iife",
          target: "es2022",
          banner: { js: "// pp-reload:" + ++revision },
          sourcemap: "external",
          sourcesContent: false,
          outfile: tempOutPath,
          absWorkingDir: args.rootDir,
          logLevel: "silent",
          plugins: [wgsl, reloadCPlugin, ...createDevEsbuildPlugins(args.rootDir, coreSrcDir, devModules)]
        });
        traces.register(reloadBundle + "#" + revision, tempOutPath);
      },
      onError: err => {
        console.error("[partsandpatterns:hot-reload] Rebuild failed:", err);
      }
    });

    if(existsSync(srcDir)) {
      watchers.push(
        watch(srcDir, { recursive: true }, () => {
          rebuildQueue?.schedule();
        })
      );
    }
    if(existsSync(assetsDir)) {
      const assetWriter = createAssetSignalWriter(assetSignal);
      watchers.push(
        watch(assetsDir, { recursive: true }, (_evt, filename) => {
          if(!filename) return;
          const rel = relative(assetsDir, join(assetsDir, String(filename))).replaceAll("\\", "/");
          assetWriter.notify(rel);
        })
      );
    }

    process.exitCode = await runHostProcess(hostBin, hostArgs, args.rootDir, traces, () => {
      closeWatchers();
      void rebuildQueue?.stop();
    });
  } finally {
    closeWatchers();
    if(rebuildQueue) {
      await rebuildQueue.stop();
    }
    // Preserve the previous release if a filesystem error also prevented rollback.
    if(!existsSync(join(outDir, "previous")) || existsSync(join(args.rootDir, "dist"))) {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

await main();
