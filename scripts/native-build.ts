import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

export async function runBuildStep(label: string, args: string[], cwd: string, reportProgress = false) {
  console.log(`${label}...`);
  const start = performance.now();
  function elapsed() {
    return ((performance.now() - start) / 1000).toFixed(1);
  }
  const heartbeat = reportProgress ? setInterval(() => {
    console.log(`${label} still in progress (${elapsed()}s)`);
  }, 10_000) : undefined;

  try {
    const child = Bun.spawn(args, { cwd, stdout: "inherit", stderr: "inherit" });
    const exitCode = await child.exited;
    if(exitCode !== 0) throw new Error(`${label} failed (${child.signalCode ?? exitCode})`);
    console.log(`${label} finished in ${elapsed()}s`);
  } finally {
    clearInterval(heartbeat);
  }
}

export function configureCmake(label: string, packageDir: string, buildDir: string, buildType: string) {
  const args = ["cmake", "-S", packageDir, "-B", buildDir, `-DCMAKE_BUILD_TYPE=${buildType}`, "-DFETCHCONTENT_QUIET=OFF"];
  if(!existsSync(join(buildDir, "CMakeCache.txt")) && !process.env.CMAKE_GENERATOR && Bun.which("ninja")) {
    args.push("-G", "Ninja");
  }
  return runBuildStep(label, args, packageDir, true);
}

export function buildCmake(label: string, packageDir: string, buildDir: string, buildType: string, target: string, jobs = availableParallelism()) {
  const args = ["cmake", "--build", buildDir, "--config", buildType, "--target", target];
  if(!process.env.CMAKE_BUILD_PARALLEL_LEVEL) {
    args.push("--parallel", String(jobs));
  }
  return runBuildStep(label, args, packageDir);
}
