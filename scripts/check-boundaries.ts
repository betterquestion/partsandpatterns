import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const repoRoot = resolve(import.meta.dir, "..");

// One-way module dependency DAG from README.md
export const ALLOWED_DEPS: Record<string, readonly string[]> = {
  math: [],
  ecs: ["math"],
  time: ["ecs"],
  platform: ["ecs"],
  native: ["platform"],
  cli: ["native"],
  app: ["ecs", "time", "platform"],
  transform: ["app", "ecs", "math", "platform"],
  assets: ["app", "ecs", "platform"],
  input: ["app", "ecs", "math", "platform"],
  render: ["app", "ecs", "math", "time", "assets", "transform", "platform"],
  audio: ["app", "ecs", "assets", "transform", "platform"],
  ui: ["app", "ecs", "math", "assets", "input", "render", "transform", "platform"],
  animation: ["app", "ecs", "math", "time", "assets", "transform", "render"],
  diagnostics: ["app", "ecs", "math", "time", "render", "platform", "input", "ui", "transform"]
};

const PACKAGE_SOURCE_DIRS = [
  "packages/core/src",
  "packages/native/src",
  "packages/physics-2d/src",
  "packages/physics-3d/src",
  "packages/physics-shared/src",
  "packages/upscaling/src"
] as const;

const BUN_SHEBANG_RE = /^#!\/usr\/bin\/env\s+bun\b/;

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if(!existsSync(dir)) return out;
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

function getSourceModuleName(coreSrc: string, filePath: string): string | null {
  const rel = relative(coreSrc, filePath).replaceAll("\\", "/");
  if(rel.startsWith("..") || rel === "") return null;
  const parts = rel.split("/");
  if(parts.length < 2) return null; // root index.ts
  return parts[0]!;
}

function getTargetModuleName(coreSrc: string, resolvedPath: string): string | null {
  const rel = relative(coreSrc, resolvedPath).replaceAll("\\", "/");
  if(rel.startsWith("..") || rel === "") return null;
  const parts = rel.split("/");
  if(parts.length >= 2) return parts[0]!;
  const single = parts[0]!;
  if(Object.hasOwn(ALLOWED_DEPS, single)) return single;
  if(existsSync(resolvedPath) && statSync(resolvedPath).isDirectory()) return single;
  return null;
}

function hasBunOnlyApi(filePath: string, content: string): boolean {
  if(BUN_SHEBANG_RE.test(content)) return true;

  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, false);
  let found = false;

  function visit(node: ts.Node) {
    if(found) return;

    if(
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Bun"
    ) {
      found = true;
      return;
    }

    if(
      ts.isPropertyAccessExpression(node) &&
      ts.isMetaProperty(node.expression) &&
      node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      node.name.text === "dir"
    ) {
      found = true;
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return found;
}

export function collectModuleSpecifiers(filePath: string, content: string): string[] {
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, false);
  const specifiers: string[] = [];

  function visit(node: ts.Node) {
    if(ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if(ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if(
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    } else if(
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text);
    } else if(ts.isCallExpression(node) && node.arguments.length > 0) {
      const firstArg = node.arguments[0]!;
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      const isRequireResolve =
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "require" &&
        node.expression.name.text === "resolve";

      if((isDynamicImport || isRequire || isRequireResolve) && ts.isStringLiteralLike(firstArg)) {
        specifiers.push(firstArg.text);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return specifiers;
}

export function checkBoundaries(rootDir = repoRoot) {
  const coreSrc = join(rootDir, "packages", "core", "src");
  const coreFiles = walkTsFiles(coreSrc);
  const packageFiles = PACKAGE_SOURCE_DIRS.flatMap(relDir => walkTsFiles(join(rootDir, relDir)));
  const violations: string[] = [];

  if(existsSync(coreSrc)) {
    for(const entry of readdirSync(coreSrc)) {
      const full = join(coreSrc, entry);
      if(statSync(full).isDirectory() && !Object.hasOwn(ALLOWED_DEPS, entry)) {
        const relDir = relative(rootDir, full).replaceAll("\\", "/");
        violations.push(`${relDir}: undeclared core module "${entry}" is missing from ALLOWED_DEPS`);
      }
    }
  }

  for(const file of packageFiles) {
    const content = readFileSync(file, "utf8");
    const relFile = relative(rootDir, file).replaceAll("\\", "/");
    if(hasBunOnlyApi(file, content)) {
      violations.push(`${relFile}: forbidden Bun-only API/shebang in end-user package source (use standard Node/ESM APIs)`);
    }
  }

  for(const file of coreFiles) {
    const fromModule = getSourceModuleName(coreSrc, file);
    const allowed = fromModule && Object.hasOwn(ALLOWED_DEPS, fromModule)
      ? ALLOWED_DEPS[fromModule]
      : undefined;

    const content = readFileSync(file, "utf8");
    const relFile = relative(rootDir, file).replaceAll("\\", "/");
    const isNativeHostAdapter =
      relFile.endsWith("platform/native-host.ts") ||
      fromModule === "native" ||
      fromModule === "cli";

    for(const spec of collectModuleSpecifiers(file, content)) {
      // Headless & QuickJS bundle invariant: no node:* or @partsandpatterns/native outside native host adapters
      if(!isNativeHostAdapter && (spec.startsWith("node:") || spec === "@partsandpatterns/native")) {
        const scope = fromModule ? `runtime module "${fromModule}"` : "core root entrypoint";
        violations.push(`${relFile}: forbidden host-only import "${spec}" in ${scope}`);
        continue;
      }

      if(!fromModule || !allowed || !spec.startsWith(".")) continue;
      const resolved = resolve(dirname(file), spec);
      const toModule = getTargetModuleName(coreSrc, resolved);
      if(!toModule || toModule === fromModule) continue;

      if(!allowed.includes(toModule)) {
        violations.push(
          `${relFile}: module "${fromModule}" cannot import from "${toModule}" (allowed: [${allowed.join(", ")}])`
        );
      }
    }
  }

  return {
    coreFiles: coreFiles.length,
    packageFiles: packageFiles.length,
    violations
  };
}

if(import.meta.main) {
  const result = checkBoundaries(repoRoot);
  if(result.violations.length > 0) {
    console.error("Module boundary violations detected:");
    for(const v of result.violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    `[boundaries] Checked ${result.coreFiles} files in packages/core/src (${result.packageFiles} package files total) — 0 violations.`
  );
}
