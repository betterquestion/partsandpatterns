import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface NativeArtifactManifest {
  readonly name: string,
  readonly binary: string,
  readonly platform: string,
  readonly arch: string,
  readonly buildType: "Debug" | "Release",
  readonly builtAt: string
}

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = join(PACKAGE_ROOT, "dist");
const MANIFEST_PATH = join(DIST_DIR, "artifact.json");

export function getNativeDistDir(): string {
  return DIST_DIR;
}

export function getNativeArtifactManifest(): NativeArtifactManifest | null {
  if(!existsSync(MANIFEST_PATH)) {
    return null;
  }
  return JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as NativeArtifactManifest;
}

export function getNativeHostPath(): string {
  const manifest = getNativeArtifactManifest();
  const binaryName = manifest?.binary ?? (process.platform === "win32" ? "partsandpatterns-host.exe" : "partsandpatterns-host");
  return join(DIST_DIR, binaryName);
}

export function isNativeHostBuilt(): boolean {
  return existsSync(getNativeHostPath());
}

export function assertNativeHostBuilt(): string {
  const hostPath = getNativeHostPath();
  if(!existsSync(hostPath)) {
    throw new Error(
      `Native host artifact not found at ${hostPath}. Run "bun run build:native" to build @partsandpatterns/native.`
    );
  }
  return hostPath;
}
