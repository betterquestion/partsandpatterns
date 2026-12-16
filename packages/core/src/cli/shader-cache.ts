import { createHash } from "node:crypto";
import { accessSync, constants, mkdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "./helpers.ts";

const bundled = fileURLToPath(new URL("../../shader-tools/", import.meta.url));

export function shaderTool(name: string) {
  const binary = process.platform === "win32" ? name + ".exe" : name;
  for(const dir of [bundled, ...(process.env.PATH ?? "").split(delimiter)]) {
    if(!dir) continue;
    const path = resolve(dir, binary);
    try {
      accessSync(path, constants.X_OK);
      if(statSync(path).isFile()) return path;
    } catch {
      // Keep looking through PATH.
    }
  }
  throw new Error("Missing shader compiler tool: " + name);
}

function digest(data: string | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

// Compute this lazily, once per plugin. Games without WGSL need no tools.
export function shaderFingerprint(target: string) {
  const tools = ["naga", "glslangValidator", "spirv-cross"];
  if(target === "dxil" || target === "all") tools.push("dxc");
  const pipeline = readFileSync(new URL("./wgsl.ts", import.meta.url));
  return digest(JSON.stringify([target, digest(pipeline), ...tools.map(name => digest(readFileSync(shaderTool(name))))]));
}

export function shaderKey(fingerprint: string, compute: boolean, source: Uint8Array) {
  return digest(fingerprint + (compute ? ":compute:" : ":graphics:") + digest(source));
}

// Only store JSON shader data. Dev registry code contains the importing file's
// path and must be generated separately even for identical shader sources.
export function cachedShader(directory: string, key: string, compile: () => string) {
  const path = join(directory, key + ".json");
  try {
    const entry = JSON.parse(readFileSync(path, "utf8"));
    const json = JSON.stringify(entry.data);
    if(entry.checksum === digest(key + json)) return json;
  } catch {
    // A missing, truncated or unreadable entry is a cache miss.
  }
  const json = compile();
  try {
    mkdirSync(directory, { recursive: true });
    writeFileAtomic(path, JSON.stringify({ checksum: digest(key + json), data: JSON.parse(json) }));
  } catch {
    // Read-only projects can still compile and run.
  }
  return json;
}
