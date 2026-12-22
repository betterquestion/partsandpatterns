import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const REPOSITORY = "betterquestion/partsandpatterns";
export const CORE = "core";
export const repoRoot = resolve(import.meta.dir, "..");

export interface ReleasePackage {
  /** The npm name. */
  readonly name: string,
  readonly dir: string,
  /** Tarball name without the version and platform. */
  readonly archive: string,
  /** Present when the tarball contains Linux x64 binaries. */
  readonly native?: {
    readonly library?: string,
    /** Source folder shared between packages, copied into this one as src/shared. */
    readonly sharedSource?: string,
    /** License notices of the libraries linked into the binary: file name to source. */
    readonly notices?: Readonly<Record<string, string>>
  }
}

/** Keyed by the name that `bun release` and the release tags use. */
export const PACKAGES: Readonly<Record<string, ReleasePackage>> = {
  [CORE]: { name: "partsandpatterns", dir: "packages/core", archive: "partsandpatterns", native: {} },
  upscaling: { name: "@partsandpatterns/upscaling", dir: "packages/upscaling", archive: "partsandpatterns-upscaling" },
  "physics-2d": {
    name: "@partsandpatterns/physics-2d",
    dir: "packages/physics-2d",
    archive: "partsandpatterns-physics-2d",
    native: {
      library: "dist/libparts_and_patterns_physics2d.so",
      sharedSource: "packages/physics-shared/src",
      notices: { "Box2D.txt": "build/_deps/box2d-src/LICENSE" }
    }
  },
  "physics-3d": {
    name: "@partsandpatterns/physics-3d",
    dir: "packages/physics-3d",
    archive: "partsandpatterns-physics-3d",
    native: {
      library: "dist/libparts_and_patterns_physics3d.so",
      sharedSource: "packages/physics-shared/src",
      notices: { "Box3D.txt": "build/_deps/box3d-src/LICENSE" }
    }
  }
};

export const ADDONS: readonly string[] = Object.keys(PACKAGES).filter(id => id !== CORE);

export interface PackageManifest {
  name: string,
  version: string,
  peerDependencies?: Record<string, string>,
  [key: string]: unknown
}

export function getPackage(id: string): ReleasePackage {
  const found = Object.hasOwn(PACKAGES, id) ? PACKAGES[id] : undefined;
  if(!found) throw new Error(`Unknown package "${id}". Choose one of: ${Object.keys(PACKAGES).join(", ")}`);
  return found;
}

export function readManifest(id: string, root = repoRoot): PackageManifest {
  return JSON.parse(readFileSync(join(root, getPackage(id).dir, "package.json"), "utf8")) as PackageManifest;
}

/** `v1.2.3` for core, `upscaling@1.2.3` for the rest. */
export function tagFor(id: string, version: string): string {
  return id === CORE ? `v${version}` : `${id}@${version}`;
}

export function parseTag(tag: string): { readonly id: string, readonly version: string } | null {
  const at = tag.indexOf("@");
  const id = at === -1 ? CORE : tag.slice(0, at);
  if(at === -1 && !tag.startsWith("v")) return null;
  const version = tag.slice(at === -1 ? 1 : at + 1);
  if(!Object.hasOwn(PACKAGES, id) || (at !== -1 && id === CORE) || !parseVersion(version)) return null;
  return { id, version };
}

export function archiveName(id: string, version: string): string {
  const { archive, native } = getPackage(id);
  return `${archive}-${version}${native ? "-linux-x64" : ""}.tgz`;
}

export function archiveUrl(id: string, version: string): string {
  return `https://github.com/${REPOSITORY}/releases/download/${tagFor(id, version)}/${archiveName(id, version)}`;
}

function parseVersion(version: string): { readonly numbers: readonly [number, number, number], readonly prerelease: boolean } | null {
  const number = "(0|[1-9]\\d*)";
  const suffix = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
  const match = new RegExp(`^${number}\\.${number}\\.${number}(-${suffix}(?:\\.${suffix})*)?$`).exec(version);
  if(!match) return null;
  return { numbers: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4] !== undefined };
}

/**
 * The version that `bump` leads to: patch, minor, major or an exact version. As in npm, bumping a
 * prerelease finishes it when it already leads to a release of that kind: 0.2.0-alpha.3 becomes
 * 0.2.0 with both `patch` and `minor`.
 */
export function nextVersion(current: string, bump: string): string {
  const parsed = parseVersion(current);
  if(!parsed) throw new Error(`Current version "${current}" is not a valid version`);
  const [major, minor, patch] = parsed.numbers;
  const { prerelease } = parsed;
  switch(bump) {
    case "patch": return prerelease ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
    case "minor": return prerelease && patch === 0 ? `${major}.${minor}.0` : `${major}.${minor + 1}.0`;
    case "major": return prerelease && patch === 0 && minor === 0 ? `${major}.0.0` : `${major + 1}.0.0`;
  }
  if(!parseVersion(bump)) throw new Error(`"${bump}" is not patch, minor, major or a version such as 1.2.3 or 1.2.3-alpha.1`);
  if(Bun.semver.order(bump, current) <= 0) throw new Error(`${bump} is not newer than the current version, ${current}`);
  return bump;
}

/** The versions of a package among release tags, newest first. */
export function releasedVersions(id: string, tags: readonly string[]): string[] {
  return tags
    .map(parseTag)
    .filter(parsed => parsed?.id === id)
    .map(parsed => parsed!.version)
    .sort((a, b) => Bun.semver.order(b, a));
}

/** The core versions a manifest accepts. */
export function acceptedCore(manifest: PackageManifest): string {
  const range = manifest.peerDependencies?.[PACKAGES[CORE]!.name];
  if(!range) throw new Error(`${manifest.name} does not say which core versions it accepts`);
  return range;
}

/** Whether a release's tarball can be downloaded. A tag alone could belong to a failed release. */
async function isPublished(id: string, version: string): Promise<boolean> {
  const { ok, status } = await fetch(archiveUrl(id, version), { method: "HEAD" });
  if(!ok && status !== 404) throw new Error(`Could not look up ${tagFor(id, version)}: HTTP ${status}`);
  return ok;
}

export function readRemoteTags(): string[] {
  const list = Bun.spawnSync(["git", "ls-remote", "--tags", "--refs", `https://github.com/${REPOSITORY}.git`]);
  if(list.exitCode !== 0) throw new Error(`Could not list the release tags: ${list.stderr.toString()}`);
  return list.stdout.toString().split("\n").filter(Boolean).map(line => line.split("refs/tags/")[1]!);
}

/** The newest downloadable version of a package, optionally within a range. */
export async function findLatestRelease(id: string, tags: readonly string[], range?: string): Promise<string | null> {
  for(const version of releasedVersions(id, tags)) {
    if(range && !Bun.semver.satisfies(version, range)) continue;
    if(await isPublished(id, version)) return version;
  }
  return null;
}

export async function fetchReleasedManifest(id: string, version: string): Promise<PackageManifest> {
  const url = `https://raw.githubusercontent.com/${REPOSITORY}/${tagFor(id, version)}/${getPackage(id).dir}/package.json`;
  const response = await fetch(url);
  if(!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
  return await response.json() as PackageManifest;
}
