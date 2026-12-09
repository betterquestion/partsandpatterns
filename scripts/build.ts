import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { buildHost, configureHost } from "../packages/native/scripts/build.ts";
import { physics2d } from "../packages/physics-2d/scripts/build.ts";
import { physics3d } from "../packages/physics-3d/scripts/build.ts";
import { runBuildStep } from "./native-build.ts";

const start = performance.now();
const nativeDir = resolve(import.meta.dir, "../packages/native");
const coreDir = resolve(import.meta.dir, "../packages/core");
const targets = [{ configure: configureHost, build: buildHost }, physics2d, physics3d];
const cpuCount = availableParallelism();
let pendingConfigurations = targets.length;
let previousBuild = Promise.resolve();

async function buildWhenConfigured(target: typeof targets[number]) {
  try {
    await target.configure();
  } finally {
    pendingConfigurations--;
  }
  // Leave a CPU for CMake probes while one package's compilation is running.
  const build = previousBuild.then(() => target.build(pendingConfigurations ? Math.max(1, cpuCount - 1) : cpuCount));
  // A failed package should not prevent other packages from finishing.
  previousBuild = build.catch(() => {});
  await build;
}

await runBuildStep("[build] Generating ABI", ["bun", "run", "codegen:abi"], nativeDir);
await runBuildStep("[build] Compiling shaders", ["bun", "run", "compile:shaders"], nativeDir);

const results = await Promise.allSettled([
  ...targets.map(buildWhenConfigured),
  runBuildStep("[partsandpatterns] Checking types", ["bun", "run", "build"], coreDir)
]);

const elapsed = ((performance.now() - start) / 1000).toFixed(1);
for(const result of results) {
  if(result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
}
console.log(`[build] ${process.exitCode ? "Failed after" : "Finished in"} ${elapsed}s`);
