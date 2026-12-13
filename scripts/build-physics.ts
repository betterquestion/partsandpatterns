import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildCmake, configureCmake } from "./native-build.ts";

export function resolvePhysicsBuildType(envBuildType = process.env.BUILD_TYPE): string {
  const trimmed = envBuildType?.trim();
  return trimmed ? trimmed : "Release";
}

export function createPhysicsBuild(packageDir: string, dimension: "2d" | "3d") {
  const buildDir = join(packageDir, "build");
  const distDir = join(packageDir, "dist");
  const label = `[@partsandpatterns/physics-${dimension}]`;
  const target = `parts_and_patterns_physics${dimension}`;
  const libName = process.platform === "win32"
    ? `${target}.dll`
    : `lib${target}.${process.platform === "darwin" ? "dylib" : "so"}`;
  const legacyLibNames = [
    `libsdl_ts_physics${dimension}.so`,
    `libsdl_ts_physics${dimension}.dylib`,
    `libsdl_ts_physics${dimension}.dll`,
    `sdl_ts_physics${dimension}.dll`
  ];

  function configure() {
    const buildType = resolvePhysicsBuildType();
    return configureCmake(`${label} Configuring (${buildType})`, packageDir, buildDir, buildType);
  }

  async function build(jobs?: number) {
    const buildType = resolvePhysicsBuildType();
    await buildCmake(`${label} Building`, packageDir, buildDir, buildType, target, jobs);
    const candidates = [join(buildDir, libName), join(buildDir, buildType, libName)];
    const builtLibrary = candidates.find(candidate => existsSync(candidate));
    if(!builtLibrary) {
      throw new Error(`Could not find built ${libName}. Checked: ${candidates.join(", ")}`);
    }

    mkdirSync(distDir, { recursive: true });
    for(const legacy of legacyLibNames) {
      rmSync(join(distDir, legacy), { force: true });
    }
    const stagedLibrary = join(distDir, libName);
    copyFileSync(builtLibrary, stagedLibrary);
    console.log(`${label} Staged -> ${stagedLibrary}`);
  }

  return { configure, build };
}
