import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertNativeHostBuilt } from "sdl-ts/native";

const exampleDir = resolve(import.meta.dir, "..");
const entryPath = join(exampleDir, "src", "main.ts");
const distDir = join(exampleDir, "dist");
const bundlePath = join(distDir, "game.bundle.js");

mkdirSync(distDir, { recursive: true });

const buildResult = await Bun.build({
  entrypoints: [entryPath],
  outdir: distDir,
  naming: "game.bundle.js",
  target: "browser",
  format: "iife"
});

if(!buildResult.success) {
  for(const log of buildResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

const hostBin = assertNativeHostBuilt();
const extraArgs = process.argv.slice(2);

const proc = Bun.spawnSync(
  [hostBin, "--title", "sdl-ts basic example", "--app", bundlePath, ...extraArgs],
  {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit"
  }
);

process.exit(proc.exitCode);
