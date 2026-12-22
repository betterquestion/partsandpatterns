import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import core from "../packages/core/package.json";
import { assertNativeHostBuilt, getNativeArtifactManifest } from "../packages/native/src/index.ts";

const root = resolve(import.meta.dir, "..");
const output = join(root, "out");
const filename = `${core.name}-${core.version}-linux-x64.tgz`;
const manifest = getNativeArtifactManifest();
if(process.platform !== "linux" || process.arch !== "x64" || manifest?.platform !== "linux" ||
  manifest.arch !== "x64" || manifest.buildType !== "Release") {
  throw new Error("Run BUILD_TYPE=Release bun run build:native on Linux x64 before packing.");
}

/**
 * Stages what linking a host with a game's C modules needs: the static archives, and link.json
 * with the flags and libraries that CMake linked the host with.
 */
async function stageStaticHost(target: string): Promise<void> {
  const build = join(root, "packages/native/build");
  const rule = /^build partsandpatterns-host:.*\n((?:[ \t].*\n)+)/m.exec(readFileSync(join(build, "build.ninja"), "utf8"))?.[1];
  if(!rule) throw new Error("Could not find how the native host is linked.");
  function tokens(name: string): string[] {
    return (new RegExp(`^ *${name} = (.*)$`, "m").exec(rule!)?.[1] ?? "").split(/\s+/).filter(Boolean);
  }

  const archives = ["libpartsandpatterns-host-static.a"];
  const linkLibraries: string[] = [];
  for(const library of tokens("LINK_LIBRARIES")) {
    if(library.startsWith("-lgcc")) continue; // named by the local compiler, which adds its own
    if(library.startsWith("-")) {
      linkLibraries.push(library);
    } else if(isAbsolute(library)) {
      // The exact library the host loads is always installed. Development packages may not be.
      const dynamic = Bun.spawnSync(["readelf", "-d", library]).stdout.toString();
      const soname = /\(SONAME\).*\[(.+)\]/.exec(dynamic)?.[1];
      if(!soname) throw new Error(`Could not read the shared library name of ${library}.`);
      linkLibraries.push(`-l:${soname}`);
    } else {
      archives.push(library);
      linkLibraries.push(basename(library));
    }
  }
  for(const archive of archives) cpSync(join(build, archive), join(target, basename(archive)));
  await Bun.write(join(target, "link.json"), JSON.stringify({
    linkFlags: tokens("LINK_FLAGS").filter(flag => !flag.startsWith("-Wl,--dependency-file=")),
    linkLibraries
  }, null, 2) + "\n");
}

const stage = mkdtempSync(join(tmpdir(), "partsandpatterns-pack-"));
try {
  const runtime = join(stage, "native-runtime");
  mkdirSync(join(runtime, "src"), { recursive: true });
  mkdirSync(join(runtime, "dist"));
  mkdirSync(join(runtime, "include"));
  mkdirSync(join(runtime, "build"));
  mkdirSync(join(stage, "third-party"));
  mkdirSync(join(stage, "bin"));
  mkdirSync(output, { recursive: true });
  cpSync(join(root, "packages/core/src"), join(stage, "src"), { recursive: true });
  const launcher = join(stage, "bin/partsandpatterns");
  const tools = join(stage, "shader-tools");
  mkdirSync(tools);
  for(const name of ["naga", "glslangValidator", "spirv-cross"]) {
    const source = join(root, "packages/native/build/shader-tools", name);
    cpSync(source, join(tools, name), { dereference: true });
    chmodSync(join(tools, name), 0o755);
    cpSync(source + ".txt", join(stage, "third-party", name + ".txt"));
  }
  await Bun.write(launcher, "#!/usr/bin/env bun\nimport \"../src/cli/index.ts\";\n");
  chmodSync(launcher, 0o755);
  cpSync(join(root, "packages/native/src/index.ts"), join(runtime, "src/index.ts"));
  cpSync(assertNativeHostBuilt(), join(runtime, "dist", manifest.binary));
  cpSync(join(root, "packages/native/dist/artifact.json"), join(runtime, "dist/artifact.json"));
  for(const header of ["partsandpatterns.h", "partsandpatterns_c_abi.h"]) {
    cpSync(join(root, "packages/native/include", header), join(runtime, "include", header));
  }
  await stageStaticHost(join(runtime, "build"));
  cpSync(join(root, "packages/core/bin/pnp-c-mapper.mjs"), join(stage, "bin/pnp-c-mapper.mjs"));
  cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));
  cpSync(join(root, "packages/native/LICENSE-FSR1.txt"), join(stage, "third-party/FSR1.txt"));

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
    license: core.license,
    type: core.type,
    bin: { partsandpatterns: "./bin/partsandpatterns" },
    exports: core.exports,
    typescript: core.typescript,
    imports: { "#native-host": "./native-runtime/src/index.ts" },
    dependencies: {
      esbuild: core.dependencies.esbuild,
      "magic-string": core.dependencies["magic-string"],
      typescript: core.dependencies.typescript
    },
    os: ["linux"],
    cpu: ["x64"],
    libc: ["glibc"]
  }, null, 2) + "\n");

  const pack = Bun.spawnSync(["bun", "pm", "pack", "--filename", join(output, filename), "--quiet"], {
    cwd: stage,
    stdout: "inherit",
    stderr: "inherit"
  });
  if(pack.exitCode !== 0) throw new Error("Could not pack the Linux release.");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
