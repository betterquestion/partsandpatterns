// Benchmark for where() over interleaved columns in embedded QuickJS (issue #148): circles on
// Transform.position and on GlobalTransform's translation, and scalar columns as a regression check.
// Usage: bun scripts/bench-vector-filters.ts [--json <path>]
// Uses public APIs only, so it also runs against a checkout where where() rejects composite fields.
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
  readonly condition: string,
  readonly rate: string,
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

const REPO_ROOT = resolve(import.meta.dir, "..");
const CORE_SRC = resolve(REPO_ROOT, "packages/core/src");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const ENTRY_SOURCE = `
import { Component, f32, mut, query, World } from "partsandpatterns/ecs";
import { lessThan, withinCircle } from "partsandpatterns/math";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { GlobalTransform, Transform } from "partsandpatterns/transform";

${ALLOCATION_PROBE_SOURCE}
const ENTITY_COUNT = 25000;
const WARMUP = 2;
const MIN_ROUNDS = 7;
const MAX_ROUNDS = 101;
const SCENARIO_MS = 1300;
const ARCHETYPE_COUNTS = [1, 32, 256];
const RADIUS = 50;
const LIMIT = 25;
const center = { x: 0, y: 0 };

// Pass probability of the circle and of the health test, chosen so their product is the match
// rate. Conditions on a transform only test the circle.
const RATES = {
  single: { all: [1, 1], sparse: [0.05, 1], none: [0, 1] },
  "circle+health": { all: [1, 1], sparse: [Math.sqrt(0.05), Math.sqrt(0.05)], none: [0.5, 0] }
};

const Position = Component.Struct("Position", { x: f32(0), y: f32(0) });
const Health = Component.Struct("Health", { value: f32(0) });
const Tags = [];
for(let i = 0; i < 8; i++) Tags.push(Component.Tag("VectorFilterBenchTag" + i));

const nativeNow = getNativeHostGlobal()?.nowMs;
function nowMs() {
  return nativeNow ? nativeNow() : performance.now();
}

let matches = 0;
let checksum = 0;

function iterate(view) {
  let count = 0;
  let sum = 0;
  for(const row of view) {
    count++;
    sum += row.$entity;
  }
  matches = count;
  checksum = sum;
}

const localCircle = ({ transform }) => withinCircle(transform.position.x, transform.position.z, center, RADIUS);
const worldCircle = ({ global }) =>
  withinCircle(global.matrix.translation.x, global.matrix.translation.z, center, RADIUS);
const nearLowHealth = ({ position, health }) => [
  withinCircle(position.x, position.y, center, RADIUS),
  lessThan(health.value, LIMIT)
];

// Variants that only count, which leave the checksum alone. Each is compared with count_loop.
const COUNT_ONLY = ["count_loop", "where_count"];

function whereVariants(build) {
  return {
    where(enemies) {
      iterate(enemies.where(build));
    },
    where_count(enemies) {
      matches = enemies.where(build).count();
    }
  };
}

const CASES = [
  {
    name: "transform",
    rates: RATES.single,
    shape: { transform: Transform },
    build: localCircle,
    loops: {
      row_loop(enemies) {
        let count = 0;
        let sum = 0;
        const radiusSq = RADIUS * RADIUS;
        for(const row of enemies) {
          const position = row.transform.position;
          const dx = position.x - center.x;
          const dz = position.z - center.y;
          if(dx * dx + dz * dz <= radiusSq) {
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
        const radiusSq = RADIUS * RADIUS;
        for(const chunk of enemies.chunks()) {
          const position = chunk.columns.transform.position;
          const entities = chunk.entities;
          for(let i = 0; i < chunk.count; i++) {
            const dx = position[i * 3] - center.x;
            const dz = position[i * 3 + 2] - center.y;
            if(dx * dx + dz * dz <= radiusSq) {
              count++;
              sum += entities[i];
            }
          }
        }
        matches = count;
        checksum = sum;
      },
      count_loop(enemies) {
        let count = 0;
        const radiusSq = RADIUS * RADIUS;
        for(const row of enemies) {
          const position = row.transform.position;
          const dx = position.x - center.x;
          const dz = position.z - center.y;
          if(dx * dx + dz * dz <= radiusSq) count++;
        }
        matches = count;
      }
    }
  },
  {
    name: "global",
    rates: RATES.single,
    shape: { global: GlobalTransform },
    build: worldCircle,
    loops: {
      row_loop(enemies) {
        let count = 0;
        let sum = 0;
        const radiusSq = RADIUS * RADIUS;
        for(const row of enemies) {
          const matrix = row.global.matrix;
          const dx = matrix.at(12) - center.x;
          const dz = matrix.at(14) - center.y;
          if(dx * dx + dz * dz <= radiusSq) {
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
        const radiusSq = RADIUS * RADIUS;
        for(const chunk of enemies.chunks()) {
          const matrix = chunk.columns.global.matrix;
          const entities = chunk.entities;
          for(let i = 0; i < chunk.count; i++) {
            const dx = matrix[i * 16 + 12] - center.x;
            const dz = matrix[i * 16 + 14] - center.y;
            if(dx * dx + dz * dz <= radiusSq) {
              count++;
              sum += entities[i];
            }
          }
        }
        matches = count;
        checksum = sum;
      },
      count_loop(enemies) {
        let count = 0;
        const radiusSq = RADIUS * RADIUS;
        for(const row of enemies) {
          const matrix = row.global.matrix;
          const dx = matrix.at(12) - center.x;
          const dz = matrix.at(14) - center.y;
          if(dx * dx + dz * dz <= radiusSq) count++;
        }
        matches = count;
      }
    }
  },
  {
    name: "scalar",
    rates: RATES["circle+health"],
    shape: { position: Position, health: Health },
    build: nearLowHealth,
    loops: {
      row_loop(enemies) {
        let count = 0;
        let sum = 0;
        const radiusSq = RADIUS * RADIUS;
        for(const row of enemies) {
          const dx = row.position.x - center.x;
          const dy = row.position.y - center.y;
          if(dx * dx + dy * dy <= radiusSq && row.health.value < LIMIT) {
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
        const radiusSq = RADIUS * RADIUS;
        for(const chunk of enemies.chunks()) {
          const x = chunk.columns.position.x;
          const y = chunk.columns.position.y;
          const health = chunk.columns.health.value;
          const entities = chunk.entities;
          for(let i = 0; i < chunk.count; i++) {
            const dx = x[i] - center.x;
            const dy = y[i] - center.y;
            if(dx * dx + dy * dy <= radiusSq && health[i] < LIMIT) {
              count++;
              sum += entities[i];
            }
          }
        }
        matches = count;
        checksum = sum;
      },
      count_loop(enemies) {
        let count = 0;
        const radiusSq = RADIUS * RADIUS;
        for(const row of enemies) {
          const dx = row.position.x - center.x;
          const dy = row.position.y - center.y;
          if(dx * dx + dy * dy <= radiusSq && row.health.value < LIMIT) count++;
        }
        matches = count;
      }
    }
  }
];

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
    const components = [Transform(), Position(), Health()];
    const combination = i % archetypes;
    for(let bit = 0; bit < tagBits; bit++) {
      if(combination & (1 << bit)) components.push(Tags[bit]);
    }
    world.spawn(...components);
  }
  return world;
}

// The same points go to every position. They stay clear of the circle's edge, and health stays
// clear of the limit.
function fill(world, inCircle, lowHealth) {
  const random = createRandom(148);
  const shape = {
    transform: mut(Transform),
    global: mut(GlobalTransform),
    position: mut(Position),
    health: mut(Health)
  };
  for(const chunk of world.query(query(shape)).chunks()) {
    const local = chunk.columns.transform.position;
    const matrix = chunk.columns.global.matrix;
    const x = chunk.columns.position.x;
    const y = chunk.columns.position.y;
    const health = chunk.columns.health.value;
    for(let i = 0; i < chunk.count; i++) {
      const distance = random() < inCircle
        ? RADIUS * 0.999 * Math.sqrt(random())
        : RADIUS * Math.sqrt(1.01 + 2.99 * random());
      const angle = random() * Math.PI * 2;
      const low = random() < lowHealth;
      x[i] = center.x + distance * Math.cos(angle);
      y[i] = center.y + distance * Math.sin(angle);
      local[i * 3] = matrix[i * 16 + 12] = x[i];
      local[i * 3 + 2] = matrix[i * 16 + 14] = y[i];
      health[i] = low ? random() * 24.9 : LIMIT + random() * 75;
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

function runScenario(enemies, variants, condition, rate, archetypes) {
  const names = Object.keys(variants);
  const label = condition + "/" + rate + "/" + archetypes;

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
      const wrongSum = !COUNT_ONLY.includes(name) && checksum !== expected.checksum;
      if(matches !== expected.matches || wrongSum) {
        mismatches.push(label + " " + name + ": " + matches + " matches (" + checksum + "), row_loop found " +
          expected.matches + " (" + expected.checksum + ")");
      }
      if(round >= 0) samples[name].push(elapsed);
    }
  }

  return {
    condition,
    rate,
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
    const reason = unsupportedReason(enemies, condition.build);
    if(reason !== null) unsupported.set(condition.name, reason);
    const variants = reason === null
      ? { ...condition.loops, ...whereVariants(condition.build) }
      : condition.loops;
    for(const [rate, [inCircle, lowHealth]] of Object.entries(condition.rates)) {
      fill(world, inCircle, lowHealth);
      scenarios.push(runScenario(enemies, variants, condition.name, rate, archetypes));
    }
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
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-vector-filters-"));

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
        "partsandpatterns/platform": join(CORE_SRC, "platform/index.ts"),
        "partsandpatterns/transform": join(CORE_SRC, "transform/index.ts")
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
        allocation: allocations?.[`${scenario.condition}/${scenario.rate}/${scenario.archetypes} ${v.name}`] ?? null
      }))
    }));

    console.log("\nVector Filter Benchmark (Embedded QuickJS):");
    console.log(`${output.entities} entities, ${buildType} host, median of interleaved rounds after ${output.warmup} warmup`);
    console.log("vs loop: against row_loop, or against count_loop for the two variants that only count.");
    if(buildType !== "Release") console.log("Not a release host: do not compare these timings.");
    for(const reason of output.unsupported) console.log(`where() not supported, loops only. ${reason}`);
    console.log(allocationNote(allocations));
    const rule = "─".repeat(124);
    console.log(rule);
    console.log(
      "Scenario".padEnd(30) +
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
      const countLoop = scenario.variants.find(v => v.name === "count_loop")!;
      const chunks = scenario.variants.find(v => v.name === "chunks_js")!;
      for(const v of scenario.variants) {
        const counts = v.name === "count_loop" || v.name === "where_count";
        const loop = counts ? countLoop : rowLoop;
        console.log(
          `${scenario.condition}/${scenario.rate}/${scenario.archetypes}`.padEnd(30) +
          v.name.padEnd(16) +
          String(scenario.matches).padStart(9) +
          String(v.samplesMs.length).padStart(8) +
          v.minMs.toFixed(3).padStart(10) +
          v.medianMs.toFixed(3).padStart(10) +
          `${(v.medianMs / loop.medianMs).toFixed(2)}x`.padStart(9) +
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
