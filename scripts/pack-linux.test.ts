import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "partsandpatterns-pack-test-"));
  tempDirs.push(dir);
  return dir;
}

function createFixtureRepo(options: { includeLicense?: boolean } = {}): {
  dir: string,
  archivePath: string
} {
  const { includeLicense = true } = options;
  const dir = createTempDir();

  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "packages/core/src/cli"), { recursive: true });
  mkdirSync(join(dir, "packages/native/src"), { recursive: true });
  mkdirSync(join(dir, "packages/native/dist"), { recursive: true });
  mkdirSync(join(dir, "packages/native/build/_deps/quickjs_ng-src"), { recursive: true });
  mkdirSync(join(dir, "packages/native/build/_deps/sdl3-src"), { recursive: true });
  mkdirSync(join(dir, "packages/native/build/_deps/sdl3_image-src/src"), { recursive: true });
  mkdirSync(join(dir, "packages/native/build/_deps/cgltf-src"), { recursive: true });

  cpSync(join(repoRoot, "scripts/pack-linux.ts"), join(dir, "scripts/pack-linux.ts"));
  cpSync(join(repoRoot, "packages/core/package.json"), join(dir, "packages/core/package.json"));
  cpSync(join(repoRoot, "packages/native/src/index.ts"), join(dir, "packages/native/src/index.ts"));
  cpSync(join(repoRoot, "packages/native/LICENSE-FSR1.txt"), join(dir, "packages/native/LICENSE-FSR1.txt"));
  if(includeLicense) {
    cpSync(join(repoRoot, "LICENSE"), join(dir, "LICENSE"));
  }

  writeFileSync(join(dir, "packages/core/src/cli/index.ts"), "export {};\n", "utf8");
  const tools = join(dir, "packages/native/build/shader-tools");
  mkdirSync(tools);
  for(const name of ["naga", "glslangValidator", "spirv-cross"]) {
    writeFileSync(join(tools, name), "#!/bin/sh\necho " + name + "\n");
    writeFileSync(join(tools, name + ".txt"), name + " notice");
  }
  const fakeHost = join(dir, "packages/native/dist/partsandpatterns-host");
  writeFileSync(fakeHost, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(fakeHost, 0o755);
  writeFileSync(join(dir, "packages/native/dist/artifact.json"), JSON.stringify({
    name: "partsandpatterns-host",
    binary: "partsandpatterns-host",
    platform: "linux",
    arch: "x64",
    buildType: "Release",
    builtAt: "2026-01-01T00:00:00.000Z"
  }, null, 2) + "\n", "utf8");

  writeFileSync(join(dir, "packages/native/build/_deps/quickjs_ng-src/LICENSE"), "QuickJS-NG License\n", "utf8");
  writeFileSync(join(dir, "packages/native/build/_deps/sdl3-src/LICENSE.txt"), "SDL3 License\n", "utf8");
  writeFileSync(join(dir, "packages/native/build/_deps/sdl3_image-src/LICENSE.txt"), "SDL_image License\n", "utf8");
  writeFileSync(join(dir, "packages/native/build/_deps/cgltf-src/LICENSE"), "cgltf License\n", "utf8");
  writeFileSync(
    join(dir, "packages/native/build/_deps/sdl3_image-src/src/stb_image.h"),
    "/*\nThis software is available under 2 licenses -- choose whichever you prefer.\nMIT or Public Domain.\n*/\n",
    "utf8"
  );

  mkdirSync(join(dir, "packages/core/bin"));
  cpSync(join(repoRoot, "packages/core/bin/pnp-c-mapper.mjs"), join(dir, "packages/core/bin/pnp-c-mapper.mjs"));
  mkdirSync(join(dir, "packages/native/include"));
  for(const header of ["partsandpatterns.h", "partsandpatterns_c_abi.h"]) {
    cpSync(join(repoRoot, "packages/native/include", header), join(dir, "packages/native/include", header));
  }
  const build = join(dir, "packages/native/build");
  for(const archive of ["libpartsandpatterns-host-static.a", "libhost-services.a", "_deps/libqjs.a"]) {
    writeFileSync(join(build, archive), archive);
  }
  const libc = readFileSync("/proc/self/maps", "utf8").match(/\/\S*\/libc\.so\.6/)?.[0];
  writeFileSync(join(build, "build.ninja"), [
    "build other: RULE",
    "  LINK_LIBRARIES = -lwrong",
    "build partsandpatterns-host: RULE main.o",
    "  LINK_FLAGS = -pthread -Wl,--dependency-file=link.d",
    `  LINK_LIBRARIES = libhost-services.a  _deps/libqjs.a  ${libc}  -lm  -lgcc_s_asneeded`,
    "",
    ""
  ].join("\n"));

  const corePkg = JSON.parse(readFileSync(join(repoRoot, "packages/core/package.json"), "utf8")) as {
    name: string,
    version: string
  };
  const archivePath = join(dir, "out", `${corePkg.name}-${corePkg.version}-linux-x64.tgz`);
  return { dir, archivePath };
}

function readTarEntry(archivePath: string, entryPath: string): Buffer {
  const result = Bun.spawnSync(["tar", "-xOf", archivePath, entryPath], {
    stdout: "pipe",
    stderr: "pipe"
  });
  expect(result.exitCode).toBe(0);
  return Buffer.from(result.stdout);
}

afterEach(() => {
  while(tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("scripts/pack-linux", () => {
  it("has root MIT LICENSE and MIT license metadata in workspace packages", () => {
    const licenseText = readFileSync(join(repoRoot, "LICENSE"), "utf8");
    expect(licenseText).toContain("MIT License");
    expect(licenseText).toContain("Copyright (c) 2026 betterquestion");

    for(const relPath of [
      "package.json",
      "packages/core/package.json",
      "packages/native/package.json",
      "packages/physics-2d/package.json",
      "packages/physics-3d/package.json"
    ]) {
      const pkg = JSON.parse(readFileSync(join(repoRoot, relPath), "utf8")) as { license?: string };
      expect(pkg.license).toBe("MIT");
    }
  });

  it.skipIf(process.platform !== "linux" || process.arch !== "x64")(
    "packs root LICENSE bytes, MIT package metadata, and third-party notices via subprocess",
    () => {
      const { dir, archivePath } = createFixtureRepo();
      const result = Bun.spawnSync(["bun", join(dir, "scripts/pack-linux.ts")], {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe"
      });
      expect(result.exitCode).toBe(0);
      expect(existsSync(archivePath)).toBe(true);

      for(const name of ["naga", "glslangValidator", "spirv-cross"]) {
        expect(readTarEntry(archivePath, "package/shader-tools/" + name).toString()).toContain("echo " + name);
        expect(readTarEntry(archivePath, "package/third-party/" + name + ".txt").toString()).toBe(name + " notice");
      }

      const expectedLicense = readFileSync(join(repoRoot, "LICENSE"));
      const archivedLicense = readTarEntry(archivePath, "package/LICENSE");
      expect(archivedLicense.equals(expectedLicense)).toBe(true);

      const archivedPkg = JSON.parse(readTarEntry(archivePath, "package/package.json").toString("utf8")) as {
        name: string,
        license: string,
        dependencies: Record<string, string>,
        typescript: { contentMapper: { exec: string[] } }
      };
      expect(archivedPkg.name).toBe("partsandpatterns");
      expect(archivedPkg.license).toBe("MIT");
      expect(archivedPkg.dependencies.esbuild).toBeTruthy();

      // What importing C modules needs.
      expect(readTarEntry(archivePath, join("package", archivedPkg.typescript.contentMapper.exec[1]!)).length).toBeGreaterThan(0);
      for(const header of ["partsandpatterns.h", "partsandpatterns_c_abi.h"]) {
        expect(readTarEntry(archivePath, "package/native-runtime/include/" + header).length).toBeGreaterThan(0);
      }
      for(const archive of ["libpartsandpatterns-host-static.a", "libhost-services.a", "libqjs.a"]) {
        expect(readTarEntry(archivePath, "package/native-runtime/build/" + archive).toString()).toContain(archive);
      }
      expect(JSON.parse(readTarEntry(archivePath, "package/native-runtime/build/link.json").toString())).toEqual({
        linkFlags: ["-pthread"],
        linkLibraries: ["libhost-services.a", "libqjs.a", "-l:libc.so.6", "-lm"]
      });

      for(const notice of [
        "package/third-party/QuickJS-NG.txt",
        "package/third-party/FSR1.txt",
        "package/third-party/SDL3.txt",
        "package/third-party/SDL_image.txt",
        "package/third-party/cgltf.txt",
        "package/third-party/stb_image.txt"
      ]) {
        expect(readTarEntry(archivePath, notice).toString("utf8").trim().length).toBeGreaterThan(0);
      }
    }
  );

  it.skipIf(process.platform !== "linux" || process.arch !== "x64")(
    "fails cleanly when root LICENSE is missing",
    () => {
      const { dir } = createFixtureRepo({ includeLicense: false });
      const result = Bun.spawnSync(["bun", join(dir, "scripts/pack-linux.ts")], {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe"
      });
      expect(result.exitCode).not.toBe(0);
    }
  );
});
