import MagicString from "magic-string";
import { readFileSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import type { Loader, Plugin as EsbuildPlugin } from "esbuild";
import { createScanner, LanguageVariant, SyntaxKind } from "typescript/ast";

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

interface ScannedToken {
  kind: SyntaxKind,
  start: number,
  end: number,
  text: string,
  isIdentifier: boolean,
  hasNewline: boolean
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

const CONTINUATION_TOKENS = new Set<SyntaxKind>([
  SyntaxKind.DotToken,
  SyntaxKind.QuestionDotToken,
  SyntaxKind.OpenBracketToken,
  SyntaxKind.OpenParenToken,
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.SlashToken,
  SyntaxKind.PercentToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.GreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
  SyntaxKind.CaretToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.QuestionToken,
  SyntaxKind.ColonToken,
  SyntaxKind.InKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.AsKeyword,
  SyntaxKind.SatisfiesKeyword
]);

function languageVariantForPath(filePath: string): LanguageVariant {
  const ext = extname(filePath).toLowerCase();
  if(ext === ".tsx" || ext === ".jsx") return LanguageVariant.JSX;
  return LanguageVariant.Standard;
}

function canStartRegex(prev: ScannedToken | undefined, prevWasPropAccess: boolean, parenClosedControl: boolean): boolean {
  if(!prev) return true;
  if(parenClosedControl) return true;
  if(prevWasPropAccess) return false;
  if(REGEX_PRECEDING_KEYWORDS.has(prev.kind)) return true;
  if(prev.isIdentifier || NON_REGEX_TOKENS.has(prev.kind)) return false;
  if(prev.kind === SyntaxKind.CloseBraceToken) return true;
  return true;
}

function scanTokens(source: string, variant: LanguageVariant): ScannedToken[] {
  const scanner = createScanner(true, variant, source);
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
    const parenClosedControl = prev?.kind === SyntaxKind.CloseParenToken && Boolean(prev.text === "control");

    if(kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) {
      if(canStartRegex(prev, prevWasPropAccess, parenClosedControl)) {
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

    let markerText = scanner.getTokenText();
    if(kind === SyntaxKind.OpenParenToken) {
      const isControl = prev !== undefined && !prevWasPropAccess && CONTROL_PAREN_KEYWORDS.has(prev.kind);
      parenIsControl.push(isControl);
    } else if(kind === SyntaxKind.CloseParenToken) {
      if(parenIsControl.pop()) {
        markerText = "control";
      }
    }

    const token: ScannedToken = {
      kind,
      start: scanner.getTokenStart(),
      end: scanner.getTokenEnd(),
      text: markerText,
      isIdentifier: scanner.isIdentifier(),
      hasNewline: scanner.hasPrecedingLineBreak()
    };
    tokens.push(token);
    prevPrevKind = prev ? prev.kind : SyntaxKind.Unknown;
    prev = token;
  }

  return tokens;
}

function isPropertyAccessBefore(tokens: readonly ScannedToken[], index: number): boolean {
  const prev = index > 0 ? tokens[index - 1] : undefined;
  return prev?.kind === SyntaxKind.DotToken || prev?.kind === SyntaxKind.QuestionDotToken;
}

function isDevIdentityCallee(tokens: readonly ScannedToken[], index: number): number {
  const tok = tokens[index];
  if(!tok || !tok.isIdentifier) return -1;
  if(DEV_IDENTITY_CALLS.has(tok.text)) return index + 1;
  if(tok.text === "Component") {
    const dot = tokens[index + 1];
    const method = tokens[index + 2];
    if(dot?.kind === SyntaxKind.DotToken && method?.isIdentifier && COMPONENT_FACTORY_METHODS.has(method.text)) {
      return index + 3;
    }
  }
  return -1;
}

function angleCloseCount(kind: SyntaxKind): number {
  switch(kind) {
    case SyntaxKind.GreaterThanToken:
    case SyntaxKind.GreaterThanEqualsToken:
      return 1;
    case SyntaxKind.GreaterThanGreaterThanToken:
    case SyntaxKind.GreaterThanGreaterThanEqualsToken:
      return 2;
    case SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
    case SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken:
      return 3;
    default:
      return 0;
  }
}

function skipTypeArguments(tokens: readonly ScannedToken[], startIndex: number): number {
  let i = startIndex;
  let angleDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  while(i < tokens.length) {
    const tok = tokens[i]!;
    if(tok.kind === SyntaxKind.OpenParenToken) parenDepth++;
    else if(tok.kind === SyntaxKind.CloseParenToken) parenDepth = Math.max(0, parenDepth - 1);
    else if(tok.kind === SyntaxKind.OpenBracketToken) bracketDepth++;
    else if(tok.kind === SyntaxKind.CloseBracketToken) bracketDepth = Math.max(0, bracketDepth - 1);
    else if(tok.kind === SyntaxKind.OpenBraceToken) braceDepth++;
    else if(tok.kind === SyntaxKind.CloseBraceToken) braceDepth = Math.max(0, braceDepth - 1);
    else if(parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if(tok.kind === SyntaxKind.LessThanToken) {
        angleDepth++;
      } else {
        const closes = angleCloseCount(tok.kind);
        if(closes > 0) {
          angleDepth -= closes;
          if(angleDepth <= 0) return i + 1;
        }
      }
    }
    i++;
  }
  return -1;
}

function skipBalanced(tokens: readonly ScannedToken[], startIndex: number, openKind: SyntaxKind, closeKind: SyntaxKind): number {
  let depth = 0;
  for(let i = startIndex; i < tokens.length; i++) {
    const kind = tokens[i]!.kind;
    if(kind === openKind) depth++;
    else if(kind === closeKind) {
      depth--;
      if(depth === 0) return i;
    }
  }
  return -1;
}

function skipTypeAnnotation(tokens: readonly ScannedToken[], startIndex: number): number {
  let i = startIndex;
  let angleDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  while(i < tokens.length) {
    const tok = tokens[i]!;
    const atTop = angleDepth === 0 && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0;
    if(atTop) {
      if(
        tok.kind === SyntaxKind.EqualsToken ||
        tok.kind === SyntaxKind.CommaToken ||
        tok.kind === SyntaxKind.SemicolonToken ||
        tok.kind === SyntaxKind.CloseParenToken ||
        tok.kind === SyntaxKind.AsKeyword ||
        tok.kind === SyntaxKind.SatisfiesKeyword ||
        tok.kind === SyntaxKind.ExclamationToken
      ) {
        return i;
      }
      if(tok.hasNewline && i > startIndex && !CONTINUATION_TOKENS.has(tok.kind)) {
        const prevKind = tokens[i - 1]!.kind;
        if(!CONTINUATION_TOKENS.has(prevKind)) return i;
      }
    }

    if(tok.kind === SyntaxKind.OpenParenToken) parenDepth++;
    else if(tok.kind === SyntaxKind.CloseParenToken) parenDepth = Math.max(0, parenDepth - 1);
    else if(tok.kind === SyntaxKind.OpenBracketToken) bracketDepth++;
    else if(tok.kind === SyntaxKind.CloseBracketToken) bracketDepth = Math.max(0, bracketDepth - 1);
    else if(tok.kind === SyntaxKind.OpenBraceToken) braceDepth++;
    else if(tok.kind === SyntaxKind.CloseBraceToken) braceDepth = Math.max(0, braceDepth - 1);
    else if(parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if(tok.kind === SyntaxKind.LessThanToken) {
        angleDepth++;
      } else {
        const closes = angleCloseCount(tok.kind);
        if(closes > 0) angleDepth = Math.max(0, angleDepth - closes);
      }
    }
    i++;
  }
  return i;
}

function tryMatchWrappedDevIdentityCall(
  tokens: readonly ScannedToken[],
  startIndex: number
): { start: number, end: number, nextIndex: number } | null {
  let i = startIndex;
  let leadingParens = 0;
  while(tokens[i]?.kind === SyntaxKind.OpenParenToken) {
    leadingParens++;
    i++;
  }

  const callStartTok = tokens[i];
  if(!callStartTok) return null;

  let afterCallee = isDevIdentityCallee(tokens, i);
  if(afterCallee < 0) return null;

  if(tokens[afterCallee]?.kind === SyntaxKind.LessThanToken) {
    afterCallee = skipTypeArguments(tokens, afterCallee);
    if(afterCallee < 0) return null;
  }

  if(tokens[afterCallee]?.kind !== SyntaxKind.OpenParenToken) return null;
  const closeParenIndex = skipBalanced(tokens, afterCallee, SyntaxKind.OpenParenToken, SyntaxKind.CloseParenToken);
  if(closeParenIndex < 0) return null;

  const callEnd = tokens[closeParenIndex]!.end;
  let j = closeParenIndex + 1;
  let remainingParens = leadingParens;

  while(j < tokens.length) {
    const tok = tokens[j]!;
    if(tok.kind === SyntaxKind.ExclamationToken && !tok.hasNewline) {
      j++;
      continue;
    }
    if((tok.kind === SyntaxKind.AsKeyword || tok.kind === SyntaxKind.SatisfiesKeyword) && !tok.hasNewline) {
      j = skipTypeAnnotation(tokens, j + 1);
      continue;
    }
    if(tok.kind === SyntaxKind.CloseParenToken && remainingParens > 0) {
      remainingParens--;
      j++;
      continue;
    }
    break;
  }

  if(remainingParens !== 0) return null;

  const next = tokens[j];
  const isTerminated =
    !next ||
    next.kind === SyntaxKind.SemicolonToken ||
    next.kind === SyntaxKind.CommaToken ||
    next.kind === SyntaxKind.CloseBraceToken ||
    (next.hasNewline && !CONTINUATION_TOKENS.has(next.kind));

  if(!isTerminated) return null;

  return { start: callStartTok.start, end: callEnd, nextIndex: j };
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
  const tokens = scanTokens(source, languageVariantForPath(normalizedFile));
  const edits: Array<{ start: number, end: number, prefix: string }> = [];

  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;

  for(let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if(braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && !isPropertyAccessBefore(tokens, i)) {
      if(
        tok.kind === SyntaxKind.ConstKeyword ||
        tok.kind === SyntaxKind.LetKeyword ||
        tok.kind === SyntaxKind.VarKeyword
      ) {
        let j = i + 1;
        while(j < tokens.length) {
          const nameTok = tokens[j];
          if(!nameTok) break;
          let varName: string | null = null;
          if(nameTok.isIdentifier) {
            varName = nameTok.text;
            j++;
          } else if(nameTok.kind === SyntaxKind.OpenBraceToken) {
            const close = skipBalanced(tokens, j, SyntaxKind.OpenBraceToken, SyntaxKind.CloseBraceToken);
            if(close < 0) break;
            j = close + 1;
          } else if(nameTok.kind === SyntaxKind.OpenBracketToken) {
            const close = skipBalanced(tokens, j, SyntaxKind.OpenBracketToken, SyntaxKind.CloseBracketToken);
            if(close < 0) break;
            j = close + 1;
          } else {
            break;
          }

          if(tokens[j]?.kind === SyntaxKind.ExclamationToken) j++;
          if(tokens[j]?.kind === SyntaxKind.ColonToken) {
            j = skipTypeAnnotation(tokens, j + 1);
          }

          if(tokens[j]?.kind === SyntaxKind.EqualsToken) {
            j++;
            const match = varName ? tryMatchWrappedDevIdentityCall(tokens, j) : null;
            if(match && varName) {
              const key = `${normalizedFile}#${varName}`;
              edits.push({
                start: match.start,
                end: match.end,
                prefix: `globalThis.__partsandpatternsDevBind(${JSON.stringify(key)}, () => `
              });
              j = match.nextIndex;
            } else {
              // Advance to the next top-level comma, semicolon, or ASI newline
              let dBrace = 0;
              let dParen = 0;
              let dBracket = 0;
              while(j < tokens.length) {
                const cur = tokens[j]!;
                if(dBrace === 0 && dParen === 0 && dBracket === 0) {
                  if(cur.kind === SyntaxKind.CommaToken || cur.kind === SyntaxKind.SemicolonToken) break;
                  if(
                    j > i + 1 &&
                    cur.hasNewline &&
                    !CONTINUATION_TOKENS.has(cur.kind) &&
                    !CONTINUATION_TOKENS.has(tokens[j - 1]!.kind) &&
                    tokens[j - 1]!.kind !== SyntaxKind.EqualsToken &&
                    tokens[j - 1]!.kind !== SyntaxKind.CommaToken
                  ) {
                    break;
                  }
                }
                if(cur.kind === SyntaxKind.OpenBraceToken) dBrace++;
                else if(cur.kind === SyntaxKind.CloseBraceToken) dBrace = Math.max(0, dBrace - 1);
                else if(cur.kind === SyntaxKind.OpenParenToken) dParen++;
                else if(cur.kind === SyntaxKind.CloseParenToken) dParen = Math.max(0, dParen - 1);
                else if(cur.kind === SyntaxKind.OpenBracketToken) dBracket++;
                else if(cur.kind === SyntaxKind.CloseBracketToken) dBracket = Math.max(0, dBracket - 1);
                j++;
              }
            }
          }

          if(tokens[j]?.kind === SyntaxKind.CommaToken) {
            j++;
            continue;
          }
          break;
        }
        i = j - 1;
        continue;
      }
    }

    if(tok.kind === SyntaxKind.OpenBraceToken) braceDepth++;
    else if(tok.kind === SyntaxKind.CloseBraceToken) braceDepth = Math.max(0, braceDepth - 1);
    else if(tok.kind === SyntaxKind.OpenParenToken) parenDepth++;
    else if(tok.kind === SyntaxKind.CloseParenToken) parenDepth = Math.max(0, parenDepth - 1);
    else if(tok.kind === SyntaxKind.OpenBracketToken) bracketDepth++;
    else if(tok.kind === SyntaxKind.CloseBracketToken) bracketDepth = Math.max(0, bracketDepth - 1);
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
