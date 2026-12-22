import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createScanner, LanguageVariant, SyntaxKind } from "typescript/ast";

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

const EXAMPLE_SCRIPTS = {
  start: "bun partsandpatterns",
  build: "bun partsandpatterns build"
} as const;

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

interface ScannedToken {
  kind: SyntaxKind,
  text: string,
  value: string,
  isIdentifier: boolean,
  parenClosedControl: boolean
}

const REGEX_PRECEDING_KEYWORDS = new Set<SyntaxKind>([
  SyntaxKind.ReturnKeyword,
  SyntaxKind.ThrowKeyword,
  SyntaxKind.CaseKeyword,
  SyntaxKind.InKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.TypeOfKeyword,
  SyntaxKind.VoidKeyword,
  SyntaxKind.DeleteKeyword,
  SyntaxKind.NewKeyword,
  SyntaxKind.YieldKeyword,
  SyntaxKind.AwaitKeyword,
  SyntaxKind.OfKeyword,
  SyntaxKind.DoKeyword,
  SyntaxKind.ElseKeyword,
  SyntaxKind.ExportKeyword,
  SyntaxKind.DefaultKeyword
]);

const NON_REGEX_TOKENS = new Set<SyntaxKind>([
  SyntaxKind.Identifier,
  SyntaxKind.PrivateIdentifier,
  SyntaxKind.ThisKeyword,
  SyntaxKind.SuperKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.PlusPlusToken,
  SyntaxKind.MinusMinusToken
]);

const CONTROL_PAREN_KEYWORDS = new Set<SyntaxKind>([
  SyntaxKind.IfKeyword,
  SyntaxKind.ForKeyword,
  SyntaxKind.WhileKeyword,
  SyntaxKind.WithKeyword
]);

const MODULE_HEADER_TERMINATORS = new Set<SyntaxKind>([
  SyntaxKind.SemicolonToken,
  SyntaxKind.EqualsToken,
  SyntaxKind.FunctionKeyword,
  SyntaxKind.ClassKeyword,
  SyntaxKind.ConstKeyword,
  SyntaxKind.LetKeyword,
  SyntaxKind.VarKeyword,
  SyntaxKind.InterfaceKeyword,
  SyntaxKind.EnumKeyword,
  SyntaxKind.NamespaceKeyword,
  SyntaxKind.ModuleKeyword,
  SyntaxKind.AbstractKeyword,
  SyntaxKind.AsyncKeyword,
  SyntaxKind.DeclareKeyword,
  SyntaxKind.DefaultKeyword
]);

function isStringLiteralLikeKind(kind: SyntaxKind): boolean {
  return kind === SyntaxKind.StringLiteral || kind === SyntaxKind.NoSubstitutionTemplateLiteral;
}

function isPropertyAccessBefore(tokens: readonly ScannedToken[], index: number): boolean {
  const prev = index > 0 ? tokens[index - 1] : undefined;
  return prev?.kind === SyntaxKind.DotToken || prev?.kind === SyntaxKind.QuestionDotToken;
}

function canStartRegex(prev: ScannedToken | undefined, prevWasPropAccess: boolean): boolean {
  if(!prev) return true;
  if(prev.parenClosedControl) return true;
  if(prevWasPropAccess) return false;
  if(REGEX_PRECEDING_KEYWORDS.has(prev.kind)) return true;
  if(prev.isIdentifier || NON_REGEX_TOKENS.has(prev.kind)) return false;
  return true;
}

function scanTokens(filePath: string, content: string): ScannedToken[] {
  const lower = filePath.toLowerCase();
  const variant = lower.endsWith(".tsx") || lower.endsWith(".jsx")
    ? LanguageVariant.JSX
    : LanguageVariant.Standard;
  const scanner = createScanner(true, variant, content);
  const tokens: ScannedToken[] = [];
  const templateBraceStack: number[] = [];
  const parenIsControl: boolean[] = [];
  let braceDepth = 0;
  let prev: ScannedToken | undefined;
  let prevPrevKind: SyntaxKind = SyntaxKind.Unknown;

  while(true) {
    let kind = scanner.scan();
    if(kind === SyntaxKind.EndOfFile) break;

    const prevWasPropAccess = prevPrevKind === SyntaxKind.DotToken || prevPrevKind === SyntaxKind.QuestionDotToken;

    if(kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) {
      if(canStartRegex(prev, prevWasPropAccess)) {
        kind = scanner.reScanSlashToken();
      }
    } else if(kind === SyntaxKind.TemplateHead) {
      templateBraceStack.push(braceDepth);
      braceDepth++;
    } else if(kind === SyntaxKind.OpenBraceToken) {
      braceDepth++;
    } else if(kind === SyntaxKind.CloseBraceToken) {
      if(templateBraceStack.length > 0 && braceDepth - 1 === templateBraceStack[templateBraceStack.length - 1]) {
        kind = scanner.reScanTemplateToken(false);
        if(kind === SyntaxKind.TemplateTail) {
          templateBraceStack.pop();
          braceDepth--;
        }
      } else {
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }

    let parenClosedControl = false;
    if(kind === SyntaxKind.OpenParenToken) {
      const isControl = prev !== undefined && !prevWasPropAccess && CONTROL_PAREN_KEYWORDS.has(prev.kind);
      parenIsControl.push(isControl);
    } else if(kind === SyntaxKind.CloseParenToken) {
      parenClosedControl = Boolean(parenIsControl.pop());
    }

    const token: ScannedToken = {
      kind,
      text: scanner.getTokenText(),
      value: isStringLiteralLikeKind(kind) ? scanner.getTokenValue() : "",
      isIdentifier: scanner.isIdentifier(),
      parenClosedControl
    };
    tokens.push(token);
    prevPrevKind = prev ? prev.kind : SyntaxKind.Unknown;
    prev = token;
  }

  return tokens;
}

function hasBunOnlyApi(filePath: string, content: string): boolean {
  if(BUN_SHEBANG_RE.test(content)) return true;

  const tokens = scanTokens(filePath, content);
  for(let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if(isPropertyAccessBefore(tokens, i)) continue;

    if(tok.kind === SyntaxKind.Identifier && tok.text === "Bun") {
      const next = tokens[i + 1];
      if(
        next?.kind === SyntaxKind.DotToken ||
        next?.kind === SyntaxKind.QuestionDotToken ||
        next?.kind === SyntaxKind.OpenBracketToken
      ) {
        return true;
      }
    }

    if(
      tok.kind === SyntaxKind.ImportKeyword &&
      tokens[i + 1]?.kind === SyntaxKind.DotToken &&
      tokens[i + 2]?.kind === SyntaxKind.Identifier &&
      tokens[i + 2]?.text === "meta" &&
      (tokens[i + 3]?.kind === SyntaxKind.DotToken || tokens[i + 3]?.kind === SyntaxKind.QuestionDotToken) &&
      tokens[i + 4]?.kind === SyntaxKind.Identifier &&
      tokens[i + 4]?.text === "dir"
    ) {
      return true;
    }
  }

  return false;
}

export function collectModuleSpecifiers(filePath: string, content: string): string[] {
  const tokens = scanTokens(filePath, content);
  const specifiers: string[] = [];

  let inModuleHeader = false;
  let headerBraceDepth = 0;

  for(let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const propAccess = isPropertyAccessBefore(tokens, i);

    if(inModuleHeader) {
      if(tok.kind === SyntaxKind.OpenBraceToken) {
        headerBraceDepth++;
      } else if(tok.kind === SyntaxKind.CloseBraceToken) {
        headerBraceDepth = Math.max(0, headerBraceDepth - 1);
      } else if(headerBraceDepth === 0) {
        if(MODULE_HEADER_TERMINATORS.has(tok.kind)) {
          inModuleHeader = false;
        } else if(tok.kind === SyntaxKind.FromKeyword && !propAccess) {
          const next = tokens[i + 1];
          if(next && isStringLiteralLikeKind(next.kind)) {
            specifiers.push(next.value);
            inModuleHeader = false;
            i++;
            continue;
          }
        }
      }
    }

    if(propAccess) continue;

    if(tok.kind === SyntaxKind.ImportKeyword) {
      const next = tokens[i + 1];
      if(next && isStringLiteralLikeKind(next.kind)) {
        specifiers.push(next.value);
        i++;
        continue;
      }
      if(
        next?.kind === SyntaxKind.OpenParenToken &&
        tokens[i + 2] &&
        isStringLiteralLikeKind(tokens[i + 2]!.kind) &&
        (tokens[i + 3]?.kind === SyntaxKind.CloseParenToken || tokens[i + 3]?.kind === SyntaxKind.CommaToken)
      ) {
        specifiers.push(tokens[i + 2]!.value);
        i += 2;
        continue;
      }
      inModuleHeader = true;
      headerBraceDepth = 0;
      continue;
    }

    if(tok.kind === SyntaxKind.ExportKeyword) {
      inModuleHeader = true;
      headerBraceDepth = 0;
      continue;
    }

    if((tok.kind === SyntaxKind.RequireKeyword || tok.kind === SyntaxKind.Identifier) && tok.text === "require") {
      let callParen = i + 1;
      if(
        tokens[i + 1]?.kind === SyntaxKind.DotToken &&
        tokens[i + 2]?.kind === SyntaxKind.Identifier &&
        tokens[i + 2]?.text === "resolve"
      ) {
        callParen = i + 3;
      }
      if(
        tokens[callParen]?.kind === SyntaxKind.OpenParenToken &&
        tokens[callParen + 1] &&
        isStringLiteralLikeKind(tokens[callParen + 1]!.kind) &&
        (
          tokens[callParen + 2]?.kind === SyntaxKind.CloseParenToken ||
          tokens[callParen + 2]?.kind === SyntaxKind.CommaToken
        )
      ) {
        specifiers.push(tokens[callParen + 1]!.value);
        i = callParen + 1;
      }
    }
  }

  return specifiers;
}

// packages/core tests may only reach into packages/core; examples and sibling packages have their own suites
function isForbiddenCoreTestImport(rootDir: string, filePath: string, spec: string): boolean {
  if(spec.startsWith("@partsandpatterns/")) return true;
  if(!spec.startsWith(".")) return false;
  const rel = relative(rootDir, resolve(dirname(filePath), spec)).replaceAll("\\", "/");
  const [top, pkg] = rel.split("/");
  return top === "examples" || (top === "packages" && pkg !== "core");
}

function listSubdirs(dir: string): string[] {
  if(!existsSync(dir)) return [];
  return readdirSync(dir).filter(entry => statSync(join(dir, entry)).isDirectory()).sort();
}

interface PackageManifest {
  license?: string,
  scripts?: Record<string, string>
}

function readManifest(filePath: string): PackageManifest {
  return JSON.parse(readFileSync(filePath, "utf8")) as PackageManifest;
}

export function checkRepoHygiene(rootDir = repoRoot): string[] {
  const violations: string[] = [];

  const licensePath = join(rootDir, "LICENSE");
  if(!existsSync(licensePath)) {
    violations.push("LICENSE: missing root license file");
  } else {
    const license = readFileSync(licensePath, "utf8");
    for(const required of ["MIT License", "Copyright (c) 2026 betterquestion"]) {
      if(!license.includes(required)) violations.push(`LICENSE: missing "${required}"`);
    }
  }

  const manifests = [
    "package.json",
    ...listSubdirs(join(rootDir, "packages")).map(name => `packages/${name}/package.json`)
  ];
  for(const relPath of manifests) {
    const fullPath = join(rootDir, relPath);
    if(!existsSync(fullPath)) continue;
    if(readManifest(fullPath).license !== "MIT") violations.push(`${relPath}: "license" must be "MIT"`);
  }

  for(const name of listSubdirs(join(rootDir, "examples"))) {
    if(name === "test") continue; // the examples smoke suite, not an example
    const relPath = `examples/${name}/package.json`;
    const fullPath = join(rootDir, relPath);
    if(!existsSync(fullPath)) {
      violations.push(`${relPath}: missing example package.json`);
      continue;
    }
    const scripts = readManifest(fullPath).scripts ?? {};
    for(const [script, command] of Object.entries(EXAMPLE_SCRIPTS)) {
      if(scripts[script] !== command) violations.push(`${relPath}: script "${script}" must be "${command}"`);
    }
    if(!scripts.clean?.includes("rmSync('dist'")) {
      violations.push(`${relPath}: script "clean" must remove dist with rmSync('dist', ...)`);
    }
  }

  return violations;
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

  for(const file of walkTsFiles(join(rootDir, "packages", "core", "test"))) {
    const relFile = relative(rootDir, file).replaceAll("\\", "/");
    for(const spec of collectModuleSpecifiers(file, readFileSync(file, "utf8"))) {
      if(isForbiddenCoreTestImport(rootDir, file, spec)) {
        violations.push(`${relFile}: core tests cannot import "${spec}" from examples/ or a sibling package`);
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
  const violations = [...result.violations, ...checkRepoHygiene(repoRoot)];
  if(violations.length > 0) {
    console.error("Module boundary or repository violations detected:");
    for(const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    `[boundaries] Checked ${result.coreFiles} files in packages/core/src (${result.packageFiles} package files total) — 0 violations.`
  );
}
