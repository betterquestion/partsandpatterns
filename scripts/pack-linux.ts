import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import core from "../packages/core/package.json";
import { assertNativeHostBuilt, getNativeArtifactManifest } from "../packages/native/src/index.ts";

const repoRoot = resolve(import.meta.dir, "..");

export interface PackLinuxOptions {
  rootDir?: string,
  outputDir?: string,
  licensePath?: string
}

export function copyRootLicenseIfPresent(licensePath: string, stageDir: string): boolean {
  if(!existsSync(licensePath)) return false;
  cpSync(licensePath, join(stageDir, "LICENSE"));
  return true;
}

export async function packLinuxRelease(options: PackLinuxOptions = {}): Promise<string> {
  const root = options.rootDir ?? repoRoot;
  const output = options.outputDir ?? join(root, "out");
  const licensePath = options.licensePath ?? join(root, "LICENSE");
  const filename = `${core.name}-${core.version}-linux-x64.tgz`;
  const manifest = getNativeArtifactManifest();
  if(process.platform !== "linux" || process.arch !== "x64" || manifest?.platform !== "linux" ||
    manifest.arch !== "x64" || manifest.buildType !== "Release") {
    throw new Error("Run BUILD_TYPE=Release bun run build:native on Linux x64 before packing.");
  }

  const stage = mkdtempSync(join(tmpdir(), "partsandpatterns-pack-"));
  try {
    const runtime = join(stage, "native-runtime");
    mkdirSync(join(runtime, "src"), { recursive: true });
    mkdirSync(join(runtime, "dist"));
    mkdirSync(join(stage, "third-party"));
    mkdirSync(join(stage, "bin"));
    mkdirSync(output, { recursive: true });
    cpSync(join(root, "packages/core/src"), join(stage, "src"), { recursive: true });
    const launcher = join(stage, "bin/partsandpatterns");
    await Bun.write(launcher, "#!/usr/bin/env bun\nimport \"../src/cli/index.ts\";\n");
    chmodSync(launcher, 0o755);
    cpSync(join(root, "packages/native/src/index.ts"), join(runtime, "src/index.ts"));
    cpSync(assertNativeHostBuilt(), join(runtime, "dist", manifest.binary));
    cpSync(join(root, "packages/native/dist/artifact.json"), join(runtime, "dist/artifact.json"));
    copyRootLicenseIfPresent(licensePath, stage);

    const dependencySources = join(root, "packages/native/build/_deps");
    for(const [source, name] of [
      ["quickjs_ng-src/LICENSE", "QuickJS-NG.txt"],
      ["sdl3-src/LICENSE.txt", "SDL3.txt"],
      ["sdl3_image-src/LICENSE.txt", "SDL_image.txt"],
      ["cgltf-src/LICENSE", "cgltf.txt"]
    ] as const) {
      cpSync(join(dependencySources, source), join(stage, "third-party", name));
    }
    const stb = await Bun.file(join(dependencySources, "sdl3_image-src/src/stb_image.h")).text();
    const licenseStart = stb.lastIndexOf("This software is available under 2 licenses");
    if(licenseStart < 0) throw new Error("Could not find the stb_image license notice.");
    await Bun.write(join(stage, "third-party/stb_image.txt"), stb.slice(licenseStart, stb.lastIndexOf("*/")).trimEnd() + "\n");

    await Bun.write(join(stage, "package.json"), JSON.stringify({
      name: core.name,
      version: core.version,
      type: core.type,
      bin: { partsandpatterns: "./bin/partsandpatterns" },
      exports: core.exports,
      imports: { "#native-host": "./native-runtime/src/index.ts" },
      dependencies: { esbuild: core.dependencies.esbuild },
      os: ["linux"],
      cpu: ["x64"],
      libc: ["glibc"]
    }, null, 2) + "\n");

    const archivePath = join(output, filename);
    const pack = Bun.spawnSync(["bun", "pm", "pack", "--filename", archivePath, "--quiet"], {
      cwd: stage,
      stdout: "inherit",
      stderr: "inherit"
    });
    if(pack.exitCode !== 0) throw new Error("Could not pack the Linux release.");
    return archivePath;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if(import.meta.main) {
  await packLinuxRelease();
}
