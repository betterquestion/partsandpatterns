import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { PartialMessage, Plugin } from "esbuild";
import {
  generateCThunkSource,
  generateJsShim,
  parseCExports,
  type CModuleDiagnostic,
  type CThunkModuleEntry
} from "./c-modules.ts";
import { getNativeHostPath } from "../native/index.ts";

export interface CompiledCModule extends CThunkModuleEntry {
  readonly filePath: string
}

export interface CModulesPluginOptions {
  readonly rootDir: string,
  readonly onModule?: (mod: CompiledCModule) => void
}

export interface CCompileOptions {
  readonly cc?: string,
  readonly includeDir?: string,
  readonly platform?: NodeJS.Platform,
  readonly extraFlags?: readonly string[]
}

export interface CStaticLinkOptions {
  readonly cxx?: string,
  readonly nativeBuildDir?: string,
  readonly platform?: NodeJS.Platform,
  readonly extraFlags?: readonly string[]
}

export interface CToolchain {
  readonly command: string,
  readonly argsPrefix: readonly string[],
  readonly platform: NodeJS.Platform
}

// packages/native in a checkout, native-runtime in an installed package.
const NATIVE_DIR = resolve(dirname(getNativeHostPath()), "..");
const DEFAULT_NATIVE_INCLUDE_DIR = join(NATIVE_DIR, "include");
const DEFAULT_NATIVE_BUILD_DIR = join(NATIVE_DIR, "build");

export function deriveCModuleId(rootDir: string, filePath: string): string {
  const rel = relative(rootDir, filePath).replaceAll("\\", "/");
  if(rel.length > 0 && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel)) {
    return rel.replace(/\.c$/i, "");
  }
  return filePath.replaceAll("\\", "/").replace(/\.c$/i, "");
}

export function nativeSharedLibExtension(platform: NodeJS.Platform = process.platform): string {
  if(platform === "darwin") return ".dylib";
  if(platform === "win32") return ".dll";
  return ".so";
}

function offsetToLocation(source: string, file: string, diag: CModuleDiagnostic): NonNullable<PartialMessage["location"]> {
  const start = Math.max(0, Math.min(diag.start, source.length));
  let line = 1;
  let lineStart = 0;

  for(let i = 0; i < start; i++) {
    const ch = source.charCodeAt(i);
    if(ch === 10) {
      line++;
      lineStart = i + 1;
    } else if(ch === 13) {
      line++;
      if(source.charCodeAt(i + 1) === 10) {
        i++;
      }
      lineStart = i + 1;
    }
  }

  let lineEnd = source.length;
  for(let i = lineStart; i < source.length; i++) {
    const ch = source.charCodeAt(i);
    if(ch === 10 || ch === 13) {
      lineEnd = i;
      break;
    }
  }

  const column = start - lineStart;
  const maxLen = Math.max(1, lineEnd - start);
  const length = Math.max(1, Math.min(diag.length, maxLen));

  return {
    file,
    line,
    column,
    length,
    lineText: source.slice(lineStart, lineEnd)
  };
}

function splitCommand(spec: string): { command: string, argsPrefix: string[] } {
  const parts = spec.trim().split(/\s+/).filter(Boolean);
  if(parts.length === 0) {
    throw new Error("C compiler command cannot be empty.");
  }
  return { command: parts[0]!, argsPrefix: parts.slice(1) };
}

function probeCompiler(candidate: string): boolean {
  const res = spawnSync(candidate, ["--version"], { stdio: "ignore" });
  return !res.error && res.status === 0;
}

export function detectCToolchain(options: CCompileOptions = {}): CToolchain {
  const platform = options.platform ?? process.platform;
  const explicit = options.cc ?? process.env.CC;
  if(explicit && explicit.trim().length > 0) {
    const { command, argsPrefix } = splitCommand(explicit);
    return { command, argsPrefix, platform };
  }

  const candidates = platform === "darwin"
    ? ["clang", "cc", "gcc"]
    : ["cc", "clang", "gcc"];

  for(const candidate of candidates) {
    if(probeCompiler(candidate)) {
      return { command: candidate, argsPrefix: [], platform };
    }
  }

  throw new Error(
    `[partsandpatterns] No C compiler found (tried: ${candidates.join(", ")}). Install a C99 toolchain or set the CC environment variable.`
  );
}

function resolveIncludeDir(options: CCompileOptions): string {
  const includeDir = options.includeDir ?? DEFAULT_NATIVE_INCLUDE_DIR;
  const abiHeader = join(includeDir, "partsandpatterns_c_abi.h");
  if(!existsSync(abiHeader)) {
    throw new Error(
      `[partsandpatterns] Native C ABI header not found at ${abiHeader}.`
    );
  }
  return includeDir;
}

function assertNoDuplicateExports(modules: readonly CompiledCModule[]): void {
  const seen = new Map<string, string>();
  for(const mod of modules) {
    for(const exp of mod.exports) {
      const existing = seen.get(exp.name);
      if(existing !== undefined) {
        throw new Error(
          `[partsandpatterns] Duplicate PNP_EXPORT symbol "${exp.name}" exported by both "${existing}" and "${mod.moduleId}".`
        );
      }
      seen.set(exp.name, mod.moduleId);
    }
  }
}

function collectUniqueSourceFiles(modules: readonly CompiledCModule[]): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  for(const mod of modules) {
    const abs = resolve(mod.filePath);
    if(!seen.has(abs)) {
      seen.add(abs);
      files.push(abs);
    }
  }
  return files;
}

function runToolchain(
  toolchain: CToolchain,
  args: readonly string[],
  action: "compile" | "link",
  label: string
): void {
  const fullArgs = [...toolchain.argsPrefix, ...args];
  const res = spawnSync(toolchain.command, fullArgs, { encoding: "utf8" });
  if(res.error) {
    throw new Error(`[partsandpatterns] Failed to invoke ${action === "link" ? "linker" : "C compiler"} "${toolchain.command}": ${res.error.message}`);
  }
  if(res.status !== 0) {
    const output = `${res.stderr ?? ""}${res.stdout ?? ""}`.trim();
    throw new Error(
      `[partsandpatterns] Failed to ${action} ${label} (exit ${res.status ?? "unknown"}):\n${output || "(no compiler output)"}`
    );
  }
}

function runCompiler(toolchain: CToolchain, args: readonly string[], label: string): void {
  runToolchain(toolchain, args, "compile", label);
}

function detectCxxToolchain(options: CStaticLinkOptions = {}): CToolchain {
  const platform = options.platform ?? process.platform;
  const explicit = options.cxx ?? process.env.CXX;
  if(explicit && explicit.trim().length > 0) {
    const { command, argsPrefix } = splitCommand(explicit);
    return { command, argsPrefix, platform };
  }

  const candidates = platform === "darwin"
    ? ["clang++", "c++", "g++"]
    : ["c++", "clang++", "g++"];

  for(const candidate of candidates) {
    if(probeCompiler(candidate)) {
      return { command: candidate, argsPrefix: [], platform };
    }
  }

  throw new Error(
    `[partsandpatterns] No C++ linker found (tried: ${candidates.join(", ")}). Install a C++ toolchain or set the CXX environment variable.`
  );
}

function splitNinjaTokens(value: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  for(let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if(ch === "\\" && i + 1 < value.length && value[i + 1] === " ") {
      current += " ";
      inToken = true;
      i++;
    } else if(ch === " " || ch === "\t") {
      if(inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
    } else {
      current += ch;
      inToken = true;
    }
  }
  if(inToken) {
    tokens.push(current);
  }
  return tokens;
}

function resolveNinjaHostLinkConfig(
  nativeBuildDir: string
): { linkFlags: string[], linkLibraries: string[] } | null {
  const ninjaPath = join(nativeBuildDir, "build.ninja");
  if(!existsSync(ninjaPath)) return null;

  const lines = readFileSync(ninjaPath, "utf8").split(/\r?\n/);
  let inTarget = false;
  let rawLinkFlags: string | null = null;
  let rawLinkLibraries: string | null = null;

  for(const line of lines) {
    if(!inTarget) {
      if(/^build partsandpatterns-host(?:\.exe)?:\s/.test(line)) {
        inTarget = true;
      }
      continue;
    }
    if(line.length === 0 || !/^[ \t]/.test(line)) {
      break;
    }
    const trimmed = line.trim();
    if(trimmed.startsWith("LINK_FLAGS = ")) {
      rawLinkFlags = trimmed.slice("LINK_FLAGS = ".length);
    } else if(trimmed.startsWith("LINK_LIBRARIES = ")) {
      rawLinkLibraries = trimmed.slice("LINK_LIBRARIES = ".length);
    }
  }

  if(rawLinkLibraries === null) return null;

  const linkFlags = rawLinkFlags === null
    ? []
    : splitNinjaTokens(rawLinkFlags).filter(flag => !flag.startsWith("-Wl,--dependency-file="));

  const linkLibraries = splitNinjaTokens(rawLinkLibraries).map(token => {
    if(token.startsWith("-") || isAbsolute(token)) {
      return token;
    }
    const candidate = resolve(nativeBuildDir, token);
    return existsSync(candidate) ? candidate : token;
  });

  return { linkFlags, linkLibraries };
}

/** Reads what scripts/pack-linux.ts recorded, since an installed package has no CMake build. */
function resolvePackagedHostLinkConfig(
  nativeBuildDir: string
): { linkFlags: string[], linkLibraries: string[] } | null {
  const path = join(nativeBuildDir, "link.json");
  if(!existsSync(path)) return null;
  const { linkFlags, linkLibraries } = JSON.parse(readFileSync(path, "utf8")) as { linkFlags: string[], linkLibraries: string[] };
  return { linkFlags, linkLibraries: linkLibraries.map(lib => lib.startsWith("-") ? lib : join(nativeBuildDir, lib)) };
}

function detectCurlLinkFlag(nativeBuildDir: string): boolean {
  const cachePath = join(nativeBuildDir, "CMakeCache.txt");
  if(!existsSync(cachePath)) return false;

  const content = readFileSync(cachePath, "utf8");
  if(/^PARTS_AND_PATTERNS_HAS_CURL(?::[^=]+)?=1$/m.test(content)) {
    return true;
  }
  const releaseMatch = /^CURL_LIBRARY_RELEASE(?::[^=]+)?=(.*)$/m.exec(content);
  if(releaseMatch) {
    const val = releaseMatch[1]!.trim();
    if(val.length > 0 && !val.endsWith("-NOTFOUND")) return true;
  }
  const debugMatch = /^CURL_LIBRARY_DEBUG(?::[^=]+)?=(.*)$/m.exec(content);
  if(debugMatch) {
    const val = debugMatch[1]!.trim();
    if(val.length > 0 && !val.endsWith("-NOTFOUND")) return true;
  }
  return false;
}

function resolveFallbackHostLinkConfig(
  nativeBuildDir: string,
  platform: NodeJS.Platform
): { linkFlags: string[], linkLibraries: string[] } {
  const staticLibs = [
    "libhost-services.a",
    "_deps/quickjs_ng-build/libqjs.a",
    "_deps/sdl3_image-build/libSDL3_image.a",
    "_deps/sdl3_ttf-build/libSDL3_ttf.a",
    "_deps/sdl3_mixer-build/libSDL3_mixer.a",
    "_deps/sdl3-build/libSDL3.a"
  ].map(rel => resolve(nativeBuildDir, rel));

  const linkFlags = platform === "win32" ? [] : ["-pthread"];
  const sysLibs = platform === "win32" ? [] : ["-lz", "-ldl", "-lm"];
  if(platform !== "win32" && detectCurlLinkFlag(nativeBuildDir)) {
    sysLibs.push("-lcurl");
  }

  return { linkFlags, linkLibraries: [...staticLibs, ...sysLibs] };
}

export function createCModulesPlugin(options: CModulesPluginOptions): Plugin {
  const { rootDir, onModule } = options;
  return {
    name: "partsandpatterns-c-modules",
    setup(build) {
      build.onLoad({ filter: /\.c$/ }, args => {
        const source = readFileSync(args.path, "utf8");
        const parsed = parseCExports(source, args.path);

        if(parsed.diagnostics.length > 0) {
          const errors: PartialMessage[] = parsed.diagnostics.map(diag => ({
            text: `[${diag.code}] ${diag.message}`,
            location: offsetToLocation(source, args.path, diag)
          }));
          return {
            errors,
            watchFiles: [args.path]
          };
        }

        const moduleId = deriveCModuleId(rootDir, args.path);
        onModule?.({
          moduleId,
          filePath: args.path,
          exports: parsed.exports
        });

        return {
          contents: generateJsShim(moduleId, parsed.exports),
          loader: "ts",
          watchFiles: [args.path]
        };
      });
    }
  };
}

export function compileCModulesShared(
  modules: readonly CompiledCModule[],
  outPath: string,
  options: CCompileOptions = {}
): string {
  assertNoDuplicateExports(modules);
  const toolchain = detectCToolchain(options);
  const includeDir = resolveIncludeDir(options);
  const sourceFiles = collectUniqueSourceFiles(modules);
  const tempDir = mkdtempSync(join(tmpdir(), "partsandpatterns-c-shared-"));

  try {
    const thunkPath = join(tempDir, "pnp_c_shared_thunk.c");
    writeFileSync(thunkPath, generateCThunkSource(modules, "shared"), "utf8");

    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });

    const args: string[] = [
      "-std=c99",
      "-O2"
    ];

    if(toolchain.platform === "darwin") {
      args.push("-fPIC", "-dynamiclib");
    } else if(toolchain.platform === "win32") {
      args.push("-shared");
    } else {
      args.push("-fPIC", "-shared");
    }

    args.push(
      "-DPNP_BUILD_SHARED",
      `-I${includeDir}`,
      ...(options.extraFlags ?? []),
      thunkPath,
      ...sourceFiles,
      "-o",
      absOut
    );

    runCompiler(toolchain, args, `C modules shared library "${absOut}"`);
    return absOut;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function compileCModulesStaticObjects(
  modules: readonly CompiledCModule[],
  outDir: string,
  options: CCompileOptions = {}
): string[] {
  assertNoDuplicateExports(modules);
  const toolchain = detectCToolchain(options);
  const includeDir = resolveIncludeDir(options);
  const sourceFiles = collectUniqueSourceFiles(modules);
  const absOutDir = resolve(outDir);
  mkdirSync(absOutDir, { recursive: true });

  const thunkPath = join(absOutDir, "pnp_c_static_thunk.c");
  writeFileSync(thunkPath, generateCThunkSource(modules, "static"), "utf8");

  const baseFlags: string[] = [
    "-std=c99",
    "-O2",
    "-c",
    ...(toolchain.platform === "win32" ? [] : ["-fPIC"]),
    `-I${includeDir}`,
    ...(options.extraFlags ?? [])
  ];

  const objectFiles: string[] = [];
  for(let i = 0; i < sourceFiles.length; i++) {
    const src = sourceFiles[i]!;
    const stem = basename(src, ".c").replace(/[^a-zA-Z0-9_-]/g, "_");
    const objPath = join(absOutDir, `pnp_c_${i}_${stem}.o`);
    runCompiler(toolchain, [...baseFlags, src, "-o", objPath], `C module object "${src}"`);
    objectFiles.push(objPath);
  }

  const thunkObj = join(absOutDir, "pnp_c_static_thunk.o");
  runCompiler(toolchain, [...baseFlags, thunkPath, "-o", thunkObj], "C modules static thunk object");
  objectFiles.push(thunkObj);

  return objectFiles;
}

export function linkStaticHostWithCModules(
  objectFiles: readonly string[],
  outBinaryPath: string,
  options: CStaticLinkOptions = {}
): string {
  const nativeBuildDir = resolve(options.nativeBuildDir ?? DEFAULT_NATIVE_BUILD_DIR);
  const staticHostLib = join(nativeBuildDir, "libpartsandpatterns-host-static.a");
  if(!existsSync(staticHostLib)) {
    throw new Error(
      `[partsandpatterns] Native static host archive not found at ${staticHostLib}. Build the native static host first (run \`bun run build:native\` or build the \`partsandpatterns-host-static\` CMake target).`
    );
  }
  if(objectFiles.length === 0) {
    throw new Error("[partsandpatterns] Cannot statically link host without at least one C module object file.");
  }

  const absObjectFiles = objectFiles.map(filePath => {
    const abs = resolve(filePath);
    if(!existsSync(abs)) {
      throw new Error(`[partsandpatterns] C module object file not found: ${abs}`);
    }
    return abs;
  });

  const toolchain = detectCxxToolchain(options);
  const { linkFlags, linkLibraries } =
    resolvePackagedHostLinkConfig(nativeBuildDir) ??
    resolveNinjaHostLinkConfig(nativeBuildDir) ??
    resolveFallbackHostLinkConfig(nativeBuildDir, toolchain.platform);

  const absOut = resolve(outBinaryPath);
  mkdirSync(dirname(absOut), { recursive: true });

  const args: string[] = [
    ...linkFlags,
    ...absObjectFiles,
    staticHostLib,
    ...linkLibraries,
    ...(options.extraFlags ?? []),
    "-o",
    absOut
  ];

  runToolchain(toolchain, args, "link", `static host executable "${absOut}"`);
  return absOut;
}
