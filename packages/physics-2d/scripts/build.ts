import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const buildDir = join(pkgDir, "build");
const distDir = join(pkgDir, "dist");

function run(cmd: string, args: string[]): void {
  const res = spawnSync(cmd, args, { cwd: pkgDir, stdio: "inherit" });
  if(res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

mkdirSync(buildDir, { recursive: true });
mkdirSync(distDir, { recursive: true });

console.log("[@sdl-ts/physics-2d] Configuring Box2D v3 native plugin...");
run("cmake", ["-S", pkgDir, "-B", buildDir, "-DCMAKE_BUILD_TYPE=Release"]);

console.log("[@sdl-ts/physics-2d] Building...");
run("cmake", ["--build", buildDir, "--parallel"]);

const libName =
  process.platform === "darwin"
    ? "libsdl_ts_physics2d.dylib"
    : process.platform === "win32"
      ? "sdl_ts_physics2d.dll"
      : "libsdl_ts_physics2d.so";

const candidates = [
  join(buildDir, libName),
  join(buildDir, "Release", libName)
];
const built = candidates.find(p => existsSync(p));
if(!built) {
  throw new Error(`Could not locate built ${libName} in ${buildDir}`);
}

const staged = join(distDir, libName);
copyFileSync(built, staged);
console.log(`[@sdl-ts/physics-2d] Staged -> ${staged}`);
