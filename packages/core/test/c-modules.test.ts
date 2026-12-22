import { describe, expect, test } from "bun:test";
import { SpanMap, SpanMapFidelity } from "typescript/ast";
import {
  generateCThunkSource,
  generateJsShim,
  generateVirtualTs,
  parseCExports,
  type CThunkModuleEntry,
  type SpanMapSegmentTuple
} from "../src/cli/c-modules.ts";

function assertValidVerbatimMappings(
  source: string,
  virtualText: string,
  mappings: readonly SpanMapSegmentTuple[]
): void {
  let prevVirtualEnd = -1;
  for(const seg of mappings) {
    const [vStart, vLen, oStart, oLen, kind] = seg;
    expect(kind).toBe(0);
    expect(vStart).toBeGreaterThanOrEqual(0);
    expect(vLen).toBeGreaterThan(0);
    expect(vStart).toBeGreaterThanOrEqual(prevVirtualEnd);
    expect(vStart + vLen).toBeLessThanOrEqual(virtualText.length);
    expect(oStart).toBeGreaterThanOrEqual(0);
    expect(oLen).toBeGreaterThan(0);
    expect(oStart + oLen).toBeLessThanOrEqual(source.length);
    expect(virtualText.slice(vStart, vStart + vLen)).toBe(source.slice(oStart, oStart + oLen));
    prevVirtualEnd = vStart + vLen;
  }
}

describe("c-modules parseCExports", () => {
  test("parses all scalar types including void, bool, _Bool, i64, and u64", () => {
    const source = `
#include <partsandpatterns.h>

PNP_EXPORT void ping(void);
PNP_EXPORT void pong() {}
PNP_EXPORT bool flag_a(bool in_flag);
PNP_EXPORT _Bool flag_b(_Bool in_flag);
PNP_EXPORT float add_f32(float a, float b) { return a + b; }
PNP_EXPORT double add_f64(double a, double b) { return a + b; }
PNP_EXPORT int8_t op_i8(int8_t v);
PNP_EXPORT uint8_t op_u8(uint8_t v);
PNP_EXPORT int16_t op_i16(int16_t v);
PNP_EXPORT uint16_t op_u16(uint16_t v);
PNP_EXPORT int32_t op_i32(int32_t v);
PNP_EXPORT uint32_t op_u32(uint32_t v);
PNP_EXPORT int64_t op_i64(int64_t v);
PNP_EXPORT uint64_t op_u64(uint64_t v);
`;
    const parsed = parseCExports(source, "scalars.c");
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.fileName).toBe("scalars.c");
    expect(parsed.exports.length).toBe(14);

    const byName = new Map(parsed.exports.map(e => [e.name, e]));
    expect(byName.get("ping")?.returnKind).toBe("void");
    expect(byName.get("ping")?.params).toEqual([]);
    expect(byName.get("ping")?.isDefinition).toBe(false);

    expect(byName.get("pong")?.returnKind).toBe("void");
    expect(byName.get("pong")?.params).toEqual([]);
    expect(byName.get("pong")?.isDefinition).toBe(true);

    expect(byName.get("flag_a")?.returnKind).toBe("bool");
    expect(byName.get("flag_a")?.returnTsType).toBe("boolean");
    expect(byName.get("flag_b")?.returnKind).toBe("bool");
    expect(byName.get("flag_b")?.returnCType).toBe("bool");
    expect(byName.get("flag_b")?.params[0]?.kind).toBe("bool");

    expect(byName.get("add_f32")?.returnAbiEnum).toBe("PNP_TYPE_F32");
    expect(byName.get("add_f32")?.isDefinition).toBe(true);
    expect(byName.get("add_f64")?.returnAbiEnum).toBe("PNP_TYPE_F64");
    expect(byName.get("op_i8")?.returnAbiEnum).toBe("PNP_TYPE_I8");
    expect(byName.get("op_u8")?.returnAbiEnum).toBe("PNP_TYPE_U8");
    expect(byName.get("op_i16")?.returnAbiEnum).toBe("PNP_TYPE_I16");
    expect(byName.get("op_u16")?.returnAbiEnum).toBe("PNP_TYPE_U16");
    expect(byName.get("op_i32")?.returnAbiEnum).toBe("PNP_TYPE_I32");
    expect(byName.get("op_u32")?.returnAbiEnum).toBe("PNP_TYPE_U32");
    expect(byName.get("op_i64")?.returnTsType).toBe("bigint");
    expect(byName.get("op_i64")?.returnAbiEnum).toBe("PNP_TYPE_I64");
    expect(byName.get("op_u64")?.returnTsType).toBe("bigint");
    expect(byName.get("op_u64")?.returnAbiEnum).toBe("PNP_TYPE_U64");

    for(const exp of parsed.exports) {
      expect(source.slice(exp.nameStart, exp.nameStart + exp.nameLength)).toBe(exp.name);
      for(const param of exp.params) {
        expect(source.slice(param.nameStart, param.nameStart + param.nameLength)).toBe(param.name);
      }
    }
  });

  test("parses all 20 typed view structs (const + mutable pairs)", () => {
    const viewPairs: Array<[string, string, string, string, string, string]> = [
      ["PnpFloat32View", "PNP_TYPE_F32_VIEW", "ReadonlyFloat32Array", "PnpMutableFloat32View", "PNP_TYPE_MUT_F32_VIEW", "Float32Array"],
      ["PnpFloat64View", "PNP_TYPE_F64_VIEW", "ReadonlyFloat64Array", "PnpMutableFloat64View", "PNP_TYPE_MUT_F64_VIEW", "Float64Array"],
      ["PnpInt8View", "PNP_TYPE_I8_VIEW", "ReadonlyInt8Array", "PnpMutableInt8View", "PNP_TYPE_MUT_I8_VIEW", "Int8Array"],
      ["PnpUint8View", "PNP_TYPE_U8_VIEW", "ReadonlyUint8Array", "PnpMutableUint8View", "PNP_TYPE_MUT_U8_VIEW", "Uint8Array"],
      ["PnpInt16View", "PNP_TYPE_I16_VIEW", "ReadonlyInt16Array", "PnpMutableInt16View", "PNP_TYPE_MUT_I16_VIEW", "Int16Array"],
      ["PnpUint16View", "PNP_TYPE_U16_VIEW", "ReadonlyUint16Array", "PnpMutableUint16View", "PNP_TYPE_MUT_U16_VIEW", "Uint16Array"],
      ["PnpInt32View", "PNP_TYPE_I32_VIEW", "ReadonlyInt32Array", "PnpMutableInt32View", "PNP_TYPE_MUT_I32_VIEW", "Int32Array"],
      ["PnpUint32View", "PNP_TYPE_U32_VIEW", "ReadonlyUint32Array", "PnpMutableUint32View", "PNP_TYPE_MUT_U32_VIEW", "Uint32Array"],
      ["PnpInt64View", "PNP_TYPE_I64_VIEW", "ReadonlyBigInt64Array", "PnpMutableInt64View", "PNP_TYPE_MUT_I64_VIEW", "BigInt64Array"],
      ["PnpUint64View", "PNP_TYPE_U64_VIEW", "ReadonlyBigUint64Array", "PnpMutableUint64View", "PNP_TYPE_MUT_U64_VIEW", "BigUint64Array"]
    ];

    const lines = viewPairs.map(
      ([cType, , , mType], idx) => `PNP_EXPORT void fn_${idx}(${cType} src, ${mType} dst);`
    );
    const parsed = parseCExports(lines.join("\n"));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.exports.length).toBe(10);

    for(let i = 0; i < viewPairs.length; i++) {
      const [cType, cEnum, cTs, mType, mEnum, mTs] = viewPairs[i]!;
      const exp = parsed.exports[i]!;
      expect(exp.params[0]?.cType).toBe(cType);
      expect(exp.params[0]?.abiEnum).toBe(cEnum);
      expect(exp.params[0]?.tsType).toBe(cTs);
      expect(exp.params[1]?.cType).toBe(mType);
      expect(exp.params[1]?.abiEnum).toBe(mEnum);
      expect(exp.params[1]?.tsType).toBe(mTs);
    }
  });

  test("ignores comments, strings, char literals, preprocessor lines, and handles multiline signatures", () => {
    const source = `
#define MY_MACRO \\
  PNP_EXPORT int ignored_macro(int x);
// PNP_EXPORT float ignored_line_comment(float a);
/*
 * PNP_EXPORT double ignored_block_comment(double b);
 */
static const char *msg = "PNP_EXPORT float ignored_string(float c);";

/* doc comment */
PNP_EXPORT
float /* return */
integrate_pos(
  PnpMutableFloat32View pos, // position buffer
  /* velocity */ const PnpFloat32View vel,
  float dt
) {
  const char brace = '}';
  const char *fake = "PNP_EXPORT void fake_inside_body(void);";
  (void)brace;
  (void)fake;
  if(dt > 0.0f) {
    return pos.length > 0 && vel.length > 0 ? pos.data[0] + vel.data[0] * dt : 0.0f;
  }
  return 0.0f;
}

PNP_EXPORT uint32_t count_items(PnpUint32View items);
`;
    const parsed = parseCExports(source);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.exports.map(e => e.name)).toEqual(["integrate_pos", "count_items"]);

    const integrate = parsed.exports[0]!;
    expect(integrate.isDefinition).toBe(true);
    expect(integrate.params.map(p => p.name)).toEqual(["pos", "vel", "dt"]);
    expect(integrate.params[1]?.cType).toBe("PnpFloat32View");
    expect(source.slice(integrate.nameStart, integrate.nameStart + integrate.nameLength)).toBe("integrate_pos");
    expect(source.slice(integrate.params[0]!.nameStart, integrate.params[0]!.nameStart + integrate.params[0]!.nameLength)).toBe("pos");
    expect(source.slice(integrate.params[1]!.nameStart, integrate.params[1]!.nameStart + integrate.params[1]!.nameLength)).toBe("vel");
    expect(source.slice(integrate.params[2]!.nameStart, integrate.params[2]!.nameStart + integrate.params[2]!.nameLength)).toBe("dt");

    const vts = generateVirtualTs(parsed);
    assertValidVerbatimMappings(source, vts.text, vts.mappings);
  });

  test("rejects raw pointers, arrays, variadics, non-scalar returns, duplicates, unsupported types, and static exports", () => {
    const cases: Array<{ name: string, source: string, code: string }> = [
      {
        name: "float pointer param",
        source: "PNP_EXPORT void bad(float *data);",
        code: "PNP_RAW_POINTER"
      },
      {
        name: "const float pointer param",
        source: "PNP_EXPORT void bad(const float *data);",
        code: "PNP_RAW_POINTER"
      },
      {
        name: "void pointer param",
        source: "PNP_EXPORT void bad(void *ptr);",
        code: "PNP_RAW_POINTER"
      },
      {
        name: "char pointer param",
        source: "PNP_EXPORT void bad(const char *str);",
        code: "PNP_RAW_POINTER"
      },
      {
        name: "pointer to view param",
        source: "PNP_EXPORT void bad(PnpFloat32View *view);",
        code: "PNP_RAW_POINTER"
      },
      {
        name: "pointer return type",
        source: "PNP_EXPORT float *bad(void);",
        code: "PNP_RAW_POINTER"
      },
      {
        name: "array param syntax",
        source: "PNP_EXPORT void bad(float values[]);",
        code: "PNP_ARRAY_PARAM"
      },
      {
        name: "sized array param syntax",
        source: "PNP_EXPORT void bad(uint8_t buf[16]);",
        code: "PNP_ARRAY_PARAM"
      },
      {
        name: "variadic param",
        source: "PNP_EXPORT void bad(int32_t count, ...);",
        code: "PNP_VARIADIC_PARAM"
      },
      {
        name: "sole variadic param",
        source: "PNP_EXPORT void bad(...);",
        code: "PNP_VARIADIC_PARAM"
      },
      {
        name: "non-scalar const view return",
        source: "PNP_EXPORT PnpFloat32View bad(void);",
        code: "PNP_NON_SCALAR_RETURN"
      },
      {
        name: "non-scalar mutable view return",
        source: "PNP_EXPORT PnpMutableUint8View bad(void);",
        code: "PNP_NON_SCALAR_RETURN"
      },
      {
        name: "duplicate export name",
        source: "PNP_EXPORT float dup(float a);\nPNP_EXPORT double dup(double b);",
        code: "PNP_DUPLICATE_EXPORT"
      },
      {
        name: "unsupported int type",
        source: "PNP_EXPORT int bad(int32_t a);",
        code: "PNP_UNSUPPORTED_TYPE"
      },
      {
        name: "unsupported long type",
        source: "PNP_EXPORT void bad(long a);",
        code: "PNP_UNSUPPORTED_TYPE"
      },
      {
        name: "unsupported size_t type",
        source: "PNP_EXPORT size_t bad(uint32_t a);",
        code: "PNP_UNSUPPORTED_TYPE"
      },
      {
        name: "unsupported custom struct type",
        source: "PNP_EXPORT void bad(MyStruct s);",
        code: "PNP_UNSUPPORTED_TYPE"
      },
      {
        name: "static before PNP_EXPORT",
        source: "static PNP_EXPORT float bad(float a) { return a; }",
        code: "PNP_STATIC_EXPORT"
      },
      {
        name: "static after PNP_EXPORT",
        source: "PNP_EXPORT static float bad(float a) { return a; }",
        code: "PNP_STATIC_EXPORT"
      },
      {
        name: "static inline before PNP_EXPORT",
        source: "static inline PNP_EXPORT float bad(float a) { return a; }",
        code: "PNP_STATIC_EXPORT"
      },
      {
        name: "unnamed param",
        source: "PNP_EXPORT void bad(float);",
        code: "PNP_UNNAMED_PARAM"
      },
      {
        name: "void param with name",
        source: "PNP_EXPORT void bad(void x);",
        code: "PNP_UNSUPPORTED_TYPE"
      },
      {
        name: "malformed export without parens",
        source: "PNP_EXPORT float not_a_func;",
        code: "PNP_INVALID_EXPORT"
      }
    ];

    for(const tc of cases) {
      const parsed = parseCExports(tc.source);
      const codes = parsed.diagnostics.map(d => d.code);
      expect(codes, tc.name).toContain(tc.code);
      for(const diag of parsed.diagnostics) {
        expect(diag.start, tc.name).toBeGreaterThanOrEqual(0);
        expect(diag.length, tc.name).toBeGreaterThan(0);
        expect(diag.start + diag.length, tc.name).toBeLessThanOrEqual(tc.source.length);
      }
    }
  });

  test("keeps valid exports even when another export has diagnostics", () => {
    const source = `
PNP_EXPORT float good_fn(float x) { return x * 2.0f; }
PNP_EXPORT void bad_fn(float *p);
PNP_EXPORT uint32_t also_good(PnpUint32View ids);
`;
    const parsed = parseCExports(source);
    expect(parsed.exports.map(e => e.name)).toEqual(["good_fn", "also_good"]);
    expect(parsed.diagnostics.length).toBe(1);
    expect(parsed.diagnostics[0]?.code).toBe("PNP_RAW_POINTER");
  });
});

describe("c-modules column types", () => {
  const source = `
PNP_EXPORT uint32_t columns(PnpFloat32Column a, const PnpFloat64Column b, PnpInt32Column c, PnpUint32Column d);
`;

  test("parse, declare and forward read-only strided columns", () => {
    const parsed = parseCExports(source);
    expect(parsed.diagnostics).toEqual([]);
    const params = parsed.exports[0]!.params;
    expect(params.map(p => [p.kind, p.abiEnum, p.tsType])).toEqual([
      ["f32_column", "PNP_TYPE_F32_COLUMN", "Float32Column"],
      ["f64_column", "PNP_TYPE_F64_COLUMN", "Float64Column"],
      ["i32_column", "PNP_TYPE_I32_COLUMN", "Int32Column"],
      ["u32_column", "PNP_TYPE_U32_COLUMN", "Uint32Column"]
    ]);

    const virtual = generateVirtualTs(parsed);
    expect(virtual.text).toContain("import type { Float32Column, Float64Column, Int32Column, Uint32Column } from \"partsandpatterns/ecs\";");
    expect(virtual.text).toContain("columns(a: Float32Column, b: Float64Column, c: Int32Column, d: Uint32Column): number;");
    assertValidVerbatimMappings(source, virtual.text, virtual.mappings);

    const thunks = generateCThunkSource([{ moduleId: "src/columns", exports: parsed.exports }], "shared");
    expect(thunks).toContain("(PnpFloat32Column){ (const float *)args[0].column.data, args[0].column.length, args[0].column.stride }");
    expect(thunks).toContain("(PnpFloat64Column){ (const double *)args[1].column.data, args[1].column.length, args[1].column.stride }");
    expect(thunks).toContain("(PnpInt32Column){ (const int32_t *)args[2].column.data, args[2].column.length, args[2].column.stride }");
    expect(thunks).toContain("(PnpUint32Column){ (const uint32_t *)args[3].column.data, args[3].column.length, args[3].column.stride }");
  });

  test("cannot be returned, and have no mutable or narrow forms", () => {
    const returned = parseCExports("PNP_EXPORT PnpFloat32Column f(void);");
    expect(returned.diagnostics.map(d => d.code)).toEqual(["PNP_NON_SCALAR_RETURN"]);
    for(const type of ["PnpMutableFloat32Column", "PnpInt8Column", "PnpFloat32Column *"]) {
      expect(parseCExports(`PNP_EXPORT void f(${type} a);`).exports).toEqual([]);
    }
  });
});

describe("c-modules generateVirtualTs", () => {
  test("imports only referenced Readonly typed array types and produces exact SpanMap segments", () => {
    const source = `
PNP_EXPORT void step(
  PnpFloat32View vel,
  PnpMutableFloat32View pos,
  PnpInt64View ids,
  float dt
);
PNP_EXPORT bool is_ready(void);
`;
    const parsed = parseCExports(source, "sim.c");
    const result = generateVirtualTs(parsed);

    expect(result.extension).toBe(".ts");
    expect(result.diagnostics).toEqual([]);
    expect(result.text).toBe(
      "import type { ReadonlyBigInt64Array, ReadonlyFloat32Array } from \"partsandpatterns/ecs\";\n\n" +
      "export declare function step(vel: ReadonlyFloat32Array, pos: Float32Array, ids: ReadonlyBigInt64Array, dt: number): void;\n" +
      "export declare function is_ready(): boolean;\n"
    );

    assertValidVerbatimMappings(source, result.text, result.mappings);

    const spanMap = new SpanMap(
      result.mappings.map(([vStart, vLen, oStart, oLen, kind]) => ({
        virtualStart: vStart,
        virtualEnd: vStart + vLen,
        originalStart: oStart,
        originalEnd: oStart + oLen,
        kind
      }))
    );

    const fnIdx = result.text.indexOf("step(");
    const mappedFn = spanMap.virtualToOriginalSpan({ pos: fnIdx, end: fnIdx + 4 });
    expect(mappedFn.fidelity).toBe(SpanMapFidelity.Exact);
    expect(source.slice(mappedFn.range.pos, mappedFn.range.end)).toBe("step");

    const paramIdx = result.text.indexOf("vel:");
    const mappedParam = spanMap.virtualToOriginalSpan({ pos: paramIdx, end: paramIdx + 3 });
    expect(mappedParam.fidelity).toBe(SpanMapFidelity.Exact);
    expect(source.slice(mappedParam.range.pos, mappedParam.range.end)).toBe("vel");
  });

  test("omits import line when no Readonly view types are referenced and handles empty files", () => {
    const scalarParsed = parseCExports("PNP_EXPORT float add(float a, PnpMutableFloat32View out);");
    const scalarTs = generateVirtualTs(scalarParsed);
    expect(scalarTs.text).not.toContain("import type");
    expect(scalarTs.text).toBe("export declare function add(a: number, out: Float32Array): number;\n");
    assertValidVerbatimMappings(scalarParsed.source, scalarTs.text, scalarTs.mappings);

    const emptyParsed = parseCExports("static int helper(int x) { return x; }");
    const emptyTs = generateVirtualTs(emptyParsed);
    expect(emptyTs.text).toBe("export {};\n");
    expect(emptyTs.mappings).toEqual([]);
  });

  test("supports custom ecsModule specifier", () => {
    const parsed = parseCExports("PNP_EXPORT void read(PnpUint8View bytes);");
    const result = generateVirtualTs(parsed, { ecsModule: "./ecs" });
    expect(result.text).toContain("from \"./ecs\";");
  });
});

describe("c-modules generateCThunkSource", () => {
  test("generates shared and static thunk tables with proper conversions", () => {
    const modA = parseCExports(`
PNP_EXPORT void reset(void);
PNP_EXPORT int8_t clamp_i8(int8_t v, uint16_t lim);
PNP_EXPORT uint64_t hash_bytes(PnpUint8View bytes, PnpMutableFloat32View out);
`);
    const modB = parseCExports(`
PNP_EXPORT bool toggle(bool flag);
`);
    const entries: CThunkModuleEntry[] = [
      { moduleId: "sim/a", exports: modA.exports },
      { moduleId: "sim/b", exports: modB.exports }
    ];

    const shared = generateCThunkSource(entries, "shared");
    expect(shared).toContain("#include <partsandpatterns_c_abi.h>");
    expect(shared).toContain("PNP_EXPORT const PnpExportDesc *pnp_get_module_exports(uint32_t *out_count)");
    expect(shared).not.toContain("pnp_get_static_exports");
    expect(shared).toContain("(void)args;");
    expect(shared).toContain("(void)ret;");
    expect(shared).toContain("ret->i32 = (int32_t)(clamp_i8((int8_t)args[0].i32, (uint16_t)args[1].u32));");
    expect(shared).toContain("(PnpUint8View){ (const uint8_t *)args[0].view.data, args[0].view.length }");
    expect(shared).toContain("(PnpMutableFloat32View){ (float *)args[1].view.data, args[1].view.length }");
    expect(shared).toContain("{ \"sim/a\", \"reset\", 0u, NULL, (uint8_t)PNP_TYPE_VOID, pnp_thunk_0 }");
    expect(shared).toContain("{ \"sim/b\", \"toggle\", 1u, pnp_params_3, (uint8_t)PNP_TYPE_BOOL, pnp_thunk_3 }");

    const stat = generateCThunkSource(entries, "static");
    expect(stat).toContain("const PnpExportDesc *pnp_get_static_exports(uint32_t *out_count)");
    expect(stat).not.toContain("pnp_get_module_exports");
  });

  test("handles empty export list without zero-length arrays", () => {
    const shared = generateCThunkSource([], "shared");
    expect(shared).toContain("*out_count = 0u;");
    expect(shared).toContain("return NULL;");
    expect(shared).not.toContain("pnp_exports[]");

    const stat = generateCThunkSource([], "static");
    expect(stat).toContain("pnp_get_static_exports");
    expect(stat).toContain("return NULL;");
  });
});

describe("c-modules generateJsShim", () => {
  test("generates an ES module binding through getNativeHostGlobal().cModules.bind", () => {
    const parsed = parseCExports(`
PNP_EXPORT float add(float a, float b);
PNP_EXPORT void clear(PnpMutableFloat32View buf);
`);
    const shim = generateJsShim("math/vec", parsed.exports);
    expect(shim).toContain("import { getNativeHostGlobal } from \"partsandpatterns/platform\";");
    expect(shim).toContain("getNativeHostGlobal()?.cModules");
    expect(shim).toContain("cModules.bind(PNP_MODULE_ID, name)");
    expect(shim).toContain("export function add(...args)");
    expect(shim).toContain("export function clear(...args)");

    // Verify generated shim throws cleanly when host cModules is missing, and delegates when present.
    const body = shim.replace(/^import[^\n]+\n/, "");
    const makeModule = new Function(
      "getNativeHostGlobal",
      body.replaceAll("export function ", "function ") + "\nreturn { add, clear };"
    ) as (fn: () => unknown) => { add(a: number, b: number): number, clear(buf: Float32Array): void };

    const missingHostMod = makeModule(() => undefined);
    expect(() => missingHostMod.add(1, 2)).toThrow("not loaded in the current host");

    const boundCalls: Array<[string, string]> = [];
    const loadedMod = makeModule(() => ({
      cModules: {
        bind(moduleId: string, name: string) {
          boundCalls.push([moduleId, name]);
          if(name === "add") return (a: number, b: number) => a + b;
          return undefined;
        }
      }
    }));
    expect(loadedMod.add(2, 3)).toBe(5);
    expect(loadedMod.add(10, 20)).toBe(30);
    expect(boundCalls).toEqual([["math/vec", "add"]]);
    expect(() => loadedMod.clear(new Float32Array(2))).toThrow("does not export \"clear\"");
  });

  test("emits empty ES module when there are no exports", () => {
    expect(generateJsShim("empty", [])).toBe("export {};\n");
  });
});
