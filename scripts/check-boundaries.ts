import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const coreSrc = join(repoRoot, "packages", "core", "src");
const nativeSrc = join(repoRoot, "packages", "native", "src");

// One-way module dependency DAG from README.md
const ALLOWED_DEPS: Record<string, readonly string[]> = {
  math: [],
  ecs: ["math"],
  time: ["ecs"],
  platform: ["ecs"],
  native: ["platform"],
  cli: ["native"],
  app: ["ecs", "time", "platform"],
  transform: ["app", "ecs", "math"],
  assets: ["app", "ecs", "platform"],
  input: ["app", "ecs", "math", "platform"],
  render: ["app", "ecs", "math", "assets", "transform", "platform"],
  audio: ["app", "ecs", "assets", "transform", "platform"],
  ui: ["app", "ecs", "math", "input", "render", "transform", "platform"],
  animation: ["app", "ecs", "math", "time", "assets", "transform", "render"],
  diagnostics: ["app", "ecs", "math", "time", "render"]
};

const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for(const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if(st.isDirectory()) {
      walkTsFiles(full, out);
    } else if(entry.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function getModuleName(filePath: string): string | null {
  const rel = relative(coreSrc, filePath).replaceAll("\\", "/");
  const parts = rel.split("/");
  if(parts.length < 2) return null; // root index.ts
  return parts[0]!;
}

const files = walkTsFiles(coreSrc);
const nativeFiles = walkTsFiles(nativeSrc);
const violations: string[] = [];

const BUN_ONLY_RE = /\bBun\.|import\.meta\.dir|#!\/usr\/bin\/env\s+bun\b/;

for(const file of [...files, ...nativeFiles]) {
  const content = readFileSync(file, "utf8");
  const relFile = relative(repoRoot, file).replaceAll("\\", "/");
  if(BUN_ONLY_RE.test(content)) {
    violations.push(`${relFile}: forbidden Bun-only API/shebang in end-user package source (use standard Node/ESM APIs)`);
  }
}

for(const file of files) {
  const fromModule = getModuleName(file);
  if(!fromModule) continue;
  const allowed = ALLOWED_DEPS[fromModule];
  if(!allowed) continue;

  const content = readFileSync(file, "utf8");
  const relFile = relative(repoRoot, file).replaceAll("\\", "/");
  const isNativeHostAdapter =
    relFile.endsWith("platform/native-host.ts") ||
    fromModule === "native" ||
    fromModule === "cli";

  for(const match of content.matchAll(IMPORT_RE)) {
    const spec = match[1]!;

    // Headless & QuickJS bundle invariant: no node:* or @partsandpatterns/native outside native host adapters
    if(!isNativeHostAdapter && (spec.startsWith("node:") || spec === "@partsandpatterns/native")) {
      violations.push(`${relFile}: forbidden host-only import "${spec}" in runtime module "${fromModule}"`);
      continue;
    }

    if(!spec.startsWith(".")) continue;
    const resolved = resolve(dirname(file), spec);
    const toModule = getModuleName(resolved);
    if(!toModule || toModule === fromModule) continue;

    if(!allowed.includes(toModule)) {
      violations.push(
        `${relFile}: module "${fromModule}" cannot import from "${toModule}" (allowed: [${allowed.join(", ")}])`
      );
    }
  }
}

if(violations.length > 0) {
  console.error("Module boundary violations detected:");
  for(const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(`[boundaries] Checked ${files.length} files in packages/core/src — 0 violations.`);
