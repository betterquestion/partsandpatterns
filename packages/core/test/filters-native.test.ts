// Built-in and game-written filter kernels, run in the embedded QuickJS host.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build as esbuild } from "esbuild";
import { compileCModulesShared, createCModulesPlugin, nativeSharedLibExtension, type CompiledCModule } from "../src/cli/c-esbuild.ts";
import { assertNativeHostBuilt } from "../src/native/index.ts";

const CORE_SRC = resolve(import.meta.dir, "..", "src");
const HEX_SOURCE = resolve(import.meta.dir, "fixtures", "native-filters", "hex-distance.c");

const SCRIPT = `
import { defineFilter, lessThan, withinCircle } from "partsandpatterns/math";
import { acquireSelection, columnRef, evaluateFilters, releaseSelection } from ${JSON.stringify(join(CORE_SRC, "math", "filter.ts"))};
import { within_hex_distance } from "./hex-distance.c";

const withinHexDistance = defineFilter(within_hex_distance);

const x = columnRef("f32", "position.x");
const y = columnRef("f32", "position.y");
const health = columnRef("f32", "health.value");
const q = columnRef("i32", "hex.q");
const r = columnRef("i32", "hex.r");

function run(filters, rowCount, views) {
  const selection = acquireSelection();
  const count = evaluateFilters(filters, rowCount, ref => views.get(ref), selection);
  const rows = Array.from(selection.rows.subarray(0, count));
  releaseSelection(selection);
  return rows;
}

function reference(rowCount, passes) {
  const rows = [];
  for(let i = 0; i < rowCount; i++) {
    if(passes(i)) rows.push(i);
  }
  return rows;
}

function errorOf(fn) {
  try {
    fn();
    return "no error";
  } catch(err) {
    return err.name + ": " + err.message;
  }
}

const cModules = globalThis.__partsAndPatternsHost.cModules;

// Boundaries of lessThan.
const values = new Float32Array([25 - 0.000002, 25, 25 + 0.000002, -Infinity, Infinity, NaN, -0, 0]);
const healthViews = new Map([[health, values]]);
const limits = [25, 0, NaN, Infinity, -Infinity].map(limit => ({
  rows: run([lessThan(health, limit)], values.length, healthViews),
  expected: reference(values.length, i => values[i] < limit)
}));
// Neither 0.7 nor 0.1 is exact in f32: one rounds below the limit and one above it.
const inexact = [0.7, 0.1].map(limit => {
  const stored = new Float32Array([limit]);
  return {
    rows: run([lessThan(health, limit)], 1, new Map([[health, stored]])),
    expected: reference(1, i => stored[i] < limit)
  };
});

// Boundaries of withinCircle.
const px = new Float32Array([3, 5, 5.000001, 0, NaN, 0, Infinity, -Infinity, -3]);
const py = new Float32Array([4, 0, 0, 0, 0, NaN, 0, 0, -4]);
const pointViews = new Map([[x, px], [y, py]]);
const circles = [
  [[0, 0], 5], [{ x: 0, y: 0 }, 0], [[NaN, 0], 5], [[0, 0], NaN], [[0, 0], Infinity], [[Infinity, 0], 5]
].map(([center, radius]) => {
  const cx = Array.isArray(center) ? center[0] : center.x;
  const cy = Array.isArray(center) ? center[1] : center.y;
  return {
    rows: run([withinCircle(x, y, center, radius)], px.length, pointViews),
    expected: reference(px.length, i => (px[i] - cx) ** 2 + (py[i] - cy) ** 2 <= radius * radius)
  };
});

// Random rows with special values mixed in, one filter and three combined.
const N = 4001;
let seed = 148;
function random() {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}
const specials = [NaN, Infinity, -Infinity, 0, 25];
function column(low, high) {
  const out = new Float32Array(N);
  for(let i = 0; i < N; i++) out[i] = random() < 0.05 ? specials[Math.floor(random() * specials.length)] : low + random() * (high - low);
  return out;
}
const hx = column(-100, 100);
const hy = column(-100, 100);
const hp = column(0, 100);
const hq = new Int32Array(N);
const hr = new Int32Array(N);
for(let i = 0; i < N; i++) {
  hq[i] = Math.floor(random() * 21) - 10;
  hr[i] = Math.floor(random() * 21) - 10;
}
const views = new Map([[x, hx], [y, hy], [health, hp], [q, hq], [r, hr]]);
const center = { x: 10, y: -5 };
const inCircle = i => (hx[i] - 10) ** 2 + (hy[i] + 5) ** 2 <= 60 * 60;
const low = i => hp[i] < 40;
const inHex = i => (Math.abs(hq[i] - 2) + Math.abs(hr[i] + 1) + Math.abs(hq[i] - 2 + hr[i] + 1)) / 2 <= 6;
const randomCases = [
  { rows: run([lessThan(health, 40)], N, views), expected: reference(N, low) },
  { rows: run([withinCircle(x, y, center, 60)], N, views), expected: reference(N, inCircle) },
  { rows: run([withinHexDistance(q, r, 2, -1, 6)], N, views), expected: reference(N, inHex) },
  {
    rows: run([withinCircle(x, y, center, 60), lessThan(health, 40)], N, views),
    expected: reference(N, i => inCircle(i) && low(i))
  },
  {
    rows: run([lessThan(health, 40), withinHexDistance(q, r, 2, -1, 6), withinCircle(x, y, center, 60)], N, views),
    expected: reference(N, i => low(i) && inHex(i) && inCircle(i))
  }
];

const ones = new Map([[health, new Float32Array(100).fill(1)]]);
const all = run([lessThan(health, 2)], 100, ones).length;
const none = run([lessThan(health, 1)], 100, ones).length;
const empty = run([lessThan(health, 2)], 0, ones).length;

// The kernel contract, without the evaluator.
const rawLess = cModules.bind("partsandpatterns:filters", "less_than");
const rawCircle = cModules.bind("partsandpatterns:filters", "within_circle");
const packed = values => ({ data: new Float32Array(values), offset: 0, stride: 1, length: values.length });
const selected = new Uint32Array([1, 3, 5, 7]);
const partialCount = rawLess(selected, 3, packed([9, 9, 9, 1, 9, 1, 9, 1]), 2);
const outOfView = new Uint32Array([0, 1, 100000]);
const contract = {
  partial: [partialCount, Array.from(selected.subarray(0, partialCount)), selected[3]],
  outOfView: [rawLess(outOfView, 3, packed([1, 1]), 2), Array.from(outOfView.subarray(0, 2))],
  countPastList: rawLess(new Uint32Array([0]), 9, packed([1]), 2),
  emptyViews: [
    rawLess(new Uint32Array(0), 0, packed([]), 2),
    rawCircle(new Uint32Array(0), 0, packed([]), packed([]), 0, 0, 1),
    rawCircle(new Uint32Array([0]), 1, packed([0]), packed([]), 0, 0, 1)
  ]
};

const errors = {
  wrongElement: errorOf(() => lessThan(q, 1)),
  wrongView: errorOf(() => run([lessThan(health, 1)], 1, new Map([[health, new Int32Array(1)]]))),
  wrongScalar: errorOf(() => run([lessThan(health, "1")], 1, new Map([[health, new Float32Array(1)]])))
};

console.log("RESULT:" + JSON.stringify({
  limits, inexact, circles, random: randomCases, all, none, empty, contract, errors
}));
`;

const VIEW_SCRIPT = `
import { Component, f32, i32, mut, optional, query, World } from "partsandpatterns/ecs";
import { defineFilter, lessThan, withinCircle } from "partsandpatterns/math";
import { within_hex_distance } from "./hex-distance.c";

const withinHexDistance = defineFilter(within_hex_distance);
const Position = Component.Struct("Position", { x: f32(0), y: f32(0) });
const Health = Component.Struct("Health", { value: f32(0) });
const Hex = Component.Struct("Hex", { q: i32(0), r: i32(0) });
const Tags = [Component.Tag("A"), Component.Tag("B"), Component.Tag("C")];

let seed = 148;
function random() {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}
// 0.7 and 0.1 are inexact in f32, one rounding below and one above.
const specials = [NaN, Infinity, -Infinity, -0, 0.7, 0.1];

const world = new World();
for(let i = 0; i < 3000; i++) {
  const health = random() < 0.1 ? specials[Math.floor(random() * specials.length)] : random() * 100;
  const components = [
    Position({ x: random() * 200 - 100, y: random() * 200 - 100 }),
    Hex({ q: Math.floor(random() * 21) - 10, r: Math.floor(random() * 21) - 10 })
  ];
  // Half of the 16 archetypes lack the optional Health.
  if(i & 8) components.push(Health({ value: health }));
  for(let bit = 0; bit < 3; bit++) {
    if(i & (1 << bit)) components.push(Tags[bit]);
  }
  world.spawn(...components);
}

const source = world.query(query({ position: Position, health: optional(Health), hex: Hex }));
const center = { x: 10, y: -5 };
const inCircle = ({ position }) => (position.x - 10) ** 2 + (position.y + 5) ** 2 <= 60 * 60;
const low = ({ health }) => health !== undefined && health.value < 40;
const inHex = ({ hex }) => (Math.abs(hex.q - 2) + Math.abs(hex.r + 1) + Math.abs(hex.q - 2 + hex.r + 1)) / 2 <= 6;
const picked = row => row.$entity % 7 === 3;

function idsOf(rows, passes) {
  const ids = [];
  for(const row of rows) {
    if(passes(row)) ids.push(row.$entity);
  }
  return ids;
}

function compare(view, passes) {
  const expected = idsOf(source, passes);
  return {
    expected,
    rows: idsOf(view, () => true),
    entities: view.entities(),
    count: view.count(),
    found: view.find(picked)?.$entity ?? null,
    expectedFound: source.find(row => passes(row) && picked(row))?.$entity ?? null,
    first: view.first()?.$entity ?? null,
    got: source.entities().filter(entity => view.get(entity) !== undefined)
  };
}

const circle = ({ position }) => withinCircle(position.x, position.y, center, 60);
const cases = {
  inexact: compare(
    source.where(({ health }) => lessThan(health.value, 0.7)),
    ({ health }) => health !== undefined && health.value < 0.7
  ),
  low: compare(source.where(({ health }) => lessThan(health.value, 40)), low),
  circle: compare(source.where(circle), inCircle),
  hex: compare(source.where(({ hex }) => withinHexDistance(hex.q, hex.r, 2, -1, 6)), inHex),
  circleAndLow: compare(
    source.where(({ position, health }) => [circle({ position }), lessThan(health.value, 40)]),
    row => inCircle(row) && low(row)
  ),
  chained: compare(
    source
      .where(({ health }) => lessThan(health.value, 40))
      .where(({ hex }) => withinHexDistance(hex.q, hex.r, 2, -1, 6))
      .where(circle),
    row => low(row) && inHex(row) && inCircle(row)
  )
};

// Writing through the view's rows, then traversing it again.
const writable = world.query(query({ health: mut(Health) }));
const weak = writable.where(({ health }) => lessThan(health.value, 40));
for(const { health } of weak) {
  if(health.value > 20) health.value += 30;
}
const rewritten = { rows: weak.entities(), expected: idsOf(writable, ({ health }) => health.value < 40) };

let archetypes = 0;
for(const _ of source.chunks()) archetypes++;

console.log("RESULT:" + JSON.stringify({ archetypes, cases, rewritten }));
`;

interface Compared {
  readonly rows: number[],
  readonly expected: number[]
}

interface ViewResult extends Compared {
  readonly entities: number[],
  readonly count: number,
  readonly found: number | null,
  readonly expectedFound: number | null,
  readonly first: number | null,
  readonly got: number[]
}

// Host validation of column arguments, called directly, and every column type through a thunk.
const COLUMNS_C = `
#include <partsandpatterns.h>

PNP_EXPORT double sum_columns(PnpFloat32Column a, PnpFloat64Column b, PnpInt32Column c, PnpUint32Column d) {
  double sum = 0;
  for (uint32_t i = 0; i < a.length; i++) sum += a.data[i * a.stride];
  for (uint32_t i = 0; i < b.length; i++) sum += b.data[i * b.stride];
  for (uint32_t i = 0; i < c.length; i++) sum += c.data[i * c.stride];
  for (uint32_t i = 0; i < d.length; i++) sum += d.data[i * d.stride];
  return sum;
}

/* More than sixteen parameters, which the host marshals on the heap. */
PNP_EXPORT double many_columns(
  PnpFloat32Column a, int32_t p1, int32_t p2, int32_t p3, int32_t p4, int32_t p5, int32_t p6, int32_t p7,
  int32_t p8, int32_t p9, int32_t p10, int32_t p11, int32_t p12, int32_t p13, int32_t p14, int32_t p15,
  PnpFloat32Column b
) {
  const int32_t scalars = p1 + p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9 + p10 + p11 + p12 + p13 + p14 + p15;
  return (double)a.data[(size_t)(a.length - 1) * a.stride] + b.data[(size_t)(b.length - 1) * b.stride] + scalars;
}
`;

const COLUMN_SCRIPT = `
import { many_columns, sum_columns } from "./columns.c";

const cModules = globalThis.__partsAndPatternsHost.cModules;
const less = cModules.bind("partsandpatterns:filters", "less_than");

function errorOf(fn) {
  try {
    fn();
    return "no error";
  } catch(err) {
    return err.name + ": " + err.message;
  }
}

const column = (data, offset = 0, stride = 1, length = data.length) => ({ data, offset, stride, length });
const f32 = new Float32Array([10, 1, 20, 2, 30, 3]);
const rows = () => new Uint32Array([0, 1, 2]);
const call = value => errorOf(() => less(rows(), 3, value, 100));
const passing = (value, limit) => {
  const selected = rows();
  return Array.from(selected.subarray(0, less(selected, 3, value, limit)));
};

const sums = {
  every: sum_columns(
    column(f32, 1, 2, 3),
    column(new Float64Array([0, 0, 100, 0, 0, 200]), 2, 3, 2),
    column(new Int32Array([-1000, 0, 0, 0, -2000]), 0, 4, 2),
    column(new Uint32Array([0, 4000000000]), 1, 1, 1)
  ),
  // A subarray's own byte offset is added to the column's offset.
  subarray: sum_columns(
    column(f32.subarray(2), 1, 2, 2), column(new Float64Array(0)), column(new Int32Array(0)), column(new Uint32Array(0))
  ),
  many: many_columns(column(f32, 0, 2, 3), 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, column(f32, 1, 2, 2))
};

const accepted = {
  offset: passing(column(f32, 1, 2, 3), 2.5),
  stride: passing(column(f32, 0, 2, 3), 25),
  lastElement: call(column(f32, 5, 1, 1)),
  hugeStrideOneRow: call(column(f32, 0, 4294967295, 1)),
  emptyData: call(column(new Float32Array(0))),
  noRows: call(column(f32, 100, 3, 0))
};

const bad = {
  notObject: call(12),
  view: call(f32),
  missingData: call({ offset: 0, stride: 1, length: 1 }),
  wrongArray: call(column(new Int32Array(3))),
  missingStride: call({ data: f32, offset: 0, length: 1 }),
  zeroStride: call(column(f32, 0, 0, 1)),
  negativeStride: call(column(f32, 0, -1, 1)),
  fractionalStride: call(column(f32, 0, 1.5, 1)),
  hugeStride: call(column(f32, 0, 4294967296, 1)),
  stringOffset: call({ data: f32, offset: "0", stride: 1, length: 1 }),
  negativeOffset: call(column(f32, -1, 1, 1)),
  nanLength: call(column(f32, 0, 1, NaN)),
  offsetPastEnd: call(column(f32, 6, 1, 1)),
  lastRowPastEnd: call(column(f32, 1, 2, 4)),
  rowsPastEnd: call(column(f32, 0, 1, 7)),
  emptyWithRows: call(column(new Float32Array(0), 0, 1, 1)),
  // These overflow 32-bit arithmetic back into range.
  overflow: call(column(f32, 0, 65536, 65537)),
  maximal: call(column(f32, 4294967295, 4294967295, 4294967295))
};

// A getter cannot pull the buffer out from under a column already checked.
const first = new Float32Array([1, 2, 3]);
const detaching = {
  get data() {
    first.buffer.transfer();
    return new Float32Array(3);
  },
  offset: 0, stride: 1, length: 3
};
const circle = cModules.bind("partsandpatterns:filters", "within_circle");
const detached = errorOf(() => circle(rows(), 3, column(first), detaching, 0, 0, 10));
const throwing = errorOf(() => circle(rows(), 3, column(f32), { get data() { throw new Error("getter"); }, offset: 0, stride: 1, length: 1 }, 0, 0, 1));

console.log("RESULT:" + JSON.stringify({ sums, accepted, bad, detached, throwing }));
`;

// Composite columns of real components against the same conditions on rows.
const TRANSFORM_SCRIPT = `
import { createGame } from "partsandpatterns/app";
import { Component, f32, query } from "partsandpatterns/ecs";
import { lessThan, withinCircle } from "partsandpatterns/math";
import { ChildOf, GlobalTransform, Transform, TransformFeature } from "partsandpatterns/transform";

const Health = Component.Struct("Health", { value: f32(0) });
const Point = Component.Struct("Point", { x: f32(0), y: f32(0) });
const Tags = [Component.Tag("A"), Component.Tag("B"), Component.Tag("C")];

let seed = 148;
function random() {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}
const spread = () => random() * 120 - 60;

const game = createGame({ mode: "test" }).use(TransformFeature).start();
const world = game.world;
const entities = [];
for(let i = 0; i < 2000; i++) {
  const components = [
    Transform({ position: [spread(), spread(), spread()] }),
    Health({ value: random() * 100 }),
    Point({ x: spread(), y: spread() })
  ];
  for(let bit = 0; bit < 3; bit++) {
    if(i & (1 << bit)) components.push(Tags[bit]);
  }
  // Every third entity hangs from an earlier one, so world and local positions differ.
  if(i % 3 === 2) components.push(ChildOf(entities[Math.floor(random() * entities.length)]));
  entities.push(world.spawn(...components));
}
game.frame(0.016);

const source = world.query(query({ transform: Transform, global: GlobalTransform, health: Health, point: Point }));
const center = { x: 10, y: -5 };
const inside = (x, y) => (x - 10) ** 2 + (y + 5) ** 2 <= 40 * 40;
const localXY = ({ transform }) => inside(transform.position.x, transform.position.y);
const localXZ = ({ transform }) => inside(transform.position.x, transform.position.z);
const worldXZ = ({ global }) => inside(global.matrix.at(12), global.matrix.at(14));
const scalar = ({ point }) => inside(point.x, point.y);
const low = ({ health }) => health.value < 40;

function compare(view, passes) {
  const expected = [];
  for(const row of source) {
    if(passes(row)) expected.push(row.$entity);
  }
  const rows = [];
  for(const row of view) rows.push(row.$entity);
  return { expected, rows, count: view.count(), entities: view.entities() };
}

const cases = {
  localXY: compare(
    source.where(({ transform }) => withinCircle(transform.position.x, transform.position.y, center, 40)),
    localXY
  ),
  localXZ: compare(
    source.where(({ transform }) => withinCircle(transform.position.x, transform.position.z, center, 40)),
    localXZ
  ),
  worldXZ: compare(
    source.where(({ global }) =>
      withinCircle(global.matrix.translation.x, global.matrix.translation.z, center, 40)),
    worldXZ
  ),
  // x from an interleaved column and y from a tightly packed one
  mixedStrides: compare(
    source.where(({ transform, point }) => withinCircle(transform.position.x, point.y, center, 40)),
    ({ transform, point }) => inside(transform.position.x, point.y)
  ),
  worldY: compare(
    source.where(({ global }) => lessThan(global.matrix.translation.y, 0)),
    ({ global }) => global.matrix.at(13) < 0
  ),
  scalar: compare(source.where(({ point }) => withinCircle(point.x, point.y, center, 40)), scalar),
  low: compare(source.where(({ health }) => lessThan(health.value, 40)), low),
  vectorAndScalar: compare(
    source.where(({ transform, health }) => [
      withinCircle(transform.position.x, transform.position.z, center, 40),
      lessThan(health.value, 40)
    ]),
    row => localXZ(row) && low(row)
  ),
  chained: compare(
    source
      .where(({ health }) => lessThan(health.value, 40))
      .where(({ global }) => withinCircle(global.matrix.translation.x, global.matrix.translation.z, center, 40)),
    row => low(row) && worldXZ(row)
  )
};

let moved = 0;
for(const row of source) {
  if(row.global.matrix.at(12) !== row.transform.position.x) moved++;
}
let archetypes = 0;
for(const _ of source.chunks()) archetypes++;

console.log("RESULT:" + JSON.stringify({ archetypes, moved, cases }));
`;

/** Bundle `script` beside the hex filter and `files`, run it in the host and parse its RESULT line. */
async function runInHost(script: string, files: Record<string, string> = {}): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), "pnp-filters-native-"));
  try {
    const entry = join(dir, "main.ts");
    const bundle = join(dir, "bundle.js");
    const library = join(dir, `filters${nativeSharedLibExtension()}`);
    copyFileSync(HEX_SOURCE, join(dir, "hex-distance.c"));
    writeFileSync(entry, script, "utf8");
    for(const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source, "utf8");

    const modules: CompiledCModule[] = [];
    await esbuild({
      entryPoints: [entry],
      bundle: true,
      platform: "browser",
      format: "iife",
      target: "es2022",
      outfile: bundle,
      absWorkingDir: dir,
      alias: {
        "partsandpatterns/ecs": join(CORE_SRC, "ecs", "index.ts"),
        "partsandpatterns/math": join(CORE_SRC, "math", "index.ts"),
        "partsandpatterns/platform": join(CORE_SRC, "platform", "index.ts"),
        "partsandpatterns/app": join(CORE_SRC, "app", "index.ts"),
        "partsandpatterns/transform": join(CORE_SRC, "transform", "index.ts")
      },
      plugins: [createCModulesPlugin({ rootDir: dir, onModule: mod => { modules.push(mod); } })]
    });
    compileCModulesShared(modules, library);

    const run = spawnSync(assertNativeHostBuilt(), ["--c-module", library, "--run", bundle], {
      encoding: "utf8",
      timeout: 20000
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const line = run.stdout.split("\n").find(l => l.startsWith("RESULT:"))!;
    return JSON.parse(line.slice("RESULT:".length));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("filter kernels in the embedded host", () => {
  test("match the same conditions written in TypeScript", async () => {
    const data = await runInHost(SCRIPT) as {
      limits: Compared[],
      inexact: Compared[],
      circles: Compared[],
      random: Compared[],
      all: number,
      none: number,
      empty: number,
      contract: Record<string, unknown>,
      errors: Record<string, string>
    };

    for(const { rows, expected } of [...data.limits, ...data.inexact, ...data.circles, ...data.random]) {
      expect(rows).toEqual(expected);
    }
    expect(data.limits.map(c => c.rows)).toEqual([[0, 3, 6, 7], [3], [], [0, 1, 2, 3, 6, 7], []]);
    expect(data.inexact.map(c => c.rows)).toEqual([[0], []]);
    expect(data.circles.map(c => c.rows)).toEqual([[0, 1, 3, 8], [3], [], [], [0, 1, 2, 3, 6, 7, 8], []]);
    for(const { rows } of data.random) {
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThan(4001);
    }
    expect([data.all, data.none, data.empty]).toEqual([100, 0, 0]);
    expect(data.contract).toEqual({
      partial: [2, [3, 5], 7],
      outOfView: [2, [0, 1]],
      countPastList: 1,
      emptyViews: [0, 0, 0]
    });
    expect(data.errors.wrongElement).toBe("TypeError: lessThan() only supports f32 columns, and \"hex.q\" is i32.");
    expect(data.errors.wrongView).toContain("Expected Float32Array");
    expect(data.errors.wrongScalar).toContain("argument 2 must be a column reference, number, boolean or bigint");
  }, 30000);

  test("filter query where() views like a condition on each row", async () => {
    const data = await runInHost(VIEW_SCRIPT) as {
      archetypes: number,
      cases: Record<string, ViewResult>,
      rewritten: Compared
    };

    expect(data.archetypes).toBe(16);
    expect(Object.keys(data.cases)).toEqual(["inexact", "low", "circle", "hex", "circleAndLow", "chained"]);
    for(const [name, result] of Object.entries(data.cases)) {
      expect(result.expected.length, name).toBeGreaterThan(0);
      expect(result.rows, name).toEqual(result.expected);
      expect(result.entities, name).toEqual(result.expected);
      expect(result.count, name).toBe(result.expected.length);
      expect(result.found, name).toEqual(result.expectedFound);
      expect(result.first, name).toBe(result.expected[0]!);
      expect(result.got, name).toEqual(result.expected);
    }
    expect(data.rewritten.rows.length).toBeGreaterThan(0);
    expect(data.rewritten.rows).toEqual(data.rewritten.expected);
  }, 30000);

  test("filter interleaved Transform and GlobalTransform columns like conditions on rows", async () => {
    const data = await runInHost(TRANSFORM_SCRIPT) as {
      archetypes: number,
      moved: number,
      cases: Record<string, Compared & { count: number, entities: number[] }>
    };

    expect(data.archetypes).toBeGreaterThanOrEqual(8);
    expect(data.moved).toBeGreaterThan(500);
    expect(Object.keys(data.cases).length).toBe(9);
    for(const [name, result] of Object.entries(data.cases)) {
      expect(result.expected.length, name).toBeGreaterThan(0);
      expect(result.expected.length, name).toBeLessThan(2000);
      expect(result.rows, name).toEqual(result.expected);
      expect(result.entities, name).toEqual(result.expected);
      expect(result.count, name).toBe(result.expected.length);
    }
    expect(data.cases["localXZ"]!.expected).not.toEqual(data.cases["worldXZ"]!.expected);
  }, 30000);

  test("validate every column argument before a kernel reads it", async () => {
    const data = await runInHost(COLUMN_SCRIPT, { "columns.c": COLUMNS_C }) as {
      sums: Record<string, number>,
      accepted: Record<string, unknown>,
      bad: Record<string, string>,
      detached: string,
      throwing: string
    };

    expect(data.sums).toEqual({ every: 6 + 300 - 3000 + 4000000000, subarray: 2 + 3, many: 30 + 2 + 120 });
    expect(data.accepted).toEqual({
      offset: [0, 1],
      stride: [0, 1],
      lastElement: "no error",
      hugeStrideOneRow: "no error",
      emptyData: "no error",
      noRows: "no error"
    });
    const names: Record<string, string> = {
      notObject: "TypeError",
      view: "TypeError",
      missingData: "TypeError",
      wrongArray: "TypeError",
      missingStride: "TypeError",
      zeroStride: "RangeError",
      negativeStride: "RangeError",
      fractionalStride: "RangeError",
      hugeStride: "RangeError",
      stringOffset: "TypeError",
      negativeOffset: "RangeError",
      nanLength: "RangeError",
      offsetPastEnd: "RangeError",
      lastRowPastEnd: "RangeError",
      rowsPastEnd: "RangeError",
      emptyWithRows: "RangeError",
      overflow: "RangeError",
      maximal: "RangeError"
    };
    expect(Object.fromEntries(Object.entries(data.bad).map(([name, message]) => [name, message.split(":")[0]!])))
      .toEqual(names);
    expect(data.bad["offsetPastEnd"]).toContain("Column out of bounds");
    expect(data.detached).toBe("TypeError: ArrayBuffer is detached or resized");
    expect(data.throwing).toBe("Error: getter");
  }, 30000);
});
