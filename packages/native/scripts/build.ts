import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dir, "..");
const buildDir = join(packageDir, "build");
const distDir = join(packageDir, "dist");

const isRelease = process.argv.includes("--release") || process.env.BUILD_TYPE === "Release";
const buildType = isRelease ? "Release" : "Debug";
const binaryName = process.platform === "win32" ? "sdl-ts-host.exe" : "sdl-ts-host";

function run(cmd: string[], cwd: string): void {
  const result = Bun.spawnSync(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit"
  });

  if(result.exitCode !== 0) {
    throw new Error(`Command failed (${result.exitCode}): ${cmd.join(" ")}`);
  }
}

const configureArgs = ["cmake", "-S", packageDir, "-B", buildDir, `-DCMAKE_BUILD_TYPE=${buildType}`];
if(Bun.which("ninja")) {
  configureArgs.push("-G", "Ninja");
}

console.log(`[@sdl-ts/native] Configuring (${buildType})...`);
run(configureArgs, packageDir);

console.log("[@sdl-ts/native] Building...");
run(["cmake", "--build", buildDir, "--config", buildType, "--target", "sdl-ts-host"], packageDir);

const candidatePaths = [
  join(buildDir, binaryName),
  join(buildDir, buildType, binaryName)
];
const builtBinary = candidatePaths.find(candidate => existsSync(candidate));
if(!builtBinary) {
  throw new Error(`Built native host binary not found. Checked: ${candidatePaths.join(", ")}`);
}

mkdirSync(distDir, { recursive: true });
const stagedBinary = join(distDir, binaryName);
copyFileSync(builtBinary, stagedBinary);
if(process.platform !== "win32") {
  chmodSync(stagedBinary, 0o755);
}

const manifest = {
  name: "sdl-ts-host",
  binary: binaryName,
  platform: process.platform,
  arch: process.arch,
  buildType,
  builtAt: new Date().toISOString()
};

writeFileSync(join(distDir, "artifact.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`[@sdl-ts/native] Staged artifact -> ${stagedBinary}`);
