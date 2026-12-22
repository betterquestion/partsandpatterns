// Benchmark for Query.chunks() in embedded QuickJS, at several archetype counts, against a row loop.
// Usage: bun scripts/bench-chunks.ts [--json <path>]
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
  readonly entities: number,
  readonly archetypes: number,
  readonly variants: readonly VariantResult[]
}

interface BenchOutput {
  readonly warmup: number,
  readonly scenarios: readonly ScenarioResult[],
  readonly mismatches: readonly string[]
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const CORE_SRC = resolve(REPO_ROOT, "packages/core/src");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const ENTRY_SOURCE = `
import { Component, f32, mut, query, World } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";

${ALLOCATION_PROBE_SOURCE}
const WARMUP = 2;
const MIN_ROUNDS = 7;
const MAX_ROUNDS = 101;
const SCENARIO_MS = 2000;
const SCENARIOS = [
  { entities: 25000, archetypes: 1 },
  { entities: 25000, archetypes: 32 },
  { entities: 25000, archetypes: 256 },
  { entities: 1024, archetypes: 256 }
];

const Stats = Component.Struct("ChunkBenchStats", { a: f32(0), b: f32(0), c: f32(0), d: f32(0), e: f32(0) });
const Tags = [];
for(let i = 0; i < 8; i++) Tags.push(Component.Tag("ChunkBenchTag" + i));

const nativeNow = getNativeHostGlobal()?.nowMs;
function nowMs() {
  return nativeNow ? nativeNow() : performance.now();
}

let matches = 0;
let checksum = 0;

function componentsOf(index, archetypes) {
  const combination = index % archetypes;
  const components = [Stats()];
  for(let bit = 0; bit < 8; bit++) {
    if(combination & (1 << bit)) components.push(Tags[bit]);
  }
  return components;
}

function createWorld({ entities, archetypes }) {
  const world = new World();
  for(let i = 0; i < entities; i++) world.spawn(...componentsOf(i, archetypes));
  let n = 0;
  for(const { columns, count } of world.query(query({ stats: mut(Stats) })).chunks()) {
    const { a, b, c } = columns.stats;
    for(let i = 0; i < count; i++, n++) {
      a[i] = n % 100;
      b[i] = n % 7;
      c[i] = n % 13;
    }
  }
  return world;
}

// Each variant scans a query of its own, so each sees the cache state its own last scan left.
function createVariants(scenario) {
  const world = createWorld(scenario);
  const read = () => world.query(query({ stats: Stats }));
  const rows = read();
  const sum = read();
  const three = read();
  const write = world.query(query({ stats: mut(Stats) }));
  const empty = read();

  let sumA = 0;
  let sumAll = 0;
  for(const { stats } of rows) {
    sumA += stats.a;
    sumAll += stats.a + stats.b + stats.c;
  }

  // Before every scan, one entity joins or leaves every archetype.
  const churnWorld = createWorld(scenario);
  const churn = churnWorld.query(query({ stats: Stats }));
  const extras = [];
  function toggle() {
    if(extras.length === 0) {
      for(let i = 0; i < scenario.archetypes; i++) extras.push(churnWorld.spawn(...componentsOf(i, scenario.archetypes)));
    } else {
      for(let i = 0; i < extras.length; i++) churnWorld.despawn(extras[i]);
      extras.length = 0;
    }
  }
  // Grow any archetype that needs it now, not during a sample.
  toggle();
  toggle();

  // Short scans are repeated so that the clock can resolve them.
  const repeats = scenario.archetypes === 1 ? 500 : scenario.archetypes === 32 ? 100 : 20;

  return {
    row_loop: {
      repeats: 1,
      expected: () => [scenario.entities, sumA],
      run() {
        let count = 0;
        let total = 0;
        for(const { stats } of rows) {
          count++;
          total += stats.a;
        }
        matches = count;
        checksum = total;
      }
    },
    sum: {
      repeats: 1,
      expected: () => [scenario.entities, sumA],
      run() {
        let visited = 0;
        let total = 0;
        for(const chunk of sum.chunks()) {
          const a = chunk.columns.stats.a;
          const count = chunk.count;
          for(let i = 0; i < count; i++) total += a[i];
          visited += count;
        }
        matches = visited;
        checksum = total;
      }
    },
    read_three: {
      repeats: 1,
      expected: () => [scenario.entities, sumAll],
      run() {
        let visited = 0;
        let total = 0;
        for(const chunk of three.chunks()) {
          const { a, b, c } = chunk.columns.stats;
          const count = chunk.count;
          for(let i = 0; i < count; i++) total += a[i] + b[i] + c[i];
          visited += count;
        }
        matches = visited;
        checksum = total;
      }
    },
    write: {
      repeats: 1,
      expected: () => [scenario.entities, sumA + scenario.entities],
      run() {
        let visited = 0;
        let total = 0;
        for(const chunk of write.chunks()) {
          const { a, d } = chunk.columns.stats;
          const count = chunk.count;
          for(let i = 0; i < count; i++) total += d[i] = a[i] + 1;
          visited += count;
        }
        matches = visited;
        checksum = total;
      }
    },
    empty: {
      repeats,
      expected: () => [scenario.archetypes, 0],
      run() {
        let chunks = 0;
        for(const chunk of empty.chunks()) chunks++;
        matches = chunks;
        checksum = 0;
      }
    },
    churn: {
      repeats,
      prepare: toggle,
      expected: () => [scenario.entities + extras.length, 0],
      run() {
        let visited = 0;
        for(const chunk of churn.chunks()) visited += chunk.count;
        matches = visited;
        checksum = 0;
      }
    }
  };
}

const mismatches = [];

function check(label, variant) {
  const [expectedMatches, expectedChecksum] = variant.expected();
  if(matches !== expectedMatches || checksum !== expectedChecksum) {
    mismatches.push(label + ": " + matches + " (" + checksum + "), expected " +
      expectedMatches + " (" + expectedChecksum + ")");
  }
}

// Milliseconds per scan. Preparation is not timed.
function sample(label, variant) {
  const { repeats, prepare, run } = variant;
  let elapsed = 0;
  if(prepare) {
    for(let i = 0; i < repeats; i++) {
      prepare();
      const t0 = nowMs();
      run();
      elapsed += nowMs() - t0;
      check(label, variant);
    }
  } else {
    const t0 = nowMs();
    for(let i = 0; i < repeats; i++) run();
    elapsed = nowMs() - t0;
    check(label, variant);
  }
  return elapsed / repeats;
}

function runScenario(scenario) {
  const variants = createVariants(scenario);
  const names = Object.keys(variants);
  const prefix = scenario.entities + "/" + scenario.archetypes + " ";

  if(countingAllocations) {
    for(const name of names) {
      const variant = variants[name];
      measureAllocations(prefix + name, () => {
        if(variant.prepare) variant.prepare();
        const counted = countAllocations(variant.run);
        check(prefix + name, variant);
        return counted;
      });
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
      const elapsed = sample(prefix + name, variants[name]);
      if(round >= 0) samples[name].push(elapsed);
    }
  }

  return {
    entities: scenario.entities,
    archetypes: scenario.archetypes,
    variants: names.map(name => {
      const sorted = [...samples[name]].sort((a, b) => a - b);
      return { name, minMs: sorted[0], medianMs: sorted[Math.floor(sorted.length / 2)], samplesMs: samples[name] };
    })
  };
}

const scenarios = SCENARIOS.map(runScenario);
if(countingAllocations && mismatches.length > 0) throw new Error(mismatches.slice(0, 20).join("\\n"));

console.log(JSON.stringify(countingAllocations ? allocationResults : {
  warmup: WARMUP,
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
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-chunks-"));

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
        allocation: allocations?.[`${scenario.entities}/${scenario.archetypes} ${v.name}`] ?? null
      }))
    }));

    console.log("\nQuery.chunks() Benchmark (Embedded QuickJS):");
    console.log(`${buildType} host, median of interleaved rounds after ${output.warmup} warmup. An op is one scan.`);
    console.log("empty has no loop body. churn changes every archetype's count before each scan.");
    if(buildType !== "Release") console.log("Not a release host: do not compare these timings.");
    console.log(allocationNote(allocations));
    const rule = "─".repeat(104);
    console.log(rule);
    console.log(
      "Entities/Arch".padEnd(18) +
      "Variant".padEnd(14) +
      "Rounds".padStart(8) +
      "Min ms".padStart(11) +
      "Med ms".padStart(11) +
      "vs loop".padStart(10) +
      ALLOCATION_HEADER
    );
    console.log(rule);
    for(const scenario of scenarios) {
      const rowLoop = scenario.variants.find(v => v.name === "row_loop")!;
      for(const v of scenario.variants) {
        console.log(
          `${scenario.entities}/${scenario.archetypes}`.padEnd(18) +
          v.name.padEnd(14) +
          String(v.samplesMs.length).padStart(8) +
          v.minMs.toFixed(4).padStart(11) +
          v.medianMs.toFixed(4).padStart(11) +
          `${(v.medianMs / rowLoop.medianMs).toFixed(3)}x`.padStart(10) +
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
      console.error(`Wrong results:\n${output.mismatches.join("\n")}`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
