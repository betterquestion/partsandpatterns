#!/usr/bin/env node
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const entryPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli", "c-content-mapper.ts");

async function main() {
  let mod;
  if(process.features?.typescript) {
    mod = await import("../src/cli/c-content-mapper.ts");
  } else {
    // Fallback for Node versions without built-in TypeScript type stripping.
    const require = createRequire(import.meta.url);
    const { buildSync } = require("esbuild");
    const bundled = buildSync({
      entryPoints: [entryPath],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "es2022",
      write: false,
      logLevel: "silent"
    });
    const code = bundled.outputFiles[0].text;
    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
    mod = await import(dataUrl);
  }
  mod.runContentMapperServer();
}

await main();
