import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildCmake, configureCmake } from "../../../scripts/native-build.ts";

const packageDir = resolve(import.meta.dir, "..");
const buildDir = join(packageDir, "build");
const distDir = join(packageDir, "dist");

const isRelease = process.argv.includes("--release") || process.env.BUILD_TYPE === "Release";
const buildType = isRelease ? "Release" : "Debug";
const binaryName = process.platform === "win32" ? "partsandpatterns-host.exe" : "partsandpatterns-host";

export function configureHost() {
  return configureCmake(`[@partsandpatterns/native] Configuring (${buildType})`, packageDir, buildDir, buildType);
}

export async function buildHost(jobs?: number) {
  await buildCmake("[@partsandpatterns/native] Building", packageDir, buildDir, buildType, "partsandpatterns-host", jobs);
  await buildCmake("[@partsandpatterns/native] Building static host archive", packageDir, buildDir, buildType, "partsandpatterns-host-static", jobs);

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
    name: "partsandpatterns-host",
    binary: binaryName,
    platform: process.platform,
    arch: process.arch,
    buildType,
    builtAt: new Date().toISOString()
  };

  writeFileSync(join(distDir, "artifact.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`[@partsandpatterns/native] Staged artifact -> ${stagedBinary}`);
}

if(import.meta.main) {
  await configureHost();
  await buildHost();
}
