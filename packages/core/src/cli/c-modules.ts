export type CValueKind =
  | "void"
  | "bool"
  | "f32"
  | "f64"
  | "i8"
  | "u8"
  | "i16"
  | "u16"
  | "i32"
  | "u32"
  | "i64"
  | "u64"
  | "f32_view"
  | "f64_view"
  | "i8_view"
  | "u8_view"
  | "i16_view"
  | "u16_view"
  | "i32_view"
  | "u32_view"
  | "i64_view"
  | "u64_view"
  | "mut_f32_view"
  | "mut_f64_view"
  | "mut_i8_view"
  | "mut_u8_view"
  | "mut_i16_view"
  | "mut_u16_view"
  | "mut_i32_view"
  | "mut_u32_view"
  | "mut_i64_view"
  | "mut_u64_view"
  | "f32_column"
  | "f64_column"
  | "i32_column"
  | "u32_column";

export type SpanMapSegmentTuple = [
  virtualStart: number,
  virtualLength: number,
  originalStart: number,
  originalLength: number,
  kind: 0
];

export interface CModuleDiagnostic {
  readonly code: string,
  readonly message: string,
  readonly start: number,
  readonly length: number
}

export interface ParsedCParam {
  readonly name: string,
  readonly cType: string,
  readonly kind: CValueKind,
  readonly abiEnum: string,
  readonly tsType: string,
  readonly nameStart: number,
  readonly nameLength: number,
  readonly start: number,
  readonly length: number
}

export interface ParsedCExport {
  readonly name: string,
  readonly returnCType: string,
  readonly returnKind: CValueKind,
  readonly returnAbiEnum: string,
  readonly returnTsType: string,
  readonly params: readonly ParsedCParam[],
  readonly nameStart: number,
  readonly nameLength: number,
  readonly start: number,
  readonly length: number,
  readonly isDefinition: boolean
}

export interface ParsedCFile {
  readonly fileName?: string,
  readonly source: string,
  readonly exports: readonly ParsedCExport[],
  readonly diagnostics: readonly CModuleDiagnostic[]
}

export interface VirtualTsOptions {
  readonly ecsModule?: string
}

export interface VirtualTsResult {
  readonly text: string,
  readonly extension: ".ts",
  readonly mappings: readonly SpanMapSegmentTuple[],
  readonly diagnostics: readonly CModuleDiagnostic[]
}

export interface CThunkModuleEntry {
  readonly moduleId: string,
  readonly exports: readonly ParsedCExport[]
}

interface CTypeSpec {
  readonly kind: CValueKind,
  readonly cType: string,
  readonly abiEnum: string,
  readonly tsType: string,
  readonly tsImport?: string,
  readonly isView: boolean,
  readonly isMutableView: boolean,
  /** A read-only strided column, passed from TypeScript as `{ data, offset, stride, length }`. */
  readonly isColumn?: boolean,
  readonly argField?: "b" | "f32" | "f64" | "i32" | "u32" | "i64" | "u64" | "view" | "column",
  readonly viewElemCType?: string
}

const TYPE_SPECS: Record<string, CTypeSpec> = {
  void: {
    kind: "void",
    cType: "void",
    abiEnum: "PNP_TYPE_VOID",
    tsType: "void",
    isView: false,
    isMutableView: false
  },
  bool: {
    kind: "bool",
    cType: "bool",
    abiEnum: "PNP_TYPE_BOOL",
    tsType: "boolean",
    isView: false,
    isMutableView: false,
    argField: "b"
  },
  _Bool: {
    kind: "bool",
    cType: "bool",
    abiEnum: "PNP_TYPE_BOOL",
    tsType: "boolean",
    isView: false,
    isMutableView: false,
    argField: "b"
  },
  float: {
    kind: "f32",
    cType: "float",
    abiEnum: "PNP_TYPE_F32",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "f32"
  },
  double: {
    kind: "f64",
    cType: "double",
    abiEnum: "PNP_TYPE_F64",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "f64"
  },
  int8_t: {
    kind: "i8",
    cType: "int8_t",
    abiEnum: "PNP_TYPE_I8",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "i32"
  },
  uint8_t: {
    kind: "u8",
    cType: "uint8_t",
    abiEnum: "PNP_TYPE_U8",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "u32"
  },
  int16_t: {
    kind: "i16",
    cType: "int16_t",
    abiEnum: "PNP_TYPE_I16",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "i32"
  },
  uint16_t: {
    kind: "u16",
    cType: "uint16_t",
    abiEnum: "PNP_TYPE_U16",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "u32"
  },
  int32_t: {
    kind: "i32",
    cType: "int32_t",
    abiEnum: "PNP_TYPE_I32",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "i32"
  },
  uint32_t: {
    kind: "u32",
    cType: "uint32_t",
    abiEnum: "PNP_TYPE_U32",
    tsType: "number",
    isView: false,
    isMutableView: false,
    argField: "u32"
  },
  int64_t: {
    kind: "i64",
    cType: "int64_t",
    abiEnum: "PNP_TYPE_I64",
    tsType: "bigint",
    isView: false,
    isMutableView: false,
    argField: "i64"
  },
  uint64_t: {
    kind: "u64",
    cType: "uint64_t",
    abiEnum: "PNP_TYPE_U64",
    tsType: "bigint",
    isView: false,
    isMutableView: false,
    argField: "u64"
  },
  PnpFloat32View: {
    kind: "f32_view",
    cType: "PnpFloat32View",
    abiEnum: "PNP_TYPE_F32_VIEW",
    tsType: "ReadonlyFloat32Array",
    tsImport: "ReadonlyFloat32Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "float"
  },
  PnpMutableFloat32View: {
    kind: "mut_f32_view",
    cType: "PnpMutableFloat32View",
    abiEnum: "PNP_TYPE_MUT_F32_VIEW",
    tsType: "Float32Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "float"
  },
  PnpFloat64View: {
    kind: "f64_view",
    cType: "PnpFloat64View",
    abiEnum: "PNP_TYPE_F64_VIEW",
    tsType: "ReadonlyFloat64Array",
    tsImport: "ReadonlyFloat64Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "double"
  },
  PnpMutableFloat64View: {
    kind: "mut_f64_view",
    cType: "PnpMutableFloat64View",
    abiEnum: "PNP_TYPE_MUT_F64_VIEW",
    tsType: "Float64Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "double"
  },
  PnpInt8View: {
    kind: "i8_view",
    cType: "PnpInt8View",
    abiEnum: "PNP_TYPE_I8_VIEW",
    tsType: "ReadonlyInt8Array",
    tsImport: "ReadonlyInt8Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "int8_t"
  },
  PnpMutableInt8View: {
    kind: "mut_i8_view",
    cType: "PnpMutableInt8View",
    abiEnum: "PNP_TYPE_MUT_I8_VIEW",
    tsType: "Int8Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "int8_t"
  },
  PnpUint8View: {
    kind: "u8_view",
    cType: "PnpUint8View",
    abiEnum: "PNP_TYPE_U8_VIEW",
    tsType: "ReadonlyUint8Array",
    tsImport: "ReadonlyUint8Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "uint8_t"
  },
  PnpMutableUint8View: {
    kind: "mut_u8_view",
    cType: "PnpMutableUint8View",
    abiEnum: "PNP_TYPE_MUT_U8_VIEW",
    tsType: "Uint8Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "uint8_t"
  },
  PnpInt16View: {
    kind: "i16_view",
    cType: "PnpInt16View",
    abiEnum: "PNP_TYPE_I16_VIEW",
    tsType: "ReadonlyInt16Array",
    tsImport: "ReadonlyInt16Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "int16_t"
  },
  PnpMutableInt16View: {
    kind: "mut_i16_view",
    cType: "PnpMutableInt16View",
    abiEnum: "PNP_TYPE_MUT_I16_VIEW",
    tsType: "Int16Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "int16_t"
  },
  PnpUint16View: {
    kind: "u16_view",
    cType: "PnpUint16View",
    abiEnum: "PNP_TYPE_U16_VIEW",
    tsType: "ReadonlyUint16Array",
    tsImport: "ReadonlyUint16Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "uint16_t"
  },
  PnpMutableUint16View: {
    kind: "mut_u16_view",
    cType: "PnpMutableUint16View",
    abiEnum: "PNP_TYPE_MUT_U16_VIEW",
    tsType: "Uint16Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "uint16_t"
  },
  PnpInt32View: {
    kind: "i32_view",
    cType: "PnpInt32View",
    abiEnum: "PNP_TYPE_I32_VIEW",
    tsType: "ReadonlyInt32Array",
    tsImport: "ReadonlyInt32Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "int32_t"
  },
  PnpMutableInt32View: {
    kind: "mut_i32_view",
    cType: "PnpMutableInt32View",
    abiEnum: "PNP_TYPE_MUT_I32_VIEW",
    tsType: "Int32Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "int32_t"
  },
  PnpUint32View: {
    kind: "u32_view",
    cType: "PnpUint32View",
    abiEnum: "PNP_TYPE_U32_VIEW",
    tsType: "ReadonlyUint32Array",
    tsImport: "ReadonlyUint32Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "uint32_t"
  },
  PnpMutableUint32View: {
    kind: "mut_u32_view",
    cType: "PnpMutableUint32View",
    abiEnum: "PNP_TYPE_MUT_U32_VIEW",
    tsType: "Uint32Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "uint32_t"
  },
  PnpInt64View: {
    kind: "i64_view",
    cType: "PnpInt64View",
    abiEnum: "PNP_TYPE_I64_VIEW",
    tsType: "ReadonlyBigInt64Array",
    tsImport: "ReadonlyBigInt64Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "int64_t"
  },
  PnpMutableInt64View: {
    kind: "mut_i64_view",
    cType: "PnpMutableInt64View",
    abiEnum: "PNP_TYPE_MUT_I64_VIEW",
    tsType: "BigInt64Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "int64_t"
  },
  PnpUint64View: {
    kind: "u64_view",
    cType: "PnpUint64View",
    abiEnum: "PNP_TYPE_U64_VIEW",
    tsType: "ReadonlyBigUint64Array",
    tsImport: "ReadonlyBigUint64Array",
    isView: true,
    isMutableView: false,
    argField: "view",
    viewElemCType: "uint64_t"
  },
  PnpMutableUint64View: {
    kind: "mut_u64_view",
    cType: "PnpMutableUint64View",
    abiEnum: "PNP_TYPE_MUT_U64_VIEW",
    tsType: "BigUint64Array",
    isView: true,
    isMutableView: true,
    argField: "view",
    viewElemCType: "uint64_t"
  },
  PnpFloat32Column: {
    kind: "f32_column",
    cType: "PnpFloat32Column",
    abiEnum: "PNP_TYPE_F32_COLUMN",
    tsType: "Float32Column",
    tsImport: "Float32Column",
    isView: false,
    isMutableView: false,
    isColumn: true,
    argField: "column",
    viewElemCType: "float"
  },
  PnpFloat64Column: {
    kind: "f64_column",
    cType: "PnpFloat64Column",
    abiEnum: "PNP_TYPE_F64_COLUMN",
    tsType: "Float64Column",
    tsImport: "Float64Column",
    isView: false,
    isMutableView: false,
    isColumn: true,
    argField: "column",
    viewElemCType: "double"
  },
  PnpInt32Column: {
    kind: "i32_column",
    cType: "PnpInt32Column",
    abiEnum: "PNP_TYPE_I32_COLUMN",
    tsType: "Int32Column",
    tsImport: "Int32Column",
    isView: false,
    isMutableView: false,
    isColumn: true,
    argField: "column",
    viewElemCType: "int32_t"
  },
  PnpUint32Column: {
    kind: "u32_column",
    cType: "PnpUint32Column",
    abiEnum: "PNP_TYPE_U32_COLUMN",
    tsType: "Uint32Column",
    tsImport: "Uint32Column",
    isView: false,
    isMutableView: false,
    isColumn: true,
    argField: "column",
    viewElemCType: "uint32_t"
  }
};

type TokenKind = "ident" | "punct" | "string" | "char" | "number";

interface Token {
  readonly kind: TokenKind,
  readonly text: string,
  readonly start: number,
  readonly length: number
}

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isIdentContinue(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function tokenizeC(source: string): Token[] {
  const tokens: Token[] = [];
  const len = source.length;
  let i = 0;
  let atLineStart = true;

  while(i < len) {
    const ch = source.charCodeAt(i);

    if(ch === 32 || ch === 9 || ch === 11 || ch === 12) {
      i++;
      continue;
    }

    if(ch === 10 || ch === 13) {
      atLineStart = true;
      i++;
      continue;
    }

    // Line comment: // ...
    if(ch === 47 && source.charCodeAt(i + 1) === 47) {
      i += 2;
      while(i < len) {
        const c = source.charCodeAt(i);
        if(c === 10 || c === 13) break;
        i++;
      }
      continue;
    }

    // Block comment: /* ... */
    if(ch === 47 && source.charCodeAt(i + 1) === 42) {
      i += 2;
      while(i < len) {
        if(source.charCodeAt(i) === 42 && source.charCodeAt(i + 1) === 47) {
          i += 2;
          break;
        }
        if(source.charCodeAt(i) === 10 || source.charCodeAt(i) === 13) {
          atLineStart = true;
        }
        i++;
      }
      continue;
    }

    // Preprocessor directive line: # ... (supporting backslash-newline continuations)
    if(ch === 35 && atLineStart) {
      i++;
      while(i < len) {
        const c = source.charCodeAt(i);
        if(c === 92) {
          if(source.charCodeAt(i + 1) === 13 && source.charCodeAt(i + 2) === 10) {
            i += 3;
            continue;
          }
          if(source.charCodeAt(i + 1) === 10 || source.charCodeAt(i + 1) === 13) {
            i += 2;
            continue;
          }
        }
        if(c === 10 || c === 13) {
          break;
        }
        i++;
      }
      atLineStart = true;
      continue;
    }

    atLineStart = false;

    // String or character literal
    if(ch === 34 || ch === 39) {
      const quote = ch;
      const start = i;
      i++;
      while(i < len) {
        const c = source.charCodeAt(i);
        if(c === 92) {
          i += 2;
          continue;
        }
        if(c === quote) {
          i++;
          break;
        }
        i++;
      }
      tokens.push({
        kind: quote === 34 ? "string" : "char",
        text: source.slice(start, i),
        start,
        length: i - start
      });
      continue;
    }

    // Identifier or keyword
    if(isIdentStart(ch)) {
      const start = i;
      i++;
      while(i < len && isIdentContinue(source.charCodeAt(i))) {
        i++;
      }
      tokens.push({
        kind: "ident",
        text: source.slice(start, i),
        start,
        length: i - start
      });
      continue;
    }

    // Numeric literal
    if(isDigit(ch)) {
      const start = i;
      i++;
      while(i < len && (isIdentContinue(source.charCodeAt(i)) || source.charCodeAt(i) === 46)) {
        i++;
      }
      tokens.push({
        kind: "number",
        text: source.slice(start, i),
        start,
        length: i - start
      });
      continue;
    }

    // Ellipsis ...
    if(ch === 46 && source.charCodeAt(i + 1) === 46 && source.charCodeAt(i + 2) === 46) {
      tokens.push({
        kind: "punct",
        text: "...",
        start: i,
        length: 3
      });
      i += 3;
      continue;
    }

    tokens.push({
      kind: "punct",
      text: source[i]!,
      start: i,
      length: 1
    });
    i++;
  }

  return tokens;
}

function spanOfTokens(tokens: readonly Token[]): { start: number, length: number } {
  const first = tokens[0]!;
  const last = tokens[tokens.length - 1]!;
  return {
    start: first.start,
    length: last.start + last.length - first.start
  };
}

function findMatchingToken(tokens: readonly Token[], openIndex: number, openText: string, closeText: string): number {
  let depth = 0;
  for(let i = openIndex; i < tokens.length; i++) {
    const text = tokens[i]!.text;
    if(text === openText) depth++;
    else if(text === closeText) {
      depth--;
      if(depth === 0) return i;
    }
  }
  return -1;
}

function lookupTypeSpec(typeName: string): CTypeSpec | undefined {
  return Object.hasOwn(TYPE_SPECS, typeName) ? TYPE_SPECS[typeName] : undefined;
}

function resolveTypeTokens(
  typeTokens: readonly Token[],
  context: "return" | "param",
  diagnostics: CModuleDiagnostic[]
): CTypeSpec | null {
  if(typeTokens.length === 0) return null;

  const fullSpan = spanOfTokens(typeTokens);

  const starTok = typeTokens.find(t => t.text === "*");
  if(starTok) {
    diagnostics.push({
      code: "PNP_RAW_POINTER",
      message: `Raw pointer type "${typeTokens.map(t => t.text).join(" ")}" is not allowed in PNP_EXPORT declarations; use a typed Pnp*View or Pnp*Column struct instead.`,
      start: fullSpan.start,
      length: fullSpan.length
    });
    return null;
  }

  const filtered: Token[] = [];
  for(const tok of typeTokens) {
    if(tok.kind === "ident" && (tok.text === "const" || tok.text === "volatile" || tok.text === "restrict")) {
      continue;
    }
    filtered.push(tok);
  }

  if(filtered.length === 0) {
    diagnostics.push({
      code: "PNP_UNSUPPORTED_TYPE",
      message: `Unsupported ${context} type "${typeTokens.map(t => t.text).join(" ")}".`,
      start: fullSpan.start,
      length: fullSpan.length
    });
    return null;
  }

  if(filtered.length !== 1 || filtered[0]!.kind !== "ident") {
    const rendered = typeTokens.map(t => t.text).join(" ");
    diagnostics.push({
      code: "PNP_UNSUPPORTED_TYPE",
      message: `Unsupported ${context} type "${rendered}"; use fixed-width scalar types (bool, float, double, int8_t..uint64_t) or Pnp*View and Pnp*Column structs.`,
      start: fullSpan.start,
      length: fullSpan.length
    });
    return null;
  }

  const typeName = filtered[0]!.text;
  const spec = lookupTypeSpec(typeName);
  if(!spec) {
    diagnostics.push({
      code: "PNP_UNSUPPORTED_TYPE",
      message: `Unsupported ${context} type "${typeName}"; use fixed-width scalar types (bool, float, double, int8_t..uint64_t) or Pnp*View and Pnp*Column structs.`,
      start: filtered[0]!.start,
      length: filtered[0]!.length
    });
    return null;
  }

  if(context === "return" && (spec.isView || spec.isColumn)) {
    diagnostics.push({
      code: "PNP_NON_SCALAR_RETURN",
      message: `Exported functions cannot return ${spec.isColumn ? "column" : "view"} type "${typeName}"; return void or a scalar value instead.`,
      start: filtered[0]!.start,
      length: filtered[0]!.length
    });
    return null;
  }

  if(context === "param" && spec.kind === "void") {
    diagnostics.push({
      code: "PNP_UNSUPPORTED_TYPE",
      message: "\"void\" is only valid as a return type or sole empty parameter list \"(void)\".",
      start: filtered[0]!.start,
      length: filtered[0]!.length
    });
    return null;
  }

  return spec;
}

function splitTopLevelParams(tokens: readonly Token[]): Token[][] {
  const groups: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;

  for(const tok of tokens) {
    if(tok.text === "(" || tok.text === "[" || tok.text === "{") {
      depth++;
      current.push(tok);
    } else if(tok.text === ")" || tok.text === "]" || tok.text === "}") {
      depth--;
      current.push(tok);
    } else if(tok.text === "," && depth === 0) {
      groups.push(current);
      current = [];
    } else {
      current.push(tok);
    }
  }

  if(current.length > 0 || groups.length > 0) {
    groups.push(current);
  }

  return groups;
}

function parseParameterList(
  paramTokens: readonly Token[],
  diagnostics: CModuleDiagnostic[]
): ParsedCParam[] | null {
  if(paramTokens.length === 0) {
    return [];
  }

  if(paramTokens.length === 1 && paramTokens[0]!.kind === "ident" && paramTokens[0]!.text === "void") {
    return [];
  }

  const groups = splitTopLevelParams(paramTokens);
  const params: ParsedCParam[] = [];
  let ok = true;

  for(const group of groups) {
    if(group.length === 0) continue;
    const span = spanOfTokens(group);

    const ellipsisTok = group.find(t => t.text === "...");
    if(ellipsisTok) {
      diagnostics.push({
        code: "PNP_VARIADIC_PARAM",
        message: "Variadic parameters (\"...\") are not allowed in PNP_EXPORT declarations.",
        start: ellipsisTok.start,
        length: ellipsisTok.length
      });
      ok = false;
      continue;
    }

    const bracketTok = group.find(t => t.text === "[");
    if(bracketTok) {
      diagnostics.push({
        code: "PNP_ARRAY_PARAM",
        message: "Array parameter syntax is not allowed in PNP_EXPORT declarations; use a typed Pnp*View struct instead.",
        start: span.start,
        length: span.length
      });
      ok = false;
      continue;
    }

    const starTok = group.find(t => t.text === "*");
    if(starTok) {
      diagnostics.push({
        code: "PNP_RAW_POINTER",
        message: `Raw pointer parameter "${group.map(t => t.text).join(" ")}" is not allowed in PNP_EXPORT declarations; use a typed Pnp*View struct instead.`,
        start: span.start,
        length: span.length
      });
      ok = false;
      continue;
    }

    const last = group[group.length - 1]!;
    if(group.length < 2 || last.kind !== "ident") {
      // Check if it's a valid unnamed type so we can emit a clearer diagnostic
      const maybeType = group.length === 1 && last.kind === "ident" ? lookupTypeSpec(last.text) : undefined;
      if(maybeType) {
        diagnostics.push({
          code: "PNP_UNNAMED_PARAM",
          message: `Exported parameter of type "${last.text}" must have a name.`,
          start: span.start,
          length: span.length
        });
      } else {
        resolveTypeTokens(group, "param", diagnostics);
        if(diagnostics.length === 0 || diagnostics[diagnostics.length - 1]!.start !== span.start) {
          diagnostics.push({
            code: "PNP_INVALID_PARAM",
            message: `Invalid parameter declaration "${group.map(t => t.text).join(" ")}".`,
            start: span.start,
            length: span.length
          });
        }
      }
      ok = false;
      continue;
    }

    const nameTok = last;
    const typeTokens = group.slice(0, -1);
    const spec = resolveTypeTokens(typeTokens, "param", diagnostics);
    if(!spec) {
      ok = false;
      continue;
    }

    params.push({
      name: nameTok.text,
      cType: spec.cType,
      kind: spec.kind,
      abiEnum: spec.abiEnum,
      tsType: spec.tsType,
      nameStart: nameTok.start,
      nameLength: nameTok.length,
      start: span.start,
      length: span.length
    });
  }

  return ok ? params : null;
}

export function parseCExports(source: string, fileName?: string): ParsedCFile {
  const tokens = tokenizeC(source);
  const exports: ParsedCExport[] = [];
  const diagnostics: CModuleDiagnostic[] = [];
  const seenNames = new Set<string>();

  let braceDepth = 0;
  let pendingQualifiers: Token[] = [];
  let i = 0;

  while(i < tokens.length) {
    const tok = tokens[i]!;

    if(tok.text === "{") {
      braceDepth++;
      pendingQualifiers = [];
      i++;
      continue;
    }
    if(tok.text === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      pendingQualifiers = [];
      i++;
      continue;
    }
    if(braceDepth > 0) {
      i++;
      continue;
    }
    if(tok.text === ";") {
      pendingQualifiers = [];
      i++;
      continue;
    }

    if(tok.kind === "ident" && (tok.text === "static" || tok.text === "extern" || tok.text === "inline")) {
      pendingQualifiers.push(tok);
      i++;
      continue;
    }

    if(tok.kind !== "ident" || tok.text !== "PNP_EXPORT") {
      pendingQualifiers = [];
      i++;
      continue;
    }

    const leadingStatic = pendingQualifiers.find(t => t.text === "static");
    const declStart = leadingStatic ? leadingStatic.start : tok.start;
    pendingQualifiers = [];

    // Scan forward until we hit "(", ";", "{", or EOF at depth 0
    let openParen = -1;
    let terminator = -1;
    for(let j = i + 1; j < tokens.length; j++) {
      const t = tokens[j]!;
      if(t.text === "(") {
        openParen = j;
        break;
      }
      if(t.text === ";" || t.text === "{") {
        terminator = j;
        break;
      }
    }

    if(openParen === -1) {
      const endTok = terminator !== -1 ? tokens[terminator]! : tok;
      diagnostics.push({
        code: "PNP_INVALID_EXPORT",
        message: "Expected a function declaration after PNP_EXPORT.",
        start: declStart,
        length: endTok.start + endTok.length - declStart
      });
      if(terminator !== -1 && tokens[terminator]!.text === "{") {
        const closeBrace = findMatchingToken(tokens, terminator, "{", "}");
        i = closeBrace !== -1 ? closeBrace + 1 : terminator + 1;
      } else {
        i = terminator !== -1 ? terminator + 1 : tokens.length;
      }
      continue;
    }

    const closeParen = findMatchingToken(tokens, openParen, "(", ")");
    if(closeParen === -1) {
      diagnostics.push({
        code: "PNP_INVALID_EXPORT",
        message: "Unterminated parameter list in PNP_EXPORT declaration.",
        start: declStart,
        length: source.length - declStart
      });
      break;
    }

    const headerTokens = tokens.slice(i + 1, openParen);
    const paramTokens = tokens.slice(openParen + 1, closeParen);

    const afterTok = tokens[closeParen + 1];
    let isDefinition = false;
    let declEnd = tokens[closeParen]!.start + tokens[closeParen]!.length;
    let nextIndex = closeParen + 1;

    if(afterTok?.text === ";") {
      isDefinition = false;
      declEnd = afterTok.start + afterTok.length;
      nextIndex = closeParen + 2;
    } else if(afterTok?.text === "{") {
      isDefinition = true;
      const closeBrace = findMatchingToken(tokens, closeParen + 1, "{", "}");
      if(closeBrace !== -1) {
        declEnd = tokens[closeBrace]!.start + tokens[closeBrace]!.length;
        nextIndex = closeBrace + 1;
      } else {
        diagnostics.push({
          code: "PNP_INVALID_EXPORT",
          message: "Unterminated function body in PNP_EXPORT declaration.",
          start: declStart,
          length: source.length - declStart
        });
        break;
      }
    } else {
      diagnostics.push({
        code: "PNP_INVALID_EXPORT",
        message: "Expected \";\" or \"{\" after PNP_EXPORT function signature.",
        start: declStart,
        length: declEnd - declStart
      });
      i = nextIndex;
      continue;
    }

    let valid = true;

    const inlineStatic = headerTokens.find(t => t.kind === "ident" && t.text === "static");
    const staticTok = leadingStatic ?? inlineStatic;
    if(staticTok) {
      diagnostics.push({
        code: "PNP_STATIC_EXPORT",
        message: "PNP_EXPORT functions cannot be declared \"static\".",
        start: staticTok.start,
        length: staticTok.length
      });
      valid = false;
    }

    const cleanedHeader = headerTokens.filter(
      t => !(t.kind === "ident" && (t.text === "static" || t.text === "extern" || t.text === "inline"))
    );

    if(cleanedHeader.length < 2) {
      diagnostics.push({
        code: "PNP_INVALID_EXPORT",
        message: "Expected return type and function name after PNP_EXPORT.",
        start: declStart,
        length: declEnd - declStart
      });
      i = nextIndex;
      continue;
    }

    const nameTok = cleanedHeader[cleanedHeader.length - 1]!;
    if(nameTok.kind !== "ident") {
      diagnostics.push({
        code: "PNP_INVALID_EXPORT",
        message: `Expected function name identifier before "(", got "${nameTok.text}".`,
        start: nameTok.start,
        length: nameTok.length
      });
      i = nextIndex;
      continue;
    }

    const returnTokens = cleanedHeader.slice(0, -1);
    const returnSpec = resolveTypeTokens(returnTokens, "return", diagnostics);
    if(!returnSpec) {
      valid = false;
    }

    const params = parseParameterList(paramTokens, diagnostics);
    if(!params) {
      valid = false;
    }

    if(seenNames.has(nameTok.text)) {
      diagnostics.push({
        code: "PNP_DUPLICATE_EXPORT",
        message: `Duplicate PNP_EXPORT function "${nameTok.text}".`,
        start: nameTok.start,
        length: nameTok.length
      });
      valid = false;
    }

    if(valid && returnSpec && params) {
      seenNames.add(nameTok.text);
      exports.push({
        name: nameTok.text,
        returnCType: returnSpec.cType,
        returnKind: returnSpec.kind,
        returnAbiEnum: returnSpec.abiEnum,
        returnTsType: returnSpec.tsType,
        params,
        nameStart: nameTok.start,
        nameLength: nameTok.length,
        start: declStart,
        length: declEnd - declStart,
        isDefinition
      });
    }

    i = nextIndex;
  }

  return fileName === undefined
    ? { source, exports, diagnostics }
    : { fileName, source, exports, diagnostics };
}

function getTypeSpecByCType(cType: string): CTypeSpec {
  const spec = lookupTypeSpec(cType);
  if(!spec) {
    throw new Error(`Unknown C ABI type "${cType}".`);
  }
  return spec;
}

export function generateVirtualTs(
  parsed: ParsedCFile,
  options?: VirtualTsOptions
): VirtualTsResult {
  const ecsModule = options?.ecsModule ?? "partsandpatterns/ecs";
  const mappings: SpanMapSegmentTuple[] = [];
  const imports = new Set<string>();

  for(const exp of parsed.exports) {
    for(const param of exp.params) {
      const spec = getTypeSpecByCType(param.cType);
      if(spec.tsImport) {
        imports.add(spec.tsImport);
      }
    }
  }

  let text = "";
  if(imports.size > 0) {
    const sorted = Array.from(imports).sort();
    text += `import type { ${sorted.join(", ")} } from ${JSON.stringify(ecsModule)};\n\n`;
  }

  if(parsed.exports.length === 0) {
    text += "export {};\n";
    return {
      text,
      extension: ".ts",
      mappings,
      diagnostics: parsed.diagnostics
    };
  }

  for(const exp of parsed.exports) {
    text += "export declare function ";
    const fnVirtualStart = text.length;
    text += exp.name;
    mappings.push([fnVirtualStart, exp.name.length, exp.nameStart, exp.nameLength, 0]);
    text += "(";

    for(let p = 0; p < exp.params.length; p++) {
      if(p > 0) text += ", ";
      const param = exp.params[p]!;
      const paramVirtualStart = text.length;
      text += param.name;
      mappings.push([paramVirtualStart, param.name.length, param.nameStart, param.nameLength, 0]);
      text += `: ${param.tsType}`;
    }

    text += `): ${exp.returnTsType};\n`;
  }

  return {
    text,
    extension: ".ts",
    mappings,
    diagnostics: parsed.diagnostics
  };
}

function formatArgExpr(param: ParsedCParam, index: number): string {
  const spec = getTypeSpecByCType(param.cType);
  if(spec.isColumn) {
    const column = `args[${index}].column`;
    return `(${spec.cType}){ (const ${spec.viewElemCType} *)${column}.data, ${column}.length, ${column}.stride }`;
  }
  if(spec.isView) {
    const ptrCast = spec.isMutableView ? `${spec.viewElemCType} *` : `const ${spec.viewElemCType} *`;
    return `(${spec.cType}){ (${ptrCast})args[${index}].view.data, args[${index}].view.length }`;
  }
  switch(spec.kind) {
    case "i8": return `(int8_t)args[${index}].i32`;
    case "u8": return `(uint8_t)args[${index}].u32`;
    case "i16": return `(int16_t)args[${index}].i32`;
    case "u16": return `(uint16_t)args[${index}].u32`;
    default: return `args[${index}].${spec.argField!}`;
  }
}

function formatReturnStmt(returnSpec: CTypeSpec, callExpr: string): string {
  switch(returnSpec.kind) {
    case "void": return `  (void)ret;\n  ${callExpr};`;
    case "i8":
    case "i16":
      return `  ret->i32 = (int32_t)(${callExpr});`;
    case "u8":
    case "u16":
      return `  ret->u32 = (uint32_t)(${callExpr});`;
    default:
      return `  ret->${returnSpec.argField!} = ${callExpr};`;
  }
}

export function generateCThunkSource(
  entries: readonly CThunkModuleEntry[],
  mode: "shared" | "static"
): string {
  const lines: string[] = [
    "/* Generated by partsandpatterns c-modules codegen. Do not edit. */",
    "#include <partsandpatterns_c_abi.h>",
    ""
  ];

  const flat: Array<{ moduleId: string, exp: ParsedCExport }> = [];
  for(const entry of entries) {
    for(const exp of entry.exports) {
      flat.push({ moduleId: entry.moduleId, exp });
    }
  }

  for(const { exp } of flat) {
    const paramDecls = exp.params.length === 0
      ? "void"
      : exp.params.map(p => `${p.cType} ${p.name}`).join(", ");
    lines.push(`${exp.returnCType} ${exp.name}(${paramDecls});`);
  }

  if(flat.length > 0) {
    lines.push("");
  }

  for(let idx = 0; idx < flat.length; idx++) {
    const { exp } = flat[idx]!;
    const returnSpec = getTypeSpecByCType(exp.returnCType);
    const callArgs = exp.params.map((p, pIdx) => formatArgExpr(p, pIdx)).join(", ");
    const callExpr = `${exp.name}(${callArgs})`;

    lines.push(`static void pnp_thunk_${idx}(const PnpArg *args, PnpArg *ret) {`);
    if(exp.params.length === 0) {
      lines.push("  (void)args;");
    }
    lines.push(formatReturnStmt(returnSpec, callExpr));
    lines.push("}");
    lines.push("");
  }

  for(let idx = 0; idx < flat.length; idx++) {
    const { exp } = flat[idx]!;
    if(exp.params.length > 0) {
      const enumList = exp.params.map(p => p.abiEnum).join(", ");
      lines.push(`static const uint8_t pnp_params_${idx}[] = { ${enumList} };`);
    }
  }

  if(flat.length > 0) {
    lines.push("");
    lines.push("static const PnpExportDesc pnp_exports[] = {");
    for(let idx = 0; idx < flat.length; idx++) {
      const { moduleId, exp } = flat[idx]!;
      const paramsRef = exp.params.length > 0 ? `pnp_params_${idx}` : "NULL";
      const comma = idx + 1 < flat.length ? "," : "";
      lines.push(
        `  { ${JSON.stringify(moduleId)}, ${JSON.stringify(exp.name)}, ${exp.params.length}u, ${paramsRef}, (uint8_t)${exp.returnAbiEnum}, pnp_thunk_${idx} }${comma}`
      );
    }
    lines.push("};");
    lines.push("");
  }

  if(mode === "shared") {
    lines.push("PNP_EXPORT const PnpExportDesc *pnp_get_module_exports(uint32_t *out_count);");
    lines.push("");
    lines.push("PNP_EXPORT const PnpExportDesc *pnp_get_module_exports(uint32_t *out_count) {");
  } else {
    lines.push("const PnpExportDesc *pnp_get_static_exports(uint32_t *out_count) {");
  }

  if(flat.length === 0) {
    lines.push("  if(out_count != NULL) {");
    lines.push("    *out_count = 0u;");
    lines.push("  }");
    lines.push("  return NULL;");
  } else {
    lines.push("  if(out_count != NULL) {");
    lines.push("    *out_count = (uint32_t)(sizeof(pnp_exports) / sizeof(pnp_exports[0]));");
    lines.push("  }");
    lines.push("  return pnp_exports;");
  }
  lines.push("}");
  lines.push("");

  return lines.join("\n");
}

export function generateJsShim(
  moduleId: string,
  exports: readonly ParsedCExport[]
): string {
  if(exports.length === 0) {
    return "export {};\n";
  }

  const lines: string[] = [
    "import { getNativeHostGlobal } from \"partsandpatterns/platform\";",
    "",
    `const PNP_MODULE_ID = ${JSON.stringify(moduleId)};`,
    "",
    "function pnpBind(name) {",
    "  const cModules = getNativeHostGlobal()?.cModules;",
    "  if(!cModules || typeof cModules.bind !== \"function\") {",
    "    throw new Error(`Native C module \"${PNP_MODULE_ID}\" is not loaded in the current host.`);",
    "  }",
    "  const fn = cModules.bind(PNP_MODULE_ID, name);",
    "  if(typeof fn !== \"function\") {",
    "    throw new Error(`Native C module \"${PNP_MODULE_ID}\" does not export \"${name}\".`);",
    "  }",
    "  return fn;",
    "}",
    ""
  ];

  for(const exp of exports) {
    lines.push(`let _pnp_${exp.name};`);
    lines.push(`export function ${exp.name}(...args) {`);
    lines.push(`  return (_pnp_${exp.name} ??= pnpBind(${JSON.stringify(exp.name)}))(...args);`);
    lines.push("}");
    lines.push("");
  }

  return lines.join("\n");
}
