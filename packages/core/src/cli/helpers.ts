import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import type { NativePluginConfig, UpscalingConfig } from "./config.ts";

export interface CliArgs {
  readonly command: "run" | "dev" | "build",
  readonly rootDir: string,
  readonly entry?: string,
  readonly assetsDir?: string,
  readonly saveDir?: string,
  readonly title?: string,
  readonly width?: number,
  readonly height?: number,
  readonly frames?: number,
  readonly screenshot?: string,
  readonly vsync: boolean,
  readonly maxFps?: number,
  readonly plugins: NativePluginConfig[],
  readonly target?: string,
  readonly profile?: boolean,
  readonly profileHud?: boolean,
  readonly printSummary: boolean,
  readonly watch: boolean
}

export type CliParseResult =
  | { readonly help: true }
  | { readonly help: false, readonly args: CliArgs };

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export function formatHelpText(): string {
  return [
    "Usage: partsandpatterns [run|dev|build] [options]",
    "",
    "Options:",
    "  --root <dir>       Project root directory (default: cwd)",
    "  --entry <file>     Entrypoint file default-exporting a Game (default: src/main.ts)",
    "  --assets <dir>     Assets directory (default: assets)",
    "  --save-dir <dir>   Save-data directory (default: .partsandpatterns-save)",
    "  --title <title>    Window title",
    "  --width <px>       Window width (default: 1280)",
    "  --height <px>      Window height (default: 720)",
    "  --screenshot <path>  Save the final window frame as a PNG on exit (run or dev)",
    "  --frames <n>       Exit after N frames (useful for headless/CI runs)",
    "  --no-vsync         Disable swapchain VSync (use immediate/mailbox present mode)",
    "  --max-fps <n>      Explicit frame rate cap (deadline-based wait)",
    "  --plugin <path>    Load a native plugin shared library (repeatable)",
    "  --optional-plugin <path>  Load an optional native plugin (skip if unsupported)",
    "  --target <target>  Build shader target (linux, macos, windows, <os>-<arch>, or all)",
    "  --watch            Watch src/ and assets/ for live hot-reload (enabled by `partsandpatterns dev`)",
    "  --profile-hud      Show the profiler overlay (F3 to toggle) and save a trace",
    "  --profile          Save the last 120 frames to profile.trace.json in the save directory",
    "  --summary          Print JSON diagnostics summary on shutdown",
    "  -h, --help         Show this help"
  ].join("\n");
}

function requireFlagValue(argv: readonly string[], index: number, flag: string): string {
  if(index + 1 >= argv.length) {
    throw new CliUsageError(`Missing value for ${flag}`);
  }
  return argv[index + 1]!;
}

export function validatePositiveInt(value: unknown, label: string): number {
  if(typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw new CliUsageError(`Invalid value for ${label}: ${JSON.stringify(value)} (expected a positive integer)`);
  }
  return value;
}

function parsePositiveIntFlag(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if(trimmed.length === 0) {
    throw new CliUsageError(`Invalid value for ${flag}: "${raw}" (expected a positive integer)`);
  }
  const num = Number(trimmed);
  if(!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
    throw new CliUsageError(`Invalid value for ${flag}: "${raw}" (expected a positive integer)`);
  }
  return num;
}

const BUILD_TARGET_PATTERN = /^(all|linux|macos|darwin|windows|win32|(linux|macos|windows)-(x64|arm64))$/;

function parseBuildTarget(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if(!BUILD_TARGET_PATTERN.test(normalized)) {
    throw new CliUsageError(
      `Invalid value for --target: "${raw}" (expected all, linux, macos, windows, or <os>-<arch> such as windows-x64)`
    );
  }
  return normalized;
}

export function parseArgs(argv: readonly string[], cwd: string = process.cwd()): CliParseResult {
  let command: "run" | "dev" | "build" = "run";
  let rootDir = cwd;
  let entry: string | undefined;
  let assetsDir: string | undefined;
  let saveDir: string | undefined;
  let title: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let screenshot: string | undefined;
  let frames: number | undefined;
  let vsync = true;
  let maxFps: number | undefined;
  let printSummary = false;
  let profile = false;
  let profileHud = false;
  let watchMode = false;
  let target: string | undefined;
  const plugins: NativePluginConfig[] = [];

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
      return { help: true };
    } else if(arg === "--root") {
      rootDir = resolve(cwd, requireFlagValue(argv, i, arg));
      i++;
    } else if(arg === "--entry") {
      entry = requireFlagValue(argv, i, arg);
      i++;
    } else if(arg === "--assets") {
      assetsDir = requireFlagValue(argv, i, arg);
      i++;
    } else if(arg === "--save-dir") {
      saveDir = requireFlagValue(argv, i, arg);
      i++;
    } else if(arg === "--title") {
      title = requireFlagValue(argv, i, arg);
      i++;
    } else if(arg === "--width") {
      width = parsePositiveIntFlag(requireFlagValue(argv, i, arg), arg);
      i++;
    } else if(arg === "--height") {
      height = parsePositiveIntFlag(requireFlagValue(argv, i, arg), arg);
      i++;
    } else if(arg === "--screenshot") {
      if(command === "build") throw new CliUsageError("--screenshot is available with run or dev");
      screenshot = resolve(cwd, requireFlagValue(argv, i, arg));
      i++;
    } else if(arg === "--frames") {
      frames = parsePositiveIntFlag(requireFlagValue(argv, i, arg), arg);
      i++;
    } else if(arg === "--no-vsync") {
      vsync = false;
    } else if(arg === "--max-fps") {
      maxFps = parsePositiveIntFlag(requireFlagValue(argv, i, arg), arg);
      i++;
    } else if(arg === "--plugin") {
      plugins.push(requireFlagValue(argv, i, arg));
      i++;
    } else if(arg === "--optional-plugin") {
      plugins.push({ plugin: requireFlagValue(argv, i, arg), optional: true });
      i++;
    } else if(arg === "--target") {
      if(command !== "build") throw new CliUsageError("--target is available with build");
      target = parseBuildTarget(requireFlagValue(argv, i, arg));
      i++;
    } else if(arg === "--watch") {
      watchMode = true;
    } else if(arg === "--profile" || arg === "--profile-hud") {
      if(arg === "--profile-hud") profileHud = true;
      if(command === "build") throw new CliUsageError("--profile is available with run or dev");
      profile = true;
    } else if(arg === "--summary") {
      printSummary = true;
    } else {
      throw new CliUsageError(`Unknown argument: ${arg}`);
    }
  }

  return {
    help: false,
    args: {
      command,
      rootDir,
      entry,
      assetsDir,
      saveDir,
      title,
      width,
      height,
      frames,
      screenshot,
      vsync,
      maxFps,
      plugins,
      target,
      profile,
      profileHud,
      printSummary,
      watch: watchMode
    }
  };
}

export function isWindowsAbsolutePath(spec: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(spec) || spec.startsWith("\\\\");
}

export interface ResolvedNativePlugin {
  readonly spec: string,
  readonly entry: string,
  readonly dependencies: readonly string[],
  readonly optional: boolean,
  readonly target: string
}

export function nativePluginTarget(platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "macos" : platform;
  return `${os}-${arch}`;
}

function nativeLibExtensionForTarget(target: string): string {
  if(target.startsWith("windows-")) return ".dll";
  if(target.startsWith("macos-")) return ".dylib";
  return ".so";
}

function nodePlatformForTarget(target: string): string {
  if(target.startsWith("windows-")) return "win32";
  if(target.startsWith("macos-")) return "darwin";
  return target.split("-")[0] ?? process.platform;
}

function listDirFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => e.name)
    .sort();
}

export function resolveNativePlugin(
  rootDir: string,
  entryConfig: NativePluginConfig,
  target: string = nativePluginTarget()
): ResolvedNativePlugin | null {
  const spec = typeof entryConfig === "string" ? entryConfig : entryConfig.plugin;
  const optional = typeof entryConfig === "string" ? false : Boolean(entryConfig.optional);
  const expectedExt = nativeLibExtensionForTarget(target);

  if(isAbsolute(spec)) {
    const resolved = resolve(rootDir, spec);
    if(!existsSync(resolved) && optional) return null;
    return { spec, entry: resolved, dependencies: [], optional, target };
  }
  if(isWindowsAbsolutePath(spec)) {
    return { spec, entry: spec, dependencies: [], optional, target };
  }
  const direct = resolve(rootDir, spec);
  if(spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("\\") || existsSync(direct)) {
    if(!existsSync(direct) && optional) return null;
    return { spec, entry: direct, dependencies: [], optional, target };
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
    if(optional) return null;
    throw new Error(`[partsandpatterns] Could not resolve native plugin "${spec}" as a file or package from ${rootDir}`);
  }

  const pkgDir = dirname(pkgJsonPath);
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    partsAndPatterns?: {
      nativePlugin?: string | Record<string, string>,
      optional?: boolean
    }
  };
  const effectiveOptional = optional || Boolean(pkg.partsAndPatterns?.optional);

  // 1. Conventional multi-platform layout: native/<os>-<arch>/
  const nativeRoot = join(pkgDir, "native");
  const targetDirs = existsSync(nativeRoot)
    ? readdirSync(nativeRoot, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^(windows|linux|macos)-(x64|arm64)$/.test(e.name))
      .map(e => e.name)
      .sort()
    : [];
  if(targetDirs.length > 0) {
    const targetDir = join(nativeRoot, target);
    if(!targetDirs.includes(target)) {
      if(effectiveOptional) return null;
      throw new Error(
        `[partsandpatterns] Native plugin "${spec}" does not provide binaries for "${target}"` +
        ` (available: ${targetDirs.join(", ")})`
      );
    }
    const files = listDirFiles(targetDir);
    const meta = pkg.partsAndPatterns?.nativePlugin;
    let entryName: string | undefined;
    if(typeof meta === "string") {
      entryName = basename(meta);
    } else if(meta && typeof meta === "object") {
      const explicit = meta[target] ?? meta[nodePlatformForTarget(target)];
      if(explicit) entryName = basename(explicit);
    }
    if(entryName && !files.includes(entryName)) {
      if(effectiveOptional) return null;
      throw new Error(
        `[partsandpatterns] Native plugin "${spec}" binary "${entryName}" not found in ${targetDir}`
      );
    }
    if(!entryName) {
      const libs = files.filter(f => extname(f).toLowerCase() === expectedExt);
      if(libs.length === 1) {
        entryName = libs[0];
      } else if(libs.length === 0) {
        if(effectiveOptional) return null;
        throw new Error(
          `[partsandpatterns] Native plugin "${spec}" has no ${expectedExt} binary in ${targetDir}`
        );
      } else {
        // When multiple shared libraries exist (plugin + dependencies), prefer the
        // one matching the package's unscoped name or require partsAndPatterns.nativePlugin.
        const pkgBase = spec.split("/").pop()?.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() ?? "";
        const matched = libs.filter(f => f.replace(/[^a-zA-Z0-9]/g, "").toLowerCase().includes(pkgBase));
        if(matched.length === 1) {
          entryName = matched[0];
        } else {
          throw new Error(
            `[partsandpatterns] Native plugin "${spec}" has multiple ${expectedExt} files in ${targetDir} (${libs.join(", ")}); specify the entry filename via "partsAndPatterns.nativePlugin"`
          );
        }
      }
    }
    const entry = join(targetDir, entryName!);
    const dependencies = files.filter(f => f !== entryName).map(f => join(targetDir, f));
    return { spec, entry, dependencies, optional: effectiveOptional, target };
  }

  // 2. Legacy package.json metadata fallback (e.g. @partsandpatterns/physics-2d)
  const entryMeta = pkg.partsAndPatterns?.nativePlugin;
  let relLib: string | undefined;
  if(typeof entryMeta === "string") {
    relLib = entryMeta;
  } else if(entryMeta && typeof entryMeta === "object") {
    relLib = entryMeta[target] ?? entryMeta[nodePlatformForTarget(target)];
  }
  if(!relLib) {
    if(effectiveOptional) return null;
    throw new Error(
      `[partsandpatterns] Package "${spec}" does not declare "partsAndPatterns.nativePlugin" for target "${target}" in package.json`
    );
  }
  const resolved = resolve(pkgDir, relLib);
  if(!existsSync(resolved)) {
    if(effectiveOptional) return null;
    throw new Error(
      `[partsandpatterns] Native plugin binary for "${spec}" not found at ${resolved}. Build the package's native target first.`
    );
  }
  return { spec, entry: resolved, dependencies: [], optional: effectiveOptional, target };
}

export function resolveNativePluginPath(rootDir: string, spec: string): string {
  const resolved = resolveNativePlugin(rootDir, spec);
  if(!resolved) {
    throw new Error(`[partsandpatterns] Native plugin "${spec}" is unavailable for "${nativePluginTarget()}"`);
  }
  return resolved.entry;
}

interface UpscalingProviderManifestEntry {
  readonly redistributable?: boolean,
  readonly optional?: boolean,
  readonly nativePlugin?: string | Record<string, string>
}

const PORTABLE_UPSCALING_PROVIDERS = new Set(["taau", "fsr1", "bilinear"]);

/**
 * Resolves applicable native upscaling provider plugins from `@partsandpatterns/upscaling`
 * (or a custom package specifier), honoring `upscaling.include` filtering so exports
 * contain only enabled, target-applicable dependencies.
 */
export function resolveUpscalingPlugins(
  rootDir: string,
  upscalingConfig?: UpscalingConfig,
  target: string = nativePluginTarget(),
  packageName: string = "@partsandpatterns/upscaling"
): ResolvedNativePlugin[] {
  const req = createRequire(join(rootDir, "package.json"));
  let pkgJsonPath: string | null = null;
  try {
    pkgJsonPath = req.resolve(`${packageName}/package.json`);
  } catch {
    pkgJsonPath = null;
  }
  if(!pkgJsonPath) return [];

  const pkgDir = dirname(pkgJsonPath);
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    partsAndPatterns?: {
      upscalingProviders?: Record<string, UpscalingProviderManifestEntry>
    }
  };
  const providers = pkg.partsAndPatterns?.upscalingProviders;
  if(!providers || typeof providers !== "object") return [];

  const includeList = upscalingConfig?.include;
  const selectedIds: string[] = [];
  if(includeList !== undefined) {
    for(const rawId of includeList) {
      if(PORTABLE_UPSCALING_PROVIDERS.has(rawId)) continue;
      if(!Object.hasOwn(providers, rawId)) {
        const known = [...Object.keys(providers), ...PORTABLE_UPSCALING_PROVIDERS].sort().join(", ");
        throw new Error(
          `[partsandpatterns] Unknown upscaling provider "${rawId}" in upscaling.include (known: ${known})`
        );
      }
      if(!selectedIds.includes(rawId)) selectedIds.push(rawId);
    }
  } else {
    for(const [id, meta] of Object.entries(providers)) {
      if(meta.redistributable === false) continue;
      selectedIds.push(id);
    }
  }

  const expectedExt = nativeLibExtensionForTarget(target);
  const resolved: ResolvedNativePlugin[] = [];

  for(const id of selectedIds) {
    const meta = providers[id];
    if(!meta) continue;
    const providerDir = join(pkgDir, "native", target, id);
    if(!existsSync(providerDir)) continue;
    const files = listDirFiles(providerDir);
    if(files.length === 0) continue;

    let entryName: string | undefined;
    if(typeof meta.nativePlugin === "string") {
      entryName = basename(meta.nativePlugin);
    } else if(meta.nativePlugin && typeof meta.nativePlugin === "object") {
      const explicit = meta.nativePlugin[target] ?? meta.nativePlugin[nodePlatformForTarget(target)];
      if(explicit) entryName = basename(explicit);
    }
    if(entryName && !files.includes(entryName)) {
      continue;
    }
    if(!entryName) {
      const libs = files.filter(f => extname(f).toLowerCase() === expectedExt);
      if(libs.length === 1) {
        entryName = libs[0];
      } else if(libs.length > 1) {
        const matched = libs.filter(f => f.toLowerCase().includes(id.toLowerCase()));
        if(matched.length === 1) {
          entryName = matched[0];
        } else {
          throw new Error(
            `[partsandpatterns] Upscaling provider "${id}" has multiple ${expectedExt} files in ${providerDir} (${libs.join(", ")}); specify "nativePlugin" in package.json`
          );
        }
      } else {
        continue;
      }
    }

    const entry = join(providerDir, entryName!);
    const dependencies = files.filter(f => f !== entryName).map(f => join(providerDir, f));
    resolved.push({
      spec: `${packageName}:${id}`,
      entry,
      dependencies,
      optional: meta.optional !== false,
      target
    });
  }

  return resolved;
}

export interface BootstrapSourceOptions {
  readonly entryAbs: string,
  readonly entryRel: string,
  readonly appImport: string,
  readonly diagImport: string,
  readonly renderImport: string,
  readonly profile?: boolean,
  readonly profileHud?: boolean,
  readonly printSummary: boolean
}

export function createBootstrapSource(options: BootstrapSourceOptions): string {
  const invalidEntryMessage = `Invalid partsandpatterns entrypoint (${options.entryRel}): module must default-export a Game instance created with createGame().`;
  return `import * as entryModule from ${JSON.stringify(options.entryAbs)};
import { mountNativeApp } from ${JSON.stringify(options.appImport)};
import { Diagnostics, Profiler, ProfilerHud } from ${JSON.stringify(options.diagImport)};
import { RenderBackendResource } from ${JSON.stringify(options.renderImport)};

const game = entryModule.default;
if(!game || typeof game !== "object" || typeof game.start !== "function" || typeof game.frame !== "function") {
  throw new Error(
    ${JSON.stringify(invalidEntryMessage)}
  );
}

${options.profileHud ? "game.use(ProfilerHud);" : options.profile ? "game.use(Profiler);" : ""}
const hooks = mountNativeApp(game);
${options.profile ? `
const shutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  try {
    hooks.getActiveGame().frameObserver.saveTrace();
    console.log("[partsandpatterns] Saved profile.trace.json in the save directory");
  } finally {
    shutdown();
  }
};
` : ""}
${options.printSummary ? `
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
    entry: ${JSON.stringify(options.entryRel)},
    backend: backend ? backend.name : "none",
    frames: framesRun,
    entities: diag ? diag.entityCount : active.world.entityCount,
    drawCalls: diag ? diag.drawCalls : 0,
    triangles: diag ? diag.triangles : 0
  }));
};
` : ""}
`;
}

let atomicWriteCounter = 0;

export function writeFileAtomic(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.${process.pid}.${++atomicWriteCounter}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, targetPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

export interface AssetSignalWriter {
  notify(relPath: string): number | null,
  readonly count: number
}

export function createAssetSignalWriter(signalPath: string): AssetSignalWriter {
  let seq = 0;
  const lines: string[] = [];

  return {
    get count() {
      return seq;
    },
    notify(relPath: string): number | null {
      const normalized = relPath.replaceAll("\\", "/").replace(/^\.\//, "");
      if(
        normalized.length === 0 ||
        normalized.startsWith("/") ||
        normalized.split("/").some(seg => seg === "..") ||
        /[\r\n\0\t]/.test(normalized)
      ) {
        return null;
      }
      seq++;
      lines.push(`${seq}\t${normalized}`);
      writeFileAtomic(signalPath, `${lines.join("\n")}\n`);
      return seq;
    }
  };
}

export interface SerializedRebuildQueueOptions {
  readonly targetPath: string,
  readonly debounceMs?: number,
  readonly runBuild: (tempOutPath: string) => Promise<void>,
  readonly onError?: (err: unknown) => void
}

export interface SerializedRebuildQueue {
  schedule(): void,
  triggerNow(): void,
  stop(): Promise<void>,
  waitForIdle(): Promise<void>
}

export function createSerializedRebuildQueue(options: SerializedRebuildQueueOptions): SerializedRebuildQueue {
  const debounceMs = options.debounceMs ?? 80;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let pending = false;
  let stopped = false;
  let buildSeq = 0;
  let activeRun: Promise<void> | null = null;

  async function drain(): Promise<void> {
    running = true;
    try {
      while(!stopped) {
        pending = false;
        const tempOutPath = `${options.targetPath}.${process.pid}.${++buildSeq}.tmp.js`;
        try {
          await options.runBuild(tempOutPath);
          if(!stopped && existsSync(tempOutPath)) {
            renameSync(tempOutPath, options.targetPath);
          } else {
            rmSync(tempOutPath, { force: true });
          }
        } catch (err) {
          rmSync(tempOutPath, { force: true });
          if(!stopped && options.onError) {
            options.onError(err);
          }
        }
        if(!pending) break;
      }
    } finally {
      running = false;
      activeRun = null;
    }
  }

  function triggerNow(): void {
    if(stopped) return;
    if(debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if(running) {
      pending = true;
      return;
    }
    activeRun = drain();
  }

  function schedule(): void {
    if(stopped) return;
    if(debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      triggerNow();
    }, debounceMs);
  }

  async function waitForIdle(): Promise<void> {
    while(activeRun) {
      await activeRun;
    }
  }

  async function stop(): Promise<void> {
    stopped = true;
    pending = false;
    if(debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    await waitForIdle();
  }

  return {
    schedule,
    triggerNow,
    stop,
    waitForIdle
  };
}
