// Column filter types and evaluator. Nothing here needs the native host.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  acquireSelection,
  columnRef,
  evaluateFilters,
  releaseSelection,
  RowSelection,
  type ColumnRef,
  type ColumnResolver,
  type ColumnView
} from "../src/math/filter.ts";
import { defineFilter, lessThan, withinCircle, type FilterDescriptor } from "../src/math/index.ts";
import type { ReadonlyFloat32Array, ReadonlyInt32Array, ReadonlyUint8Array } from "../src/ecs/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const CORE_PKG_DIR = resolve(REPO_ROOT, "packages", "core");
const HEX_SOURCE = resolve(import.meta.dir, "fixtures", "native-filters", "hex-distance.c");

const health = columnRef("f32", "health.value");
const armor = columnRef("i32", "armor.value");

// TypeScript stand-ins for kernels, following the same contract.
const below = defineFilter((selected: Uint32Array, count: number, values: ReadonlyFloat32Array, limit: number) => {
  let kept = 0;
  for(let i = 0; i < count; i++) {
    const row = selected[i]!;
    if(values[row]! < limit) selected[kept++] = row;
  }
  return kept;
});

const equals = defineFilter((selected: Uint32Array, count: number, values: ReadonlyInt32Array, wanted: number) => {
  let kept = 0;
  for(let i = 0; i < count; i++) {
    const row = selected[i]!;
    if(values[row] === wanted) selected[kept++] = row;
  }
  return kept;
});

function columns(views: Array<[ColumnRef, ColumnView]>): ColumnResolver {
  const map = new Map(views);
  return ref => map.get(ref)!;
}

function run(filters: readonly FilterDescriptor[], rowCount: number, resolver: ColumnResolver): number[] {
  const selection = acquireSelection();
  const count = evaluateFilters(filters, rowCount, resolver, selection);
  expect(selection.count).toBe(count);
  const rows = Array.from(selection.rows.subarray(0, count));
  releaseSelection(selection);
  return rows;
}

describe("filter evaluator", () => {
  const resolver = columns([
    [health, new Float32Array([10, 90, 20, 30, 5])],
    [armor, new Int32Array([1, 1, 2, 1, 1])]
  ]);

  test("keeps passing rows in ascending order and ANDs filters", () => {
    expect(run([], 5, resolver)).toEqual([0, 1, 2, 3, 4]);
    expect(run([below(health, 25)], 5, resolver)).toEqual([0, 2, 4]);
    expect(run([below(health, 25), equals(armor, 1)], 5, resolver)).toEqual([0, 4]);
    expect(run([below(health, 1000)], 5, resolver)).toEqual([0, 1, 2, 3, 4]);
  });

  test("handles no rows and no matches, and stops once nothing is left", () => {
    let calls = 0;
    const counted = defineFilter((_selected: Uint32Array, count: number) => {
      calls++;
      return count;
    });
    expect(run([counted()], 0, resolver)).toEqual([]);
    expect(calls).toBe(0);
    expect(run([below(health, 0), counted()], 5, resolver)).toEqual([]);
    expect(calls).toBe(0);
  });

  test("resolves columns again on every call and reuses the selection buffer", () => {
    const filter = [below(health, 25)];
    const selection = new RowSelection();
    const large = new Float32Array(100).fill(1);
    expect(evaluateFilters(filter, 100, () => large, selection)).toBe(100);
    const buffer = selection.rows;
    expect(buffer[99]).toBe(99);
    expect(evaluateFilters(filter, 3, () => new Float32Array([50, 1, 50]), selection)).toBe(1);
    expect(selection.rows).toBe(buffer);
    expect(selection.rows[0]).toBe(1);
    expect(evaluateFilters(filter, 100, () => large, selection)).toBe(100);
    expect(Array.from(selection.rows.subarray(0, 100))).toEqual(Array.from({ length: 100 }, (_, i) => i));
  });

  test("sizes selections around powers of two", () => {
    for(const rowCount of [1, 2, 3, 4, 5, 63, 64, 65, 1025]) {
      const rows = run([], rowCount, resolver);
      expect(rows.length).toBe(rowCount);
      expect(rows[rowCount - 1]).toBe(rowCount - 1);
    }
  });

  test("gives nested evaluations separate buffers", () => {
    const outer = acquireSelection();
    evaluateFilters([below(health, 25)], 5, resolver, outer);
    const inner = acquireSelection();
    expect(inner).not.toBe(outer);
    evaluateFilters([equals(armor, 2)], 5, resolver, inner);
    expect(Array.from(outer.rows.subarray(0, outer.count))).toEqual([0, 2, 4]);
    expect(Array.from(inner.rows.subarray(0, inner.count))).toEqual([2]);
    releaseSelection(inner);
    releaseSelection(inner);
    releaseSelection(outer);
    const first = acquireSelection();
    const second = acquireSelection();
    expect(first).not.toBe(second);
    releaseSelection(first);
    releaseSelection(second);
  });

  test("passes any number of scalar arguments through", () => {
    const seen: unknown[][] = [];
    for(let arity = 0; arity <= 8; arity++) {
      const spy = defineFilter((_selected: Uint32Array, count: number, ...rest: number[]) => {
        seen.push(rest);
        return count;
      });
      run([spy(...Array.from({ length: arity }, (_, i) => i))], 2, resolver);
      expect(seen[arity]).toEqual(Array.from({ length: arity }, (_, i) => i));
    }
  });

  test("rejects columns and arguments a kernel could not read correctly", () => {
    const position = columnRef("f32", "position.value", 2);
    const untyped = below as (values: unknown, limit: number) => FilterDescriptor;
    expect(() => untyped(position, 1)).toThrow(/"position\.value" is strided \(stride 2\)/);
    expect(() => untyped({ x: 1 }, 1)).toThrow(/argument 1 must be a column reference/);
    expect(() => run([below(health, 25)], 6, resolver)).toThrow(/"health\.value" has 5 rows, expected at least 6/);
    const broken = defineFilter((_selected: Uint32Array, count: number) => count + 1);
    expect(() => run([broken()], 5, resolver)).toThrow(/returned 6 for 5/);
  });
});

describe("built-in filters without a host", () => {
  test("reject unsupported columns by name", () => {
    const untyped = lessThan as (values: unknown, limit: number) => FilterDescriptor;
    expect(() => untyped(armor, 1)).toThrow(/lessThan\(\) only supports f32 columns, and "armor\.value" is i32/);
    expect(() => untyped(columnRef("f32", "position.value", 2), 1)).toThrow(/strided columns.*stride 2/);
    expect(() => untyped(12, 1)).toThrow(/expects a column reference/);
    const untypedCircle = withinCircle as (x: unknown, y: unknown, center: [number, number], radius: number) => FilterDescriptor;
    expect(() => untypedCircle(health, armor, [0, 0], 1)).toThrow(/withinCircle\(\) only supports f32 columns/);
  });

  test("reject a negative radius", () => {
    const x = columnRef("f32", "position.x");
    for(const radius of [-1, -Infinity]) {
      expect(() => withinCircle(x, x, [0, 0], radius)).toThrow(RangeError);
      expect(() => withinCircle(x, x, [0, 0], radius)).toThrow(/radius must not be negative/);
    }
    expect(withinCircle(x, x, [0, 0], 0).columns.length).toBe(2);
  });

  test("fail clearly when used, not when imported or described", () => {
    const global = globalThis as { __partsAndPatternsHost?: unknown };
    const previous = global.__partsAndPatternsHost;
    delete global.__partsAndPatternsHost;
    try {
      const resolver = columns([[health, new Float32Array([1])]]);
      const less = lessThan(health, 25);
      const circle = withinCircle(health, health, { x: 0, y: 0 }, 10);
      expect(() => run([less], 1, resolver)).toThrow(/built-in "less_than" filter needs the Parts and Patterns native host/);
      expect(() => run([circle], 1, resolver)).toThrow(/built-in "within_circle" filter needs/);
    } finally {
      if(previous !== undefined) global.__partsAndPatternsHost = previous;
    }
  });
});

// Checked by `bun run typecheck`; never called.
export function filterTypeTests(): void {
  const f32 = columnRef("f32", "a");
  const i32 = columnRef("i32", "b");
  const bytes = columnRef("u8", "c");
  const strided = columnRef("f32", "d", 2);

  const ok: FilterDescriptor[] = [
    lessThan(f32, 25),
    withinCircle(f32, f32, { x: 0, y: 0 }, 10),
    withinCircle(f32, f32, [0, 0], 10)
  ];
  // @ts-expect-error a plain number is not a column
  lessThan(25, 25);
  // @ts-expect-error only f32 columns
  lessThan(i32, 25);
  // @ts-expect-error strided columns are not tightly packed
  lessThan(strided, 25);
  // @ts-expect-error a column is not a scalar
  lessThan(f32, f32);
  // @ts-expect-error both coordinates must be f32 columns
  withinCircle(f32, i32, [0, 0], 10);

  // A declaration shaped like the one generated for a `.c` import.
  const kernel = null as unknown as (
    selected: Uint32Array,
    count: number,
    q: { readonly [Symbol.toStringTag]: "Int32Array" },
    mask: ReadonlyUint8Array,
    limit: number,
    exact: boolean
  ) => number;
  const filter = defineFilter(kernel);
  ok.push(filter(i32, bytes, 3, true));
  // @ts-expect-error wrong element type
  filter(f32, bytes, 3, true);
  // @ts-expect-error a plain number is not a column
  filter(1, bytes, 3, true);
  // @ts-expect-error a boolean is not a column
  filter(i32, true, 3, true);
  // @ts-expect-error boolean scalars need a boolean
  filter(i32, bytes, 3, 1);
  // @ts-expect-error every parameter is required
  filter(i32, bytes, 3);

  // @ts-expect-error a kernel must not be able to write a column
  defineFilter((_selected: Uint32Array, count: number, _values: Float32Array) => count);
  // @ts-expect-error one writable column is enough to reject it
  defineFilter((_selected: Uint32Array, count: number, _q: ReadonlyInt32Array, _out: Int32Array, _limit: number) => count);

  // @ts-expect-error a kernel takes the Uint32Array of rows first
  defineFilter((selected: Float32Array, count: number) => count + selected.length);
  // @ts-expect-error a kernel returns the new count
  defineFilter((_selected: Uint32Array, _count: number) => {});

  function predicate(): FilterDescriptor {
    // @ts-expect-error a filter callback returns descriptors, not booleans
    return true;
  }
  ok.push(predicate());
  // @ts-expect-error a column reference is not a row value
  if(f32 < 25) ok.length = 0;
}

describe("filters over imported C functions", () => {
  test("are typed from the C signature through the content mapper", () => {
    const dir = mkdtempSync(join(tmpdir(), "pnp-filter-tsc-"));
    try {
      copyFileSync(HEX_SOURCE, join(dir, "hex-distance.c"));
      writeFileSync(join(dir, "writes-column.c"), [
        "#include <partsandpatterns.h>",
        "PNP_EXPORT uint32_t writes_column(PnpMutableUint32View selected, uint32_t count, PnpMutableFloat32View values);"
      ].join("\n"));
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
        compilerOptions: {
          noEmit: true,
          strict: true,
          module: "Preserve",
          moduleResolution: "bundler",
          allowImportingTsExtensions: true,
          target: "ESNext",
          skipLibCheck: true,
          paths: {
            "partsandpatterns/ecs": [join(CORE_PKG_DIR, "src", "ecs", "index.ts")],
            "partsandpatterns/math": [join(CORE_PKG_DIR, "src", "math", "index.ts")]
          }
        },
        contentMappers: [{ package: CORE_PKG_DIR }]
      }));
      writeFileSync(join(dir, "main.ts"), [
        "import { defineFilter, type ColumnRef, type FilterDescriptor } from \"partsandpatterns/math\";",
        "import { within_hex_distance } from \"./hex-distance.c\";",
        "declare const q: ColumnRef<\"i32\", 1>;",
        "declare const f: ColumnRef<\"f32\", 1>;",
        "const withinHexDistance = defineFilter(within_hex_distance);",
        "export const ok: FilterDescriptor = withinHexDistance(q, q, 0, 0, 3);",
        "// @ts-expect-error a plain number is not a column",
        "withinHexDistance(1, q, 0, 0, 3);",
        "// @ts-expect-error wrong element type",
        "withinHexDistance(q, f, 0, 0, 3);",
        "// @ts-expect-error a column is not a scalar",
        "withinHexDistance(q, q, q, 0, 3);",
        "// @ts-expect-error every parameter is required",
        "withinHexDistance(q, q, 0, 0);",
        "import { writes_column } from \"./writes-column.c\";",
        "// @ts-expect-error a mutable column view would let the kernel write",
        "defineFilter(writes_column);"
      ].join("\n"));

      const result = spawnSync("bun", ["x", "tsc", "-p", join(dir, "tsconfig.json"), "--noEmit", "--runExternalCode"], {
        cwd: REPO_ROOT,
        encoding: "utf8"
      });
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
