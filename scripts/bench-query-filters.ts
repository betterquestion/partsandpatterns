// Before/after benchmark for runtime-value filters on resolved queries (issue #148).
// Usage: bun scripts/bench-query-filters.ts [--json <path>]
// Runs with or without Query.where(); the where variants are skipped when it is absent.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertNativeHostBuilt } from "partsandpatterns/native";

interface VariantResult {
  readonly name: string,
  readonly minMs: number,
  readonly medianMs: number,
  readonly samplesMs: readonly number[],
  readonly matches: number,
  readonly checksum: number,
  readonly canAttackCalls: number
}

interface ScenarioResult {
  readonly density: string,
  readonly archetypes: number,
  readonly variants: readonly VariantResult[]
}

interface BenchOutput {
  readonly entities: number,
  readonly rounds: number,
  readonly warmup: number,
  readonly hasWhere: boolean,
  readonly scenarios: readonly ScenarioResult[],
  readonly mismatches: readonly string[]
}

const script = `
import { createGame, system, Update } from "partsandpatterns/app";
import { Component, f32, i32, mut, query } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";

const ENTITY_COUNT = 25000;
const WARMUP = 2;
const ROUNDS = 21;
const RADIUS = 50;
const ARCHETYPE_COUNTS = [1, 32, 256];
// Independent pass probability of each condition. The match rate is their product.
// The empty case rejects everything at the last condition, so all three still run.
const DENSITIES = [
  { name: "dense", inCircle: 0.966, lowHealth: 0.966, factionLimit: 97 },
  { name: "sparse", inCircle: 0.215, lowHealth: 0.215, factionLimit: 22 },
  { name: "empty", inCircle: 0.5, lowHealth: 0.25, factionLimit: 0 }
];

const Position = Component.Struct("Position", { x: f32(0), y: f32(0) });
const Health = Component.Struct("Health", { value: f32(0) });
const Faction = Component.Struct("Faction", { id: i32(0) });
const Tags = [];
for(let i = 0; i < 8; i++) Tags.push(Component.Tag("FilterBenchTag" + i));

const nativeNow = getNativeHostGlobal()?.nowMs;
function nowMs() {
  return nativeNow ? nativeNow() : performance.now();
}

const center = { x: 0, y: 0 };
let factionLimit = 0;
let calls = 0;
function canAttackPlain(id) {
  return id < factionLimit;
}
function canAttackCounting(id) {
  calls++;
  return id < factionLimit;
}
// Swapped for the counting version during verification only.
let canAttack = canAttackPlain;

let matches = 0;
let checksum = 0;
let viewCount = -1;
let countViews = false;

const variants = {
  loop(enemies) {
    let count = 0;
    let sum = 0;
    const radiusSq = RADIUS * RADIUS;
    for(const row of enemies) {
      const dx = row.position.x - center.x;
      const dy = row.position.y - center.y;
      if(dx * dx + dy * dy > radiusSq) continue;
      if(!(row.health.value < 25)) continue;
      if(!canAttack(row.faction.id)) continue;
      count++;
      sum += row.$entity;
    }
    matches = count;
    checksum = sum;
  },
  where(enemies) {
    let count = 0;
    let sum = 0;
    const radiusSq = RADIUS * RADIUS;
    const targets = enemies.where(
      row => {
        const dx = row.position.x - center.x;
        const dy = row.position.y - center.y;
        return dx * dx + dy * dy <= radiusSq;
      },
      row => row.health.value < 25,
      row => canAttack(row.faction.id)
    );
    for(const row of targets) {
      count++;
      sum += row.$entity;
    }
    matches = count;
    checksum = sum;
    if(countViews) {
      const before = calls;
      viewCount = targets.count();
      calls = before;
    }
  },
  where_combined(enemies) {
    let count = 0;
    let sum = 0;
    const radiusSq = RADIUS * RADIUS;
    const targets = enemies.where(row => {
      const dx = row.position.x - center.x;
      const dy = row.position.y - center.y;
      return dx * dx + dy * dy <= radiusSq && row.health.value < 25 && canAttack(row.faction.id);
    });
    for(const row of targets) {
      count++;
      sum += row.$entity;
    }
    matches = count;
    checksum = sum;
    if(countViews) {
      const before = calls;
      viewCount = targets.count();
      calls = before;
    }
  },
  chunks_js(enemies) {
    let count = 0;
    let sum = 0;
    const radiusSq = RADIUS * RADIUS;
    for(const chunk of enemies.chunks()) {
      const x = chunk.columns.position.x;
      const y = chunk.columns.position.y;
      const health = chunk.columns.health.value;
      const faction = chunk.columns.faction.id;
      const entities = chunk.entities;
      for(let i = 0; i < chunk.count; i++) {
        const dx = x[i] - center.x;
        const dy = y[i] - center.y;
        if(dx * dx + dy * dy > radiusSq) continue;
        if(!(health[i] < 25)) continue;
        if(!canAttack(faction[i])) continue;
        count++;
        sum += entities[i];
      }
    }
    matches = count;
    checksum = sum;
  }
};

// Seeded mulberry32, so every run and every build sees identical data.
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

// Spawning is by far the slowest step, so each archetype layout is spawned once.
function spawn(world, archetypes) {
  const tagBits = Math.round(Math.log2(archetypes));
  for(let i = 0; i < ENTITY_COUNT; i++) {
    const components = [Position(), Health(), Faction()];
    const combination = i % archetypes;
    for(let bit = 0; bit < tagBits; bit++) {
      if(combination & (1 << bit)) components.push(Tags[bit]);
    }
    world.spawn(...components);
  }
}

// Rewrites the column data in place for one density.
function fill(world, density) {
  const random = createRandom(148);
  const writable = world.query(query({ position: mut(Position), health: mut(Health), faction: mut(Faction) }));
  for(const chunk of writable.chunks()) {
    const x = chunk.columns.position.x;
    const y = chunk.columns.position.y;
    const health = chunk.columns.health.value;
    const faction = chunk.columns.faction.id;
    for(let i = 0; i < chunk.count; i++) {
      const inside = random() < density.inCircle;
      // Uniform by area in the disc, or in the ring from just outside it to twice its radius.
      const distance = inside
        ? RADIUS * 0.999 * Math.sqrt(random())
        : RADIUS * Math.sqrt(1.01 + 2.99 * random());
      const angle = random() * Math.PI * 2;
      const low = random() < density.lowHealth;
      x[i] = center.x + distance * Math.cos(angle);
      y[i] = center.y + distance * Math.sin(angle);
      health[i] = low ? random() * 24.9 : 25 + random() * 75;
      faction[i] = Math.floor(random() * 100);
    }
  }
}

const mismatches = [];
let hasWhere = false;

function createLayout(archetypes) {
  let current = null;
  let elapsed = 0;
  let ran = false;

  const game = createGame({ mode: "release" });
  spawn(game.world, archetypes);
  game.addSystem(Update, system({
    enemies: query({ position: Position, health: Health, faction: Faction })
  }, ({ enemies }) => {
    hasWhere = typeof enemies.where === "function";
    if(current === null) return;
    const run = variants[current];
    const t0 = nowMs();
    run(enemies);
    elapsed = nowMs() - t0;
    ran = true;
  }));
  game.start();
  game.frame(1 / 60);

  const names = Object.keys(variants).filter(name => hasWhere || !name.startsWith("where"));

  function frame(name) {
    current = name;
    ran = false;
    game.frame(1 / 60);
    if(!ran) throw new Error(archetypes + " archetypes: variant " + name + " did not complete");
    return elapsed;
  }

  return { world: game.world, names, frame };
}

function runScenario(layout, density, archetypes) {
  const { world, names, frame } = layout;
  factionLimit = density.factionLimit;
  const label = density.name + "/" + archetypes;
  fill(world, density);

  // Verification pass, untimed, with the counting canAttack.
  const verified = {};
  canAttack = canAttackCounting;
  countViews = true;
  for(const name of names) {
    calls = 0;
    viewCount = -1;
    frame(name);
    verified[name] = { matches, checksum, canAttackCalls: calls };
    if(name.startsWith("where") && viewCount !== matches) {
      mismatches.push(label + " " + name + ": count() " + viewCount + " != iterated " + matches);
    }
  }
  canAttack = canAttackPlain;
  countViews = false;

  const expected = verified.loop;
  for(const name of names) {
    for(const key of ["matches", "checksum", "canAttackCalls"]) {
      if(verified[name][key] !== expected[key]) {
        mismatches.push(label + " " + name + ": " + key + " " + verified[name][key] + " != loop " + expected[key]);
      }
    }
  }

  const samples = {};
  for(const name of names) samples[name] = [];
  for(let round = -WARMUP; round < ROUNDS; round++) {
    for(let i = 0; i < names.length; i++) {
      // Rotate the order so no variant always follows the same one.
      const name = names[(i + round + WARMUP) % names.length];
      const elapsed = frame(name);
      if(matches !== expected.matches || checksum !== expected.checksum) {
        mismatches.push(label + " " + name + ": timed round " + round + " disagrees with verification");
      }
      if(round >= 0) samples[name].push(elapsed);
    }
  }

  return {
    density: density.name,
    archetypes,
    variants: names.map(name => {
      const sorted = [...samples[name]].sort((a, b) => a - b);
      return {
        name,
        minMs: sorted[0],
        medianMs: sorted[Math.floor(sorted.length / 2)],
        samplesMs: samples[name],
        ...verified[name]
      };
    })
  };
}

const scenarios = [];
for(const archetypes of ARCHETYPE_COUNTS) {
  const layout = createLayout(archetypes);
  for(const density of DENSITIES) {
    scenarios.push(runScenario(layout, density, archetypes));
  }
}
// Report grouped by density.
const densityOrder = DENSITIES.map(density => density.name);
scenarios.sort((a, b) => densityOrder.indexOf(a.density) - densityOrder.indexOf(b.density));

console.log(JSON.stringify({
  entities: ENTITY_COUNT,
  rounds: ROUNDS,
  warmup: WARMUP,
  hasWhere,
  scenarios,
  mismatches
}));
`;

const jsonFlag = process.argv.indexOf("--json");
const jsonPath = jsonFlag === -1 ? undefined : process.argv[jsonFlag + 1];
if(jsonFlag !== -1 && !jsonPath) throw new Error("--json requires a path");

const startedAt = performance.now();
const hostBin = assertNativeHostBuilt();
const workDir = mkdtempSync(join(import.meta.dir, ".tmp-bench-query-filters-"));
try {
  const entryTs = join(workDir, "bench.ts");
  const bundleJs = join(workDir, "bench.js");
  writeFileSync(entryTs, script, "utf8");

  const built = spawnSync(
    process.execPath,
    ["build", entryTs, "--outfile", bundleJs, "--target=browser", "--format=iife"],
    { encoding: "utf8", cwd: process.cwd() }
  );
  if(built.status !== 0) {
    throw new Error(`Bundle failed (${built.status}): ${built.stderr}\n${built.stdout}`);
  }

  const res = spawnSync(hostBin, ["--run", bundleJs], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if(res.status !== 0) {
    throw new Error(`Native host failed (${res.status}): ${res.stderr}\n${res.stdout}`);
  }

  const lines = res.stdout.trim().split("\n");
  const output = JSON.parse(lines[lines.length - 1]!) as BenchOutput;

  console.log("\nQuery Filter Benchmark (Embedded QuickJS):");
  console.log(`${output.entities} entities, ${output.rounds} interleaved rounds after ${output.warmup} warmup`);
  if(!output.hasWhere) console.log("Query.where() is not available: where variants skipped");
  console.log("Allocation per frame: not reported (the native host exposes no memory counter)");
  const rule = "─".repeat(96);
  console.log(rule);
  console.log(
    "Scenario".padEnd(14) +
    "Variant".padEnd(16) +
    "Matches".padStart(9) +
    "canAttack".padStart(11) +
    "Min ms".padStart(11) +
    "Med ms".padStart(11) +
    "ns/entity".padStart(12) +
    "vs loop".padStart(10)
  );
  console.log(rule);
  for(const scenario of output.scenarios) {
    const loop = scenario.variants.find(v => v.name === "loop")!;
    for(const v of scenario.variants) {
      console.log(
        `${scenario.density}/${scenario.archetypes}`.padEnd(14) +
        v.name.padEnd(16) +
        String(v.matches).padStart(9) +
        String(v.canAttackCalls).padStart(11) +
        v.minMs.toFixed(3).padStart(11) +
        v.medianMs.toFixed(3).padStart(11) +
        (v.medianMs * 1e6 / output.entities).toFixed(1).padStart(12) +
        `${(v.medianMs / loop.medianMs).toFixed(2)}x`.padStart(10)
      );
    }
    console.log(rule);
  }

  if(jsonPath) {
    writeFileSync(resolve(jsonPath), `${JSON.stringify(output, null, 2)}\n`, "utf8");
    console.log(`Raw results written to ${resolve(jsonPath)}`);
  }
  console.log(`Total time: ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);

  if(output.mismatches.length > 0) {
    console.error(`Variants disagree:\n${[...new Set(output.mismatches)].join("\n")}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
