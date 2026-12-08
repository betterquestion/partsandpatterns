import { readFileSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import type { Loader, Plugin as EsbuildPlugin } from "esbuild";

const DEV_BIND_DECL_RE =
  /^(\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*)(Component\.(?:Struct|Tag|Relation)|defineResource|defineEvent|defineAssetType|defineSystemSet|fiberSlot|state)(\s*(?:<[^>]*>)?\s*\()/gm;

/**
 * Find the matching closing parenthesis for the `(` at `openParenIdx`, skipping
 * strings, template literals, and comments.
 */
function findMatchingParen(src: string, openParenIdx: number): number {
  let depth = 0;
  let i = openParenIdx;
  while(i < src.length) {
    const ch = src[i]!;
    if(ch === "'" || ch === "\"" || ch === "`") {
      const quote = ch;
      i++;
      while(i < src.length) {
        if(src[i] === "\\") {
          i += 2;
          continue;
        }
        if(src[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if(ch === "/" && src[i + 1] === "/") {
      i += 2;
      while(i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if(ch === "/" && src[i + 1] === "*") {
      i += 2;
      while(i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if(ch === "(") {
      depth++;
    } else if(ch === ")") {
      depth--;
      if(depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/**
 * Dev-mode source transform: wraps top-level ECS identity declarations
 * (`Component.Struct`, `Component.Tag`, `defineResource`, `fiberSlot`, etc.)
 * with `__tsdlDevBind("file#varName", () => ...)` so reloaded modules preserve
 * exact component/resource/slot identity regardless of debug names or ordering.
 */
export function devTransformUserSource(source: string, relFile: string): string {
  const normalizedFile = relFile.replaceAll("\\", "/");
  let out = "";
  let cursor = 0;

  DEV_BIND_DECL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while((match = DEV_BIND_DECL_RE.exec(source)) !== null) {
    const fullStart = match.index;
    const prefix = match[1]!;
    const varName = match[2]!;
    const callExprStart = fullStart + prefix.length;
    const openParenIdx = fullStart + match[0].length - 1;
    const closeParenIdx = findMatchingParen(source, openParenIdx);
    if(closeParenIdx === -1) continue;

    const callExpr = source.slice(callExprStart, closeParenIdx + 1);
    const key = `${normalizedFile}#${varName}`;

    out += source.slice(cursor, callExprStart);
    out += `globalThis.__tsdlDevBind(${JSON.stringify(key)}, () => ${callExpr})`;
    cursor = closeParenIdx + 1;
    DEV_BIND_DECL_RE.lastIndex = cursor;
  }

  if(cursor === 0) return source;
  out += source.slice(cursor);
  return out;
}

/**
 * Generates the runtime dev-registry preamble injected once at initial dev boot.
 */
export function createDevRuntimePreamble(): string {
  return `
const __tsdlDevRegistry = {
  entries: new Map(),
  needsFullReset: false
};

function __tsdlSchemaSignature(val) {
  if(!val || (typeof val !== "object" && typeof val !== "function")) return "primitive";
  const kind = val.__kind || "unknown";
  if(kind === "struct" && val.schema && Array.isArray(val.fieldNames)) {
    const parts = [];
    for(let i = 0; i < val.fieldNames.length; i++) {
      const fname = val.fieldNames[i];
      const desc = val.schema[fname];
      parts.push(fname + ":" + (desc && desc.kind ? desc.kind : "unknown"));
    }
    return "struct:" + parts.join(",");
  }
  if(kind === "relation") {
    return "relation:" + (val.onTargetDespawn || "");
  }
  if(kind === "fiber-slot") {
    return "fiber-slot:" + (val.onConflict || "");
  }
  return String(kind);
}

globalThis.__tsdlDevRegistry = __tsdlDevRegistry;
globalThis.__tsdlDevBind = function(key, factory) {
  const fresh = factory();
  const sig = __tsdlSchemaSignature(fresh);
  const existing = __tsdlDevRegistry.entries.get(key);
  if(existing) {
    if(existing.sig === sig) {
      return existing.value;
    }
    __tsdlDevRegistry.entries.set(key, { value: fresh, sig });
    __tsdlDevRegistry.needsFullReset = true;
    return fresh;
  }
  __tsdlDevRegistry.entries.set(key, { value: fresh, sig });
  return fresh;
};
`;
}

export const TSDL_SUBPATH_MODULES = [
  "sdl-ts",
  "sdl-ts/app",
  "sdl-ts/assets",
  "sdl-ts/audio",
  "sdl-ts/diagnostics",
  "sdl-ts/ecs",
  "sdl-ts/input",
  "sdl-ts/math",
  "sdl-ts/platform",
  "sdl-ts/render",
  "sdl-ts/time",
  "sdl-ts/transform",
  "sdl-ts/ui"
] as const;

/**
 * Generates imports that populate `globalThis.__tsdlModules` so reload bundles
 * share the exact same engine runtime instance instead of bundling a second copy.
 */
export function createSharedModulesRegistration(coreSrcDir: string): string {
  const mapEntries: Array<{ spec: string, varName: string, absPath: string }> = [
    { spec: "sdl-ts", varName: "__m_root", absPath: resolve(coreSrcDir, "index.ts") },
    { spec: "sdl-ts/app", varName: "__m_app", absPath: resolve(coreSrcDir, "app", "index.ts") },
    { spec: "sdl-ts/assets", varName: "__m_assets", absPath: resolve(coreSrcDir, "assets", "index.ts") },
    { spec: "sdl-ts/audio", varName: "__m_audio", absPath: resolve(coreSrcDir, "audio", "index.ts") },
    { spec: "sdl-ts/diagnostics", varName: "__m_diag", absPath: resolve(coreSrcDir, "diagnostics", "index.ts") },
    { spec: "sdl-ts/ecs", varName: "__m_ecs", absPath: resolve(coreSrcDir, "ecs", "index.ts") },
    { spec: "sdl-ts/input", varName: "__m_input", absPath: resolve(coreSrcDir, "input", "index.ts") },
    { spec: "sdl-ts/math", varName: "__m_math", absPath: resolve(coreSrcDir, "math", "index.ts") },
    { spec: "sdl-ts/platform", varName: "__m_platform", absPath: resolve(coreSrcDir, "platform", "index.ts") },
    { spec: "sdl-ts/render", varName: "__m_render", absPath: resolve(coreSrcDir, "render", "index.ts") },
    { spec: "sdl-ts/time", varName: "__m_time", absPath: resolve(coreSrcDir, "time", "index.ts") },
    { spec: "sdl-ts/transform", varName: "__m_transform", absPath: resolve(coreSrcDir, "transform", "index.ts") },
    { spec: "sdl-ts/ui", varName: "__m_ui", absPath: resolve(coreSrcDir, "ui", "index.ts") }
  ];

  const imports = mapEntries
    .map(e => `import * as ${e.varName} from ${JSON.stringify(e.absPath)};`)
    .join("\n");
  const props = mapEntries
    .map(e => `  ${JSON.stringify(e.spec)}: ${e.varName}`)
    .join(",\n");

  return `${imports}\nglobalThis.__tsdlModules = {\n${props}\n};\n`;
}

function loaderForPath(filePath: string): Loader {
  const ext = extname(filePath).toLowerCase();
  if(ext === ".tsx") return "tsx";
  if(ext === ".jsx") return "jsx";
  if(ext === ".js" || ext === ".mjs" || ext === ".cjs") return "js";
  return "ts";
}

/**
 * Creates esbuild plugins for `tsdl dev`:
 * 1. Instruments user source files with `__tsdlDevBind` stable identity wrappers.
 * 2. When `isReload` is true, redirects all `sdl-ts` / `sdl-ts/*` imports to the
 *    live engine modules exposed on `globalThis.__tsdlModules`.
 */
export function createDevEsbuildPlugins(rootDir: string, coreSrcDir: string, isReload: boolean): EsbuildPlugin[] {
  const normCore = coreSrcDir.replaceAll("\\", "/");
  const normRoot = rootDir.replaceAll("\\", "/");

  const plugins: EsbuildPlugin[] = [];

  if(isReload) {
    plugins.push({
      name: "tsdl-shared-runtime",
      setup(build) {
        build.onResolve({ filter: /^sdl-ts(\/.*)?$/ }, args => ({
          path: args.path,
          namespace: "tsdl-shared"
        }));
        build.onLoad({ filter: /.*/, namespace: "tsdl-shared" }, args => ({
          contents: `module.exports = globalThis.__tsdlModules[${JSON.stringify(args.path)}];`,
          loader: "js"
        }));
      }
    });
  }

  plugins.push({
    name: "tsdl-dev-identity",
    setup(build) {
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, args => {
        const normPath = args.path.replaceAll("\\", "/");
        if(
          normPath.includes("/node_modules/") ||
          normPath.startsWith(normCore) ||
          !normPath.startsWith(normRoot)
        ) {
          return null;
        }
        const raw = readFileSync(args.path, "utf8");
        const rel = relative(rootDir, args.path);
        const transformed = devTransformUserSource(raw, rel);
        if(transformed === raw) return null;
        return {
          contents: transformed,
          loader: loaderForPath(args.path)
        };
      });
    }
  });

  return plugins;
}
