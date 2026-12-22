// Column filter types and evaluator. Nothing here needs the native host.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  acquireSelection,
  columnGroup,
  columnRef,
  evaluateFilters,
  releaseSelection,
  RowSelection,
  type ColumnRef,
  type ColumnResolver,
  type ColumnView
} from "../src/math/filter.ts";
import {
  atLeast,
  atMost,
  between,
  defineFilter,
  equalTo,
  greaterThan,
  lessThan,
  Rect,
  withinCircle,
  withinRect,
  withinSphere,
  type FilterDescriptor
} from "../src/math/index.ts";
import type {
  Float32Column,
  Int32Column,
  ReadonlyFloat32Array,
  ReadonlyInt32Array,
  Uint32Column
} from "../src/ecs/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const CORE_PKG_DIR = resolve(REPO_ROOT, "packages", "core");
const HEX_SOURCE = resolve(import.meta.dir, "fixtures", "native-filters", "hex-distance.c");

const health = columnRef("f32", "health.value");
const armor = columnRef("i32", "armor.value");

// TypeScript stand-ins for kernels, following the same contract.
const below = defineFilter((selected: Uint32Array, count: number, values: Float32Column, limit: number) => {
  let kept = 0;
  for(let i = 0; i < count; i++) {
    const row = selected[i]!;
    if(values.data[values.offset + row * values.stride]! < limit) selected[kept++] = row;
  }
  return kept;
});

const equals = defineFilter((selected: Uint32Array, count: number, values: Int32Column, wanted: number) => {
  let kept = 0;
  for(let i = 0; i < count; i++) {
    const row = selected[i]!;
    if(values.data[values.offset + row * values.stride] === wanted) selected[kept++] = row;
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

  test("binds interleaved columns to one object, rebound for each set of rows", () => {
    const seen: Array<{ column: Float32Column, data: unknown, offset: number, stride: number, length: number }> = [];
    const spy = defineFilter((_selected: Uint32Array, count: number, column: Float32Column) => {
      seen.push({ column, data: column.data, offset: column.offset, stride: column.stride, length: column.length });
      return count;
    });
    const filter = spy(columnRef("f32", "position.z", 3, 2));
    const first = new Float32Array(9);
    const second = new Float32Array(6);
    run([filter], 3, () => first);
    run([filter], 2, () => second);
    expect(seen.map(({ data, offset, stride, length }) => [data, offset, stride, length]))
      .toEqual([[first, 2, 3, 3], [second, 2, 3, 2]]);
    expect(seen[1]!.column).toBe(seen[0]!.column);
  });

  test("keeps the outer columns when a kernel runs its own filter again", () => {
    const outer = new Float32Array([1, 2, 3]);
    const inner = new Float32Array([4, 5]);
    let nested: FilterDescriptor | undefined;
    const lengths: number[] = [];
    const filter = defineFilter((_selected: Uint32Array, count: number, column: Float32Column) => {
      if(column.data === outer) {
        run([nested!], 2, () => inner);
        expect(column.data).toBe(outer);
      }
      lengths.push(column.length);
      return count;
    });
    nested = filter(health);
    run([nested], 3, () => outer);
    expect(lengths).toEqual([2, 3]);
  });

  test("rejects columns and arguments a kernel could not read correctly", () => {
    const untyped = below as (values: unknown, limit: number) => FilterDescriptor;
    const position = columnGroup({ x: columnRef("f32", "position.x", 2) }, "position", "position.x");
    expect(() => untyped(position, 1)).toThrow(/"position" is a group of columns.*such as position\.x\./);
    expect(() => untyped({ x: 1 }, 1)).toThrow(/argument 1 must be a column reference/);
    expect(() => run([below(health, 25)], 6, resolver)).toThrow(/"health\.value" has 5 rows, expected at least 6/);
    // Five elements hold two whole rows of stride 3 from offset 1
    const z = columnRef("f32", "position.z", 3, 1);
    expect(run([below(z, 100)], 2, () => new Float32Array(5))).toEqual([0, 1]);
    expect(() => run([below(z, 100)], 3, () => new Float32Array(5))).toThrow(/"position\.z" has 2 rows, expected at least 3/);
    const broken = defineFilter((_selected: Uint32Array, count: number) => count + 1);
    expect(() => run([broken()], 5, resolver)).toThrow(/returned 6 for 5/);
  });
});

describe("built-in filters without a host", () => {
  const comparisons = { lessThan, atMost, greaterThan, atLeast, equalTo };

  test("describe comparisons over every element type, and spatial filters over f32 only", () => {
    const position = columnGroup({ x: columnRef("f32", "position.x", 2) }, "position", "position.x");
    const x = columnRef("f32", "position.x");
    for(const [name, comparison] of Object.entries({ ...comparisons, between })) {
      for(const element of ["f32", "f64", "i32", "u32"] as const) {
        expect(comparison(columnRef(element, "a"), 1, 2).columns.length, name).toBe(1);
      }
      const untyped = comparison as (values: unknown, a: number, b: number) => FilterDescriptor;
      expect(() => untyped(12, 1, 2)).toThrow(`${name}() expects a column reference`);
      expect(() => untyped(position, 1, 2)).toThrow(/such as position\.x\./);
    }

    type Untyped = (...args: unknown[]) => FilterDescriptor;
    const area = new Rect(0, 0, 1, 1);
    expect(() => (withinCircle as Untyped)(x, armor, [0, 0], 1)).toThrow(/withinCircle\(\) only supports f32 columns/);
    expect(() => (withinRect as Untyped)(armor, x, area)).toThrow(/withinRect\(\) only supports f32 columns/);
    expect(() => (withinRect as Untyped)(x, position, area)).toThrow(/such as position\.x\./);
    expect(() => (withinSphere as Untyped)(x, x, armor, [0, 0, 0], 1))
      .toThrow(/withinSphere\(\) only supports f32 columns, and "armor\.value" is i32/);
    expect(withinRect(x, x, area).columns.length).toBe(2);
    expect(withinSphere(x, x, x, [0, 0, 0], 0).columns.length).toBe(3);
  });

  test("reject a negative radius", () => {
    const x = columnRef("f32", "position.x");
    for(const radius of [-1, -Infinity]) {
      expect(() => withinCircle(x, x, [0, 0], radius)).toThrow(RangeError);
      expect(() => withinCircle(x, x, [0, 0], radius)).toThrow(/radius must not be negative/);
      expect(() => withinSphere(x, x, x, [0, 0, 0], radius)).toThrow(RangeError);
      expect(() => withinSphere(x, x, x, [0, 0, 0], radius)).toThrow(/withinSphere\(\) radius must not be negative/);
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
      for(const [filter, name] of [
        [atMost(health, 1), "at_most"],
        [greaterThan(health, 0), "greater_than"],
        [atLeast(health, 1), "at_least"],
        [equalTo(health, 1), "equal_to"],
        [between(health, 0, 1), "between"],
        [withinRect(health, health, new Rect(0, 0, 1, 1)), "within_rect"],
        [withinSphere(health, health, health, [0, 0, 0], 1), "within_sphere"]
      ] as const) {
        expect(() => run([filter], 1, resolver)).toThrow(`built-in "${name}" filter needs`);
      }
    } finally {
      if(previous !== undefined) global.__partsAndPatternsHost = previous;
    }
  });
});

// Checked by `bun run typecheck`; never called.
export function filterTypeTests(): void {
  const f32 = columnRef("f32", "a");
  const i32 = columnRef("i32", "b");
  const u32 = columnRef("u32", "c");
  const strided = columnRef("f32", "d", 3, 2);

  const ok: FilterDescriptor[] = [
    lessThan(f32, 25),
    lessThan(strided, 25),
    withinCircle(f32, strided, { x: 0, y: 0 }, 10),
    withinCircle(f32, f32, [0, 0], 10)
  ];
  // @ts-expect-error a plain number is not a column
  lessThan(25, 25);
  const f64 = columnRef("f64", "e");
  for(const column of [f32, f64, i32, u32, strided]) {
    ok.push(lessThan(column, 1), atMost(column, 1), greaterThan(column, 1), atLeast(column, 1), equalTo(column, 1));
    ok.push(between(column, 0, 1));
  }
  const area = { x: 0, y: 0, width: 1, height: 1 };
  ok.push(
    withinRect(f32, strided, area),
    withinRect(f32, f32, new Rect()),
    withinSphere(f32, f32, strided, { x: 0, y: 0, z: 0 }, 1),
    withinSphere(f32, f32, f32, [0, 0, 0], 1)
  );

  const group = columnGroup({ x: f32 }, "position", "position.x");
  // @ts-expect-error a composite is a group of columns, not a column
  atMost(group, 1);
  // @ts-expect-error a composite is a group of columns, not a column
  between(group, 0, 1);
  // @ts-expect-error a plain number is not a column
  greaterThan(1, 1);
  // @ts-expect-error the value compared against is a number
  atLeast(f32, "1");
  // @ts-expect-error a column is not a scalar
  equalTo(i32, i32);
  // @ts-expect-error both ends are required
  between(f32, 0);
  // @ts-expect-error spatial filters read f32 columns
  withinRect(f32, f64, area);
  // @ts-expect-error spatial filters read f32 columns
  withinSphere(f32, f32, u32, [0, 0, 0], 1);
  // @ts-expect-error an area has a width and a height
  withinRect(f32, f32, { x: 0, y: 0 });
  // @ts-expect-error a circle is not a rectangle
  withinRect(f32, f32, [0, 0]);
  // @ts-expect-error a sphere has a three-dimensional centre
  withinSphere(f32, f32, f32, [0, 0], 1);
  // @ts-expect-error a column is not a scalar
  lessThan(f32, f32);
  // @ts-expect-error both coordinates must be f32 columns
  withinCircle(f32, i32, [0, 0], 10);

  // A declaration shaped like the one generated for a `.c` import.
  const kernel = null as unknown as (
    selected: Uint32Array,
    count: number,
    q: Int32Column,
    mask: Uint32Column,
    limit: number,
    exact: boolean
  ) => number;
  const filter = defineFilter(kernel);
  ok.push(filter(i32, u32, 3, true));
  // @ts-expect-error wrong element type
  filter(f32, u32, 3, true);
  // @ts-expect-error a plain number is not a column
  filter(1, u32, 3, true);
  // @ts-expect-error a boolean is not a column
  filter(i32, true, 3, true);
  // @ts-expect-error boolean scalars need a boolean
  filter(i32, u32, 3, 1);
  // @ts-expect-error every parameter is required
  filter(i32, u32, 3);

  // @ts-expect-error kernels take columns, not views
  defineFilter((_selected: Uint32Array, count: number, _values: ReadonlyFloat32Array) => count);
  // @ts-expect-error a kernel must not be able to write a column
  defineFilter((_selected: Uint32Array, count: number, _values: Float32Array) => count);
  // @ts-expect-error one view is enough to reject it
  defineFilter((_selected: Uint32Array, count: number, _q: Int32Column, _out: ReadonlyInt32Array, _limit: number) => count);
  // @ts-expect-error column data must be read-only
  defineFilter((_selected: Uint32Array, count: number, _v: { data: Float32Array, offset: number, stride: number, length: number }) => count);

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
      writeFileSync(join(dir, "views.c"), [
        "#include <partsandpatterns.h>",
        "PNP_EXPORT uint32_t writes_column(PnpMutableUint32View selected, uint32_t count, PnpMutableFloat32View values);",
        "PNP_EXPORT uint32_t reads_view(PnpMutableUint32View selected, uint32_t count, PnpFloat32View values);",
        "PNP_EXPORT uint32_t reads_wide(PnpMutableUint32View selected, uint32_t count, PnpFloat64Column a, PnpUint32Column b);"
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
        "declare const q: ColumnRef<\"i32\">;",
        "declare const f: ColumnRef<\"f32\">;",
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
        "import { reads_view, reads_wide, writes_column } from \"./views.c\";",
        "// @ts-expect-error a mutable view would let the kernel write",
        "defineFilter(writes_column);",
        "// @ts-expect-error kernels take columns, not views",
        "defineFilter(reads_view);",
        "declare const d: ColumnRef<\"f64\">;",
        "declare const u: ColumnRef<\"u32\">;",
        "const wide = defineFilter(reads_wide);",
        "export const ok2: FilterDescriptor = wide(d, u);",
        "// @ts-expect-error wrong element types",
        "wide(f, u);"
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
