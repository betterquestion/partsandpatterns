import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertNativeHostBuilt } from "partsandpatterns/native";

export function getNativePhysicsPluginPath(pkgDir: string, dimension: "2d" | "3d"): string {
  const target = `parts_and_patterns_physics${dimension}`;
  const libName =
    process.platform === "darwin"
      ? `lib${target}.dylib`
      : process.platform === "win32"
        ? `${target}.dll`
        : `lib${target}.so`;
  return resolve(pkgDir, "dist", libName);
}

export async function runNativePhysicsScript<T>(
  pkgDir: string,
  dimension: "2d" | "3d",
  script: string,
  replacements?: Readonly<Record<string, string>>
): Promise<T> {
  const hostBin = assertNativeHostBuilt();
  const pluginPath = getNativePhysicsPluginPath(pkgDir, dimension);
  const workDir = mkdtempSync(join(pkgDir, ".tmp-test-"));
  try {
    const entryTs = join(workDir, "entry.ts");
    const bundleJs = join(workDir, "bundle.js");
    const pkgIndex = join(pkgDir, "src", "index.ts").replaceAll("\\", "/");
    const pkgBackend = join(pkgDir, "src", "backend.ts").replaceAll("\\", "/");
    const upper = dimension.toUpperCase();
    let source = script
      .replaceAll(`__PHYSICS${upper}_INDEX__`, pkgIndex)
      .replaceAll(`__PHYSICS${upper}_BACKEND__`, pkgBackend);
    if(replacements) {
      for(const [token, value] of Object.entries(replacements)) {
        source = source.replaceAll(token, value);
      }
    }
    writeFileSync(entryTs, source, "utf8");

    const built = await Bun.build({
      entrypoints: [entryTs],
      outdir: workDir,
      naming: "bundle.js",
      target: "browser",
      format: "iife"
    });
    if(!built.success) {
      throw new Error(`Bundle failed: ${built.logs.map(l => l.message).join("\n")}`);
    }

    const res = spawnSync(hostBin, ["--plugin", pluginPath, "--run", bundleJs], {
      encoding: "utf8"
    });
    if(res.status !== 0) {
      throw new Error(`Native host failed (${res.status}): ${res.stderr}\n${res.stdout}`);
    }
    const line = res.stdout.trim().split("\n").pop()!;
    return JSON.parse(line) as T;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
