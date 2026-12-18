import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { writeFileAtomic } from "./helpers.ts";

const execFileAsync = promisify(execFile);

const bundled = fileURLToPath(new URL("../../shader-tools/", import.meta.url));

export const DXC_VERSION = "v1.10.2611";

export interface DxcRelease {
  readonly url: string,
  readonly sha256: string,
  readonly archive: "tar.gz" | "zip",
  readonly binaryRelPath: string
}

export const DXC_RELEASES: Readonly<Record<string, DxcRelease>> = {
  "linux-x64": {
    url: "https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.10.2611/linux_dxc_2026_11_25.x86_x64.tar.gz",
    sha256: "71ee050836a94a9086dd8dfae37c7aa82e7bec55743f4601c3c38d6fb648f005",
    archive: "tar.gz",
    binaryRelPath: "bin/dxc"
  },
  "win32-x64": {
    url: "https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.10.2611/dxc_2026_11_26.zip",
    sha256: "c3a3a2ae487b80907671eb2b141749a875fe316f50de228d1bf20eb96374f113",
    archive: "zip",
    binaryRelPath: "bin/x64/dxc.exe"
  },
  "win32-arm64": {
    url: "https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.10.2611/dxc_2026_11_26.zip",
    sha256: "c3a3a2ae487b80907671eb2b141749a875fe316f50de228d1bf20eb96374f113",
    archive: "zip",
    binaryRelPath: "bin/arm64/dxc.exe"
  },
  "win32-ia32": {
    url: "https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.10.2611/dxc_2026_11_26.zip",
    sha256: "c3a3a2ae487b80907671eb2b141749a875fe316f50de228d1bf20eb96374f113",
    archive: "zip",
    binaryRelPath: "bin/x86/dxc.exe"
  }
};

export interface ShaderToolOptions {
  readonly bundledDir?: string,
  readonly env?: NodeJS.ProcessEnv,
  readonly platform?: NodeJS.Platform,
  readonly arch?: string,
  readonly home?: string,
  readonly releases?: Readonly<Record<string, DxcRelease>>,
  readonly version?: string,
  readonly fetchImpl?: typeof fetch,
  readonly log?: (message: string) => void
}

const inFlightDxcDownloads = new Map<string, Promise<string>>();

export function toolCacheRoot(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  if(platform === "win32") {
    const localAppData = env.LOCALAPPDATA || join(home, "AppData", "Local");
    return join(localAppData, "partsandpatterns", "tools");
  }
  const xdgCache = env.XDG_CACHE_HOME || join(home, ".cache");
  return join(xdgCache, "partsandpatterns", "tools");
}

export function dxcInstallDir(
  version: string = DXC_VERSION,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  return join(toolCacheRoot(platform, env, home), `dxc-${version}`);
}

function isExecutableFile(path: string, platform: NodeJS.Platform): boolean {
  try {
    accessSync(path, platform === "win32" ? constants.F_OK : constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDownloadDisabled(env: NodeJS.ProcessEnv): boolean {
  const value = env.PARTSANDPATTERNS_NO_DOWNLOAD?.trim().toLowerCase();
  return value !== undefined && value !== "" && value !== "0" && value !== "false";
}

function cachedDxcBinary(options?: ShaderToolOptions): string | null {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const env = options?.env ?? process.env;
  const home = options?.home ?? homedir();
  const version = options?.version ?? DXC_VERSION;
  const releases = options?.releases ?? DXC_RELEASES;
  const release = releases[`${platform}-${arch}`];
  const installDir = dxcInstallDir(version, platform, env, home);
  const relPath = release?.binaryRelPath ?? (platform === "win32" ? "bin/x64/dxc.exe" : "bin/dxc");
  const candidate = join(installDir, relPath);
  return isExecutableFile(candidate, platform) ? candidate : null;
}

export function findShaderTool(name: string, options?: ShaderToolOptions): string | null {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const bundledDir = options?.bundledDir ?? bundled;
  const binary = platform === "win32" ? name + ".exe" : name;

  // 1. Bundled shader-tools/
  if(bundledDir) {
    const bundledPath = resolve(bundledDir, binary);
    if(isExecutableFile(bundledPath, platform)) return bundledPath;
  }

  // 2. User-level cache (for on-demand downloaded tools such as dxc)
  if(name === "dxc") {
    const cached = cachedDxcBinary(options);
    if(cached) return cached;
  }

  // 3. System PATH
  const pathDelim = platform === process.platform ? delimiter : (platform === "win32" ? ";" : ":");
  for(const dir of (env.PATH ?? "").split(pathDelim)) {
    if(!dir) continue;
    const candidate = resolve(dir, binary);
    if(isExecutableFile(candidate, platform)) return candidate;
  }

  return null;
}

export function shaderTool(name: string, options?: ShaderToolOptions): string {
  const found = findShaderTool(name, options);
  if(found) return found;
  throw new Error("Missing shader compiler tool: " + name);
}

async function extractArchive(archivePath: string, archiveType: "tar.gz" | "zip", destDir: string): Promise<void> {
  mkdirSync(destDir, { recursive: true });
  if(archiveType === "tar.gz") {
    await execFileAsync("tar", ["-xzf", archivePath, "-C", destDir]);
    return;
  }
  if(process.platform === "win32") {
    try {
      await execFileAsync("tar", ["-xf", archivePath, "-C", destDir]);
      return;
    } catch {
      const escapedArchive = archivePath.replaceAll("'", "''");
      const escapedDest = destDir.replaceAll("'", "''");
      await execFileAsync("powershell", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath '${escapedArchive}' -DestinationPath '${escapedDest}' -Force`
      ]);
      return;
    }
  }
  try {
    await execFileAsync("unzip", ["-q", archivePath, "-d", destDir]);
  } catch {
    await execFileAsync("tar", ["-xf", archivePath, "-C", destDir]);
  }
}

async function downloadAndInstallDxc(
  release: DxcRelease,
  installDir: string,
  version: string,
  platform: NodeJS.Platform,
  arch: string,
  fetchImpl: typeof fetch,
  log: (message: string) => void
): Promise<string> {
  const toolsDir = dirname(installDir);
  mkdirSync(toolsDir, { recursive: true });
  const stagingDir = mkdtempSync(join(toolsDir, ".dxc-staging-"));
  const archivePath = join(stagingDir, release.archive === "zip" ? "dxc.zip" : "dxc.tar.gz");
  const extractDir = join(stagingDir, "extracted");

  try {
    log(`[partsandpatterns] Downloading dxc (${version}) for ${platform}-${arch}...`);
    const response = await fetchImpl(release.url);
    if(!response.ok) {
      throw new Error(`Failed to download dxc from ${release.url}: HTTP ${response.status} ${response.statusText}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const actualSha256 = digest(bytes);
    if(actualSha256 !== release.sha256.toLowerCase()) {
      throw new Error(
        `Checksum mismatch for downloaded dxc archive (expected ${release.sha256}, got ${actualSha256})`
      );
    }
    writeFileSync(archivePath, bytes);
    await extractArchive(archivePath, release.archive, extractDir);

    const stagedBinary = join(extractDir, release.binaryRelPath);
    if(platform !== "win32" && existsSync(stagedBinary)) {
      chmodSync(stagedBinary, 0o755);
    }
    if(!isExecutableFile(stagedBinary, platform)) {
      throw new Error(`Downloaded dxc archive did not contain expected binary at ${release.binaryRelPath}`);
    }

    const finalBinary = join(installDir, release.binaryRelPath);
    try {
      renameSync(extractDir, installDir);
    } catch (err) {
      // Another process may have atomically installed dxc into the cache concurrently.
      if(isExecutableFile(finalBinary, platform)) {
        return finalBinary;
      }
      throw err;
    }
    return finalBinary;
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

export async function ensureShaderTool(name: string, options?: ShaderToolOptions): Promise<string> {
  const found = findShaderTool(name, options);
  if(found) return found;
  if(name !== "dxc") {
    throw new Error("Missing shader compiler tool: " + name);
  }

  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const env = options?.env ?? process.env;
  const home = options?.home ?? homedir();
  const version = options?.version ?? DXC_VERSION;
  const releases = options?.releases ?? DXC_RELEASES;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const log = options?.log ?? (message => console.log(message));

  if(isDownloadDisabled(env)) {
    throw new Error(
      "Missing shader compiler tool: dxc (automatic download disabled by PARTSANDPATTERNS_NO_DOWNLOAD). " +
      "Install dxc and ensure it is available on PATH."
    );
  }

  const key = `${platform}-${arch}`;
  const release = releases[key];
  if(!release) {
    throw new Error(
      `Missing shader compiler tool: dxc (no prebuilt dxc release is available for ${key}). ` +
      "Install dxc and ensure it is available on PATH."
    );
  }

  const installDir = dxcInstallDir(version, platform, env, home);
  const existing = inFlightDxcDownloads.get(installDir);
  if(existing) return existing;

  const download = downloadAndInstallDxc(release, installDir, version, platform, arch, fetchImpl, log)
    .finally(() => {
      if(inFlightDxcDownloads.get(installDir) === download) {
        inFlightDxcDownloads.delete(installDir);
      }
    });
  inFlightDxcDownloads.set(installDir, download);
  return download;
}

function digest(data: string | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

// Compute this lazily, once per plugin. Games without WGSL need no tools.
export function shaderFingerprint(target: string) {
  const tools = ["naga", "glslangValidator", "spirv-cross"];
  if(target === "dxil" || target === "all") tools.push("dxc");
  const pipeline = readFileSync(new URL("./wgsl.ts", import.meta.url));
  return digest(JSON.stringify([target, digest(pipeline), ...tools.map(name => digest(readFileSync(shaderTool(name))))]));
}

export function shaderKey(fingerprint: string, compute: boolean, source: Uint8Array) {
  return digest(fingerprint + (compute ? ":compute:" : ":graphics:") + digest(source));
}

// Only store JSON shader data. Dev registry code contains the importing file's
// path and must be generated separately even for identical shader sources.
export function cachedShader(directory: string, key: string, compile: () => string) {
  const path = join(directory, key + ".json");
  try {
    const entry = JSON.parse(readFileSync(path, "utf8"));
    const json = JSON.stringify(entry.data);
    if(entry.checksum === digest(key + json)) return json;
  } catch {
    // A missing, truncated or unreadable entry is a cache miss.
  }
  const json = compile();
  try {
    mkdirSync(directory, { recursive: true });
    writeFileAtomic(path, JSON.stringify({ checksum: digest(key + json), data: JSON.parse(json) }));
  } catch {
    // Read-only projects can still compile and run.
  }
  return json;
}
