// Benchmark for every built-in column filter in embedded QuickJS (issue #148), against a row loop
// with `if` and a chunks() loop.
// Usage: bun scripts/bench-builtin-filters.ts [--json <path>]
// Filters are looked up by name, so it also runs against a checkout that lacks some of them.
// Build the host with BUILD_TYPE=Release first: a debug host leaves QuickJS unoptimised.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assertNativeHostBuilt, getNativeArtifactManifest } from "../packages/core/src/native/index.ts";
import { ALLOCATION_HEADER, ALLOCATION_PROBE_SOURCE, allocationNote, collectAllocations, formatAllocations, type Allocations } from "./bench-allocations.ts";

interface EsbuildLike {
  build(options: {
    entryPoints: string[],
    bundle: boolean,
    format: "iife",
    platform: "browser",
    target: string,
    outfile: string,
    absWorkingDir: string,
    alias: Record<string, string>
  }): Promise<unknown>
}

interface VariantResult {
  readonly name: string,
  readonly minMs: number,
  readonly medianMs: number,
  readonly samplesMs: readonly number[],
  readonly allocation?: Allocations | null
}

interface ScenarioResult {
  readonly filter: string,
  readonly archetypes: number,
  readonly matches: number,
  readonly variants: readonly VariantResult[]
}

interface BenchOutput {
  readonly entities: number,
  readonly warmup: number,
  readonly unsupported: readonly string[],
  readonly scenarios: readonly ScenarioResult[],
  readonly mismatches: readonly string[]
}

interface Case {
  readonly name: string,
  /** The column of `stats` the condition reads, or "position" for the lanes of `body.position`. */
  readonly field: "value" | "score" | "team" | "owner" | "position",
  /** How many values the condition reads: `a`, then `b` and `c` for further lanes. */
  readonly lanes: 1 | 2 | 3,
  readonly condition: string,
  /** The same condition as a filter. */
  readonly filter: string,
  /** The field of a passing row and of a failing one, as a list of lane values. */
  readonly pass: string,
  readonly fail: string
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const CORE_SRC = resolve(REPO_ROOT, "packages/core/src");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

function scalarCase(
  name: string,
  field: Case["field"],
  condition: string,
  filter: string,
  pass: string,
  fail: string
): Case {
  return { name, field, lanes: 1, condition, filter, pass: `[${pass}]`, fail: `[${fail}]` };
}

function positionCase(
  name: string,
  lanes: Case["lanes"],
  condition: string,
  filter: string,
  pass: string,
  fail: string
): Case {
  return { name, field: "position", lanes, condition, filter, pass, fail };
}

// Passing and failing values stay clear of each edge. `u` and `v` are uniform in [0, 1).
const CASES: readonly Case[] = [
  scalarCase("lessThan", "value", "a < 5", "lessThan(stats.value, 5)", "u * 4.9", "5.1 + u * 94"),
  scalarCase("atMost", "value", "a <= 5", "atMost(stats.value, 5)", "u * 4.9", "5.1 + u * 94"),
  scalarCase("greaterThan", "value", "a > 95", "greaterThan(stats.value, 95)", "95.1 + u * 4.9", "u * 94.9"),
  scalarCase("atLeast", "value", "a >= 95", "atLeast(stats.value, 95)", "95.1 + u * 4.9", "u * 94.9"),
  scalarCase("equalTo", "value", "a === 7", "equalTo(stats.value, 7)", "7", "8 + u * 90"),
  scalarCase("between", "value", "a >= 40 && a <= 45", "between(stats.value, 40, 45)", "40.1 + u * 4.8", "45.1 + u * 50"),
  scalarCase("lessThan/i32", "score", "a < 0", "lessThan(stats.score, 0)", "-1 - u * 1000", "u * 1000"),
  scalarCase("between/u32", "team", "a >= 10 && a <= 19", "between(stats.team, 10, 19)", "10 + u * 10", "20 + u * 1000"),
  scalarCase("equalTo/f64", "owner", "a === 4294967297", "equalTo(stats.owner, 4294967297)",
    "4294967297", "4294967298 + Math.floor(u * 1000)"),
  positionCase("withinRect", 2, "a >= -10 && a <= 10 && b >= -10 && b <= 10",
    "withinRect(body.position.x, body.position.y, AREA)",
    "[u * 19.8 - 9.9, v * 19.8 - 9.9, 0]", "[10.1 + u * 40, v * 100 - 50, 0]"),
  positionCase("withinCircle", 2, "a * a + b * b <= 100",
    "withinCircle(body.position.x, body.position.y, CENTER, 10)",
    "[u * 14 - 7, v * 14 - 7, 0]", "[10.1 + u * 40, v * 100 - 50, 0]"),
  positionCase("withinSphere", 3, "a * a + b * b + c * c <= 100",
    "withinSphere(body.position.x, body.position.y, body.position.z, CENTER, 10)",
    "[u * 11 - 5.5, v * 11 - 5.5, u * 11 - 5.5]", "[10.1 + u * 40, v * 100 - 50, u * 100 - 50]")
];

// The loops are written out for each case, so that no variant pays for calling a condition.
function caseSource(c: Case): string {
  const spatial = c.field === "position";
  const component = spatial ? "body" : "stats";
  const lanes = ["a", "b", "c"].slice(0, c.lanes);
  const rowReads = lanes
    .map((name, i) => `const ${name} = row.${component}.${c.field}${spatial ? `.${"xyz"[i]}` : ""};`)
    .join(" ");
  const chunkReads = lanes.map((name, i) => `const ${name} = column[${spatial ? `i * 3 + ${i}` : "i"}];`).join(" ");
  return `{
    name: ${JSON.stringify(c.name)},
    shape: ${spatial ? "{ body: Body }" : "{ stats: Stats }"},
    component: ${JSON.stringify(component)},
    field: ${JSON.stringify(c.field)},
    width: ${spatial ? 3 : 1},
    build: ({ ${component} }) => math.${c.filter},
    pass: (u, v) => ${c.pass},
    fail: (u, v) => ${c.fail},
    row_loop(enemies) {
      let count = 0;
      let sum = 0;
      for(const row of enemies) {
        ${rowReads}
        if(${c.condition}) {
          count++;
          sum += row.$entity;
        }
      }
      matches = count;
      checksum = sum;
    },
    chunks_js(enemies) {
      let count = 0;
      let sum = 0;
      for(const chunk of enemies.chunks()) {
        const column = chunk.columns.${component}.${c.field};
        const entities = chunk.entities;
        for(let i = 0; i < chunk.count; i++) {
          ${chunkReads}
          if(${c.condition}) {
            count++;
            sum += entities[i];
          }
        }
      }
      matches = count;
      checksum = sum;
    }
  }`;
}

const ENTRY_SOURCE = `
import { Component, entityRef, f32, i32, mut, query, u32, vec3, World } from "partsandpatterns/ecs";
import * as mathModule from "partsandpatterns/math";
import { getNativeHostGlobal } from "partsandpatterns/platform";

${ALLOCATION_PROBE_SOURCE}
const ENTITY_COUNT = 25000;
const PASS_RATE = 0.05;
const WARMUP = 2;
const MIN_ROUNDS = 7;
const MAX_ROUNDS = 101;
const SCENARIO_MS = 1100;
const ARCHETYPE_COUNTS = [1, 256];
const CENTER = [0, 0, 0];
const AREA = new mathModule.Rect(-10, -10, 20, 20);

// Read by name, so that a missing filter is reported instead of failing the bundle.
const math = { ...mathModule };

const Stats = Component.Struct("BuiltinFilterBenchStats", {
  value: f32(0), score: i32(0), team: u32(0), owner: entityRef()
});
const Body = Component.Struct("BuiltinFilterBenchBody", { position: vec3(0, 0, 0) });
const Tags = [];
for(let i = 0; i < 8; i++) Tags.push(Component.Tag("BuiltinFilterBenchTag" + i));

const nativeNow = getNativeHostGlobal()?.nowMs;
function nowMs() {
  return nativeNow ? nativeNow() : performance.now();
}

let matches = 0;
let checksum = 0;

const CASES = [${CASES.map(caseSource).join(", ")}];

function whereVariants(build) {
  return {
    where(enemies) {
      let count = 0;
      let sum = 0;
      for(const row of enemies.where(build)) {
        count++;
        sum += row.$entity;
      }
      matches = count;
      checksum = sum;
    },
    // Mostly the kernel, since no row is visited. It leaves the checksum alone.
    where_count(enemies) {
      matches = enemies.where(build).count();
    }
  };
}

// Seeded mulberry32, so every run sees identical data.
function createRandom(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createWorld(archetypes) {
  const world = new World();
  const tagBits = Math.round(Math.log2(archetypes));
  for(let i = 0; i < ENTITY_COUNT; i++) {
    const components = [Stats(), Body()];
    const combination = i % archetypes;
    for(let bit = 0; bit < tagBits; bit++) {
      if(combination & (1 << bit)) components.push(Tags[bit]);
    }
    world.spawn(...components);
  }
  return world;
}

function fill(world, condition) {
  const random = createRandom(148);
  const shape = condition.component === "stats" ? { stats: mut(Stats) } : { body: mut(Body) };
  for(const chunk of world.query(query(shape)).chunks()) {
    const column = chunk.columns[condition.component][condition.field];
    for(let i = 0; i < chunk.count; i++) {
      const values = random() < PASS_RATE
        ? condition.pass(random(), random())
        : condition.fail(random(), random());
      for(let lane = 0; lane < condition.width; lane++) column[i * condition.width + lane] = values[lane];
    }
  }
}

// Why where() cannot run a case here, or null if it can.
function unsupportedReason(enemies, build) {
  try {
    enemies.where(build).count();
    return null;
  } catch(err) {
    return String(err.message);
  }
}

const mismatches = [];
const unsupported = new Map();

function runScenario(enemies, variants, filter, archetypes) {
  const names = Object.keys(variants);
  const label = filter + "/" + archetypes;

  variants.row_loop(enemies);
  const expected = { matches, checksum };

  if(countingAllocations) {
    for(const name of names) {
      const run = variants[name];
      measureAllocations(label + " " + name, () => countAllocations(run, enemies));
    }
    return null;
  }

  const samples = {};
  for(const name of names) samples[name] = [];
  let started = 0;
  for(let round = -WARMUP; round < MAX_ROUNDS; round++) {
    if(round === 0) started = nowMs();
    if(round >= MIN_ROUNDS && nowMs() - started > SCENARIO_MS) break;
    for(let i = 0; i < names.length; i++) {
      // Rotate the order so no variant always follows the same one.
      const name = names[(i + round + WARMUP) % names.length];
      matches = -1;
      checksum = -1;
      const t0 = nowMs();
      variants[name](enemies);
      const elapsed = nowMs() - t0;
      const wrongSum = name !== "where_count" && checksum !== expected.checksum;
      if(matches !== expected.matches || wrongSum) {
        mismatches.push(label + " " + name + ": " + matches + " matches (" + checksum + "), row_loop found " +
          expected.matches + " (" + expected.checksum + ")");
      }
      if(round >= 0) samples[name].push(elapsed);
    }
  }

  return {
    filter,
    archetypes,
    matches: expected.matches,
    variants: names.map(name => {
      const sorted = [...samples[name]].sort((a, b) => a - b);
      return { name, minMs: sorted[0], medianMs: sorted[Math.floor(sorted.length / 2)], samplesMs: samples[name] };
    })
  };
}

const scenarios = [];
for(const archetypes of ARCHETYPE_COUNTS) {
  const world = createWorld(archetypes);
  for(const condition of CASES) {
    const enemies = world.query(query(condition.shape));
    fill(world, condition);
    const reason = unsupportedReason(enemies, condition.build);
    if(reason !== null) unsupported.set(condition.name, reason);
    const loops = { row_loop: condition.row_loop, chunks_js: condition.chunks_js };
    const variants = reason === null ? { ...loops, ...whereVariants(condition.build) } : loops;
    scenarios.push(runScenario(enemies, variants, condition.name, archetypes));
  }
}

console.log(JSON.stringify(countingAllocations ? allocationResults : {
  entities: ENTITY_COUNT,
  warmup: WARMUP,
  unsupported: [...unsupported].map(([name, reason]) => name + ": " + reason),
  scenarios,
  mismatches: mismatches.slice(0, 20)
}));
`;

const jsonFlag = process.argv.indexOf("--json");
const jsonPath = jsonFlag === -1 ? undefined : process.argv[jsonFlag + 1];
if(jsonFlag !== -1 && !jsonPath) throw new Error("--json requires a path");

async function main(): Promise<void> {
  const startedAt = performance.now();
  const hostBin = assertNativeHostBuilt();
  const buildType = getNativeArtifactManifest()?.buildType ?? "unknown";
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-builtin-filters-"));

  try {
    const entryPath = join(workDir, "entry.ts");
    const bundlePath = join(workDir, "bundle.js");
    writeFileSync(entryPath, ENTRY_SOURCE, "utf8");

    await esbuild({
      entryPoints: [entryPath],
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2022",
      outfile: bundlePath,
      absWorkingDir: workDir,
      alias: {
        "partsandpatterns/ecs": join(CORE_SRC, "ecs/index.ts"),
        "partsandpatterns/math": join(CORE_SRC, "math/index.ts"),
        "partsandpatterns/platform": join(CORE_SRC, "platform/index.ts")
      }
    });

    const run = spawnSync(hostBin, ["--run", bundlePath], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if(run.status !== 0) {
      throw new Error(`Native host failed (exit ${run.status ?? "unknown"}):\n${run.stderr}\n${run.stdout}`);
    }
    const output = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as BenchOutput;
    const allocations = collectAllocations(hostBin, bundlePath);
    const scenarios = output.scenarios.map(scenario => ({
      ...scenario,
      variants: scenario.variants.map(v => ({
        ...v,
        allocation: allocations?.[`${scenario.filter}/${scenario.archetypes} ${v.name}`] ?? null
      }))
    }));

    console.log("\nBuilt-in Filter Benchmark (Embedded QuickJS):");
    console.log(`${output.entities} entities, ${buildType} host, median of interleaved rounds after ${output.warmup} warmup`);
    console.log("where_count visits no rows, so it has no comparison with the loops.");
    if(buildType !== "Release") console.log("Not a release host: do not compare these timings.");
    for(const reason of output.unsupported) console.log(`not supported, loops only. ${reason}`);
    console.log(allocationNote(allocations));
    const rule = "─".repeat(120);
    console.log(rule);
    console.log(
      "Scenario".padEnd(26) +
      "Variant".padEnd(16) +
      "Matches".padStart(9) +
      "Rounds".padStart(8) +
      "Min ms".padStart(10) +
      "Med ms".padStart(10) +
      "vs loop".padStart(9) +
      "vs chunks".padStart(11) +
      ALLOCATION_HEADER
    );
    console.log(rule);
    for(const scenario of scenarios) {
      const rowLoop = scenario.variants.find(v => v.name === "row_loop")!;
      const chunks = scenario.variants.find(v => v.name === "chunks_js")!;
      for(const v of scenario.variants) {
        const counts = v.name === "where_count";
        console.log(
          `${scenario.filter}/${scenario.archetypes}`.padEnd(26) +
          v.name.padEnd(16) +
          String(scenario.matches).padStart(9) +
          String(v.samplesMs.length).padStart(8) +
          v.minMs.toFixed(3).padStart(10) +
          v.medianMs.toFixed(3).padStart(10) +
          (counts ? "-" : `${(v.medianMs / rowLoop.medianMs).toFixed(2)}x`).padStart(9) +
          (counts ? "-" : `${(v.medianMs / chunks.medianMs).toFixed(2)}x`).padStart(11) +
          formatAllocations(v.allocation)
        );
      }
      console.log(rule);
    }

    if(jsonPath) {
      writeFileSync(resolve(jsonPath), `${JSON.stringify({ buildType, ...output, scenarios }, null, 2)}\n`, "utf8");
      console.log(`Raw results written to ${resolve(jsonPath)}`);
    }
    console.log(`Total time: ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);

    if(output.mismatches.length > 0) {
      console.error(`Variants disagree:\n${output.mismatches.join("\n")}`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
