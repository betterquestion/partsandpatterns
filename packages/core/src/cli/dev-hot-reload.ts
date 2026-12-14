import MagicString from "magic-string";
import { readFileSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import type { Loader, Plugin as EsbuildPlugin } from "esbuild";
import ts from "typescript";

const DEV_IDENTITY_CALLS = new Set([
  "defineResource",
  "defineEvent",
  "defineAssetType",
  "defineSystemSet",
  "fiberSlot",
  "state"
]);

const COMPONENT_FACTORY_METHODS = new Set([
  "Struct",
  "Tag",
  "Relation"
]);

function scriptKindForPath(filePath: string): ts.ScriptKind {
  const ext = extname(filePath).toLowerCase();
  if(ext === ".tsx") return ts.ScriptKind.TSX;
  if(ext === ".jsx") return ts.ScriptKind.JSX;
  if(ext === ".js" || ext === ".mjs" || ext === ".cjs") return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isDevIdentityCall(node: ts.Expression): node is ts.CallExpression {
  if(!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if(ts.isIdentifier(callee)) {
    return DEV_IDENTITY_CALLS.has(callee.text);
  }
  if(ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
    return callee.expression.text === "Component" && COMPONENT_FACTORY_METHODS.has(callee.name.text);
  }
  return false;
}

function unwrapDevIdentityCall(node: ts.Expression): ts.CallExpression | null {
  let current: ts.Expression = node;
  while(true) {
    if(
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    break;
  }
  return isDevIdentityCall(current) ? current : null;
}

export function isPathWithinDir(filePath: string, dirPath: string): boolean {
  const normFile = filePath.replaceAll("\\", "/");
  const normDir = dirPath.replaceAll("\\", "/").replace(/\/+$/, "");
  if(normDir.length === 0) return normFile.startsWith("/");
  return normFile === normDir || normFile.startsWith(`${normDir}/`);
}

/**
 * Dev-mode source transform: wraps top-level ECS identity declarations
 * (`Component.Struct`, `Component.Tag`, `defineResource`, `fiberSlot`, etc.)
 * with `__partsandpatternsDevBind("file#varName", () => ...)` so reloaded modules preserve
 * exact component/resource/slot identity regardless of debug names or ordering.
 */
export function devTransformUserSource(source: string, relFile: string, mapSource?: string): string {
  const normalizedFile = relFile.replaceAll("\\", "/");
  const sf = ts.createSourceFile(
    normalizedFile,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForPath(normalizedFile)
  );

  const edits: Array<{ start: number, end: number, prefix: string }> = [];

  for(const stmt of sf.statements) {
    if(!ts.isVariableStatement(stmt)) continue;
    for(const decl of stmt.declarationList.declarations) {
      if(!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const callNode = unwrapDevIdentityCall(decl.initializer);
      if(!callNode) continue;

      const start = callNode.getStart(sf);
      const end = callNode.getEnd();
      const key = `${normalizedFile}#${decl.name.text}`;
      edits.push({
        start,
        end,
        prefix: `globalThis.__partsandpatternsDevBind(${JSON.stringify(key)}, () => `
      });
    }
  }

  if(edits.length === 0) return source;

  const out = new MagicString(source);
  for(const edit of edits) {
    out.appendLeft(edit.start, edit.prefix);
    out.appendLeft(edit.end, ")");
  }
  if(!mapSource) return out.toString();
  const map = out.generateMap({ source: mapSource, hires: true });
  return out.toString() + "\n//# sourceMappingURL=" + map.toUrl();
}

/**
 * Generates the runtime dev-registry preamble injected once at initial dev boot.
 */
export function createDevRuntimePreamble(): string {
  return `
const __partsandpatternsDevRegistry = {
  entries: new Map(),
  needsFullReset: false
};

function __partsandpatternsSchemaSignature(val) {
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

globalThis.__partsandpatternsDevRegistry = __partsandpatternsDevRegistry;
globalThis.__partsandpatternsDevBind = function(key, factory) {
  const fresh = factory();
  const sig = __partsandpatternsSchemaSignature(fresh);
  const existing = __partsandpatternsDevRegistry.entries.get(key);
  if(existing) {
    if(existing.sig === sig) {
      return existing.value;
    }
    __partsandpatternsDevRegistry.entries.set(key, { value: fresh, sig });
    __partsandpatternsDevRegistry.needsFullReset = true;
    return fresh;
  }
  __partsandpatternsDevRegistry.entries.set(key, { value: fresh, sig });
  return fresh;
};
`;
}

export function readDevRuntimeModules(packageDir: string) {
  const manifest = JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf8")) as {
    name: string,
    exports: Record<string, unknown>
  };
  const modules = new Map<string, string>();
  for(const [subpath, target] of Object.entries(manifest.exports)) {
    // The native host helpers run in the CLI process, outside QuickJS.
    if(subpath === "./native" || typeof target !== "string" || subpath.includes("*")) continue;
    modules.set(manifest.name + subpath.slice(1), resolve(packageDir, target));
  }
  return modules;
}

/**
 * Populate the module registry once so startup and reload bundles use the same engine objects.
 */
export function createSharedModulesRegistration(modules: ReadonlyMap<string, string>): string {
  const imports: string[] = [];
  const props: string[] = [];
  for(const [spec, absPath] of modules) {
    const varName = `__m_${imports.length}`;
    imports.push(`import * as ${varName} from ${JSON.stringify(absPath)};`);
    props.push(`  ${JSON.stringify(spec)}: ${varName}`);
  }

  return `${imports.join("\n")}\nglobalThis.__partsandpatternsModules = {\n${props.join(",\n")}\n};\n`;
}

function loaderForPath(filePath: string): Loader {
  const ext = extname(filePath).toLowerCase();
  if(ext === ".tsx") return "tsx";
  if(ext === ".jsx") return "jsx";
  if(ext === ".js" || ext === ".mjs" || ext === ".cjs") return "js";
  return "ts";
}

/**
 * Share engine modules and preserve user-defined identities in dev bundles.
 */
export function createDevEsbuildPlugins(
  rootDir: string,
  coreSrcDir: string,
  modules: ReadonlyMap<string, string>
): EsbuildPlugin[] {
  const plugins: EsbuildPlugin[] = [{
    name: "partsandpatterns-shared-runtime",
    setup(build) {
      build.onResolve({ filter: /^partsandpatterns(\/.*)?$/ }, args => {
        if(!modules.has(args.path)) {
          throw new Error(`"${args.path}" is not available in the partsandpatterns dev game runtime.`);
        }
        return { path: args.path, namespace: "partsandpatterns-shared" };
      });
      build.onLoad({ filter: /.*/, namespace: "partsandpatterns-shared" }, args => ({
        contents: `module.exports = globalThis.__partsandpatternsModules[${JSON.stringify(args.path)}];`,
        loader: "js"
      }));
    }
  }];

  plugins.push({
    name: "partsandpatterns-dev-identity",
    setup(build) {
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, args => {
        const normPath = args.path.replaceAll("\\", "/");
        if(
          normPath.includes("/node_modules/") ||
          isPathWithinDir(normPath, coreSrcDir) ||
          !isPathWithinDir(normPath, rootDir)
        ) {
          return null;
        }
        const raw = readFileSync(args.path, "utf8");
        const rel = relative(rootDir, args.path);
        const transformed = devTransformUserSource(raw, rel, args.path);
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
