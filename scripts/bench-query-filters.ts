// Benchmark for runtime-value conditions on resolved queries (issue #148): find() and
// count(condition) against the equivalent loops.
// Usage: bun scripts/bench-query-filters.ts [--json <path>]
// Runs with or without Query.find(); the find and count(condition) variants are skipped when it is absent.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertNativeHostBuilt } from "partsandpatterns/native";
import { ALLOCATION_HEADER, ALLOCATION_PROBE_SOURCE, allocationNote, collectAllocations, formatAllocations, type Allocations } from "./bench-allocations.ts";

interface VariantResult {
  readonly name: string,
  readonly minMs: number,
  readonly medianMs: number,
  readonly samplesMs: readonly number[],
  readonly matches: number,
  readonly checksum: number,
  readonly canAttackCalls: number,
  readonly allocation?: Allocations | null
}

interface ScenarioResult {
  readonly operation: "find" | "count",
  readonly scenario: string,
  readonly archetypes: number,
  readonly checked: number,
  readonly callsPerSample: number,
  readonly variants: readonly VariantResult[]
}

interface BenchOutput {
  readonly entities: number,
  readonly rounds: number,
  readonly warmup: number,
  readonly hasFind: boolean,
  readonly scenarios: readonly ScenarioResult[],
  readonly mismatches: readonly string[]
}

const script = `
import { createGame, system, Update } from "partsandpatterns/app";
import { Component, f32, i32, mut, query } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";

${ALLOCATION_PROBE_SOURCE}
const ENTITY_COUNT = 25000;
const WARMUP = 2;
const ROUNDS = 13;
const RADIUS = 50;
const ARCHETYPE_COUNTS = [1, 32, 256];
// Independent pass probability of each count() condition. The match rate is their product.
// The empty case rejects everything at the last condition, so all three still run.
const DENSITIES = [
  { name: "dense", inCircle: 0.966, lowHealth: 0.966, factionLimit: 97 },
  { name: "sparse", inCircle: 0.215, lowHealth: 0.215, factionLimit: 22 },
  { name: "empty", inCircle: 0.5, lowHealth: 0.25, factionLimit: 0 }
];
// For find(), every entity is rejected at the last condition except one planted match, so
// canAttack is called once per entity checked. A search that ends at once is too short to
// time alone, so it is repeated within each sample.
const FIND_DATA = { inCircle: 1, lowHealth: 1, factionLimit: 0 };
const FIND_CASES = [
  { name: "start", position: 0, repeats: 2000 },
  { name: "middle", position: ENTITY_COUNT / 2, repeats: 1 },
  { name: "none", position: -1, repeats: 1 }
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
let repeats = 1;

const findVariants = {
  loop(enemies) {
    let count = 0;
    let sum = 0;
    const radiusSq = RADIUS * RADIUS;
    for(let n = 0; n < repeats; n++) {
      for(const row of enemies) {
        const dx = row.position.x - center.x;
        const dy = row.position.y - center.y;
        if(dx * dx + dy * dy > radiusSq) continue;
        if(!(row.health.value < 25)) continue;
        if(!canAttack(row.faction.id)) continue;
        count++;
        sum += row.$entity;
        break;
      }
    }
    matches = count / repeats;
    checksum = sum / repeats;
  },
  find(enemies) {
    let count = 0;
    let sum = 0;
    const radiusSq = RADIUS * RADIUS;
    for(let n = 0; n < repeats; n++) {
      const target = enemies.find(row => {
        const dx = row.position.x - center.x;
        const dy = row.position.y - center.y;
        return dx * dx + dy * dy <= radiusSq && row.health.value < 25 && canAttack(row.faction.id);
      });
      if(target) {
        count++;
        sum += target.$entity;
      }
    }
    matches = count / repeats;
    checksum = sum / repeats;
  }
};

// count() has no row to sum, so its checksum is the count itself.
const countVariants = {
  loop(enemies) {
    let count = 0;
    const radiusSq = RADIUS * RADIUS;
    for(const row of enemies) {
      const dx = row.position.x - center.x;
      const dy = row.position.y - center.y;
      if(dx * dx + dy * dy > radiusSq) continue;
      if(!(row.health.value < 25)) continue;
      if(!canAttack(row.faction.id)) continue;
      count++;
    }
    matches = checksum = count;
  },
  count(enemies) {
    const radiusSq = RADIUS * RADIUS;
    matches = checksum = enemies.count(row => {
      const dx = row.position.x - center.x;
      const dy = row.position.y - center.y;
      return dx * dx + dy * dy <= radiusSq && row.health.value < 25 && canAttack(row.faction.id);
    });
  },
  chunks(enemies) {
    let count = 0;
    const radiusSq = RADIUS * RADIUS;
    for(const chunk of enemies.chunks()) {
      const x = chunk.columns.position.x;
      const y = chunk.columns.position.y;
      const health = chunk.columns.health.value;
      const faction = chunk.columns.faction.id;
      for(let i = 0; i < chunk.count; i++) {
        const dx = x[i] - center.x;
        const dy = y[i] - center.y;
        if(dx * dx + dy * dy > radiusSq) continue;
        if(!(health[i] < 25)) continue;
        if(!canAttack(faction[i])) continue;
        count++;
      }
    }
    matches = checksum = count;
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

function writableQuery(world) {
  return world.query(query({ position: mut(Position), health: mut(Health), faction: mut(Faction) }));
}

// Rewrites the column data in place for one density.
function fill(world, density) {
  const random = createRandom(148);
  const writable = writableQuery(world);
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

// Makes the entity at this position in storage order the only match. Positions below 0 plant nothing.
function plant(world, position) {
  let offset = position;
  for(const chunk of writableQuery(world).chunks()) {
    if(offset >= 0 && offset < chunk.count) chunk.columns.faction.id[offset] = -1;
    offset -= chunk.count;
  }
}

const mismatches = [];
let hasFind = false;

function createLayout(archetypes) {
  let current = null;
  let elapsed = 0;
  let ran = false;
  let counted = null;

  const game = createGame({ mode: "release" });
  spawn(game.world, archetypes);
  game.addSystem(Update, system({
    enemies: query({ position: Position, health: Health, faction: Faction })
  }, ({ enemies }) => {
    hasFind = typeof enemies.find === "function";
    if(current === null) return;
    if(countingAllocations) {
      counted = countAllocations(current, enemies);
      ran = true;
      return;
    }
    const t0 = nowMs();
    current(enemies);
    elapsed = nowMs() - t0;
    ran = true;
  }));
  game.start();
  game.frame(1 / 60);

  function frame(run) {
    current = run;
    ran = false;
    game.frame(1 / 60);
    if(!ran) throw new Error(archetypes + " archetypes: variant " + run.name + " did not complete");
    return elapsed;
  }

  function count(run) {
    frame(run);
    return counted;
  }

  return { world: game.world, frame, count };
}

// Cross-checks every variant against the loop, then takes interleaved samples.
function measure(layout, label, variants) {
  const { frame } = layout;
  // Without find(), count() also ignores its argument.
  const names = Object.keys(variants).filter(name => hasFind || (name !== "find" && name !== "count"));

  if(countingAllocations) {
    for(const name of names) {
      measureAllocations(label + " " + name, () => layout.count(variants[name]), repeats);
    }
    return [];
  }

  // Verification pass, untimed, with the counting canAttack.
  const verified = {};
  canAttack = canAttackCounting;
  for(const name of names) {
    calls = 0;
    frame(variants[name]);
    verified[name] = { matches, checksum, canAttackCalls: calls / repeats };
  }
  canAttack = canAttackPlain;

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
      const elapsed = frame(variants[name]);
      if(matches !== expected.matches || checksum !== expected.checksum) {
        mismatches.push(label + " " + name + ": timed round " + round + " disagrees with verification");
      }
      if(round >= 0) samples[name].push(elapsed);
    }
  }

  return names.map(name => {
    const sorted = [...samples[name]].sort((a, b) => a - b);
    return {
      name,
      minMs: sorted[0],
      medianMs: sorted[Math.floor(sorted.length / 2)],
      samplesMs: samples[name],
      ...verified[name]
    };
  });
}

function runFind(layout, findCase, archetypes) {
  const { world } = layout;
  const label = "find " + findCase.name + "/" + archetypes;
  fill(world, FIND_DATA);
  plant(world, findCase.position);
  factionLimit = FIND_DATA.factionLimit;
  repeats = findCase.repeats;

  const variants = measure(layout, label, findVariants);
  if(countingAllocations) return null;
  const checked = findCase.position < 0 ? ENTITY_COUNT : findCase.position + 1;
  const found = findCase.position < 0 ? 0 : 1;
  const loop = variants[0];
  if(loop.matches !== found || loop.canAttackCalls !== checked) {
    mismatches.push(label + ": expected " + found + " match after " + checked + " checks");
  }
  return { operation: "find", scenario: findCase.name, archetypes, checked, callsPerSample: repeats, variants };
}

function runCount(layout, density, archetypes) {
  fill(layout.world, density);
  factionLimit = density.factionLimit;
  repeats = 1;

  const variants = measure(layout, "count " + density.name + "/" + archetypes, countVariants);
  return { operation: "count", scenario: density.name, archetypes, checked: ENTITY_COUNT, callsPerSample: 1, variants };
}

const scenarios = [];
for(const archetypes of ARCHETYPE_COUNTS) {
  const layout = createLayout(archetypes);
  for(const findCase of FIND_CASES) {
    scenarios.push(runFind(layout, findCase, archetypes));
  }
  for(const density of DENSITIES) {
    scenarios.push(runCount(layout, density, archetypes));
  }
}
// Report grouped by operation and case.
const order = [...FIND_CASES.map(c => "find " + c.name), ...DENSITIES.map(d => "count " + d.name)];
if(!countingAllocations) scenarios.sort((a, b) => order.indexOf(a.operation + " " + a.scenario) - order.indexOf(b.operation + " " + b.scenario));

console.log(JSON.stringify(countingAllocations ? allocationResults : {
  entities: ENTITY_COUNT,
  rounds: ROUNDS,
  warmup: WARMUP,
  hasFind,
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
  const allocations = collectAllocations(hostBin, bundleJs);
  const scenarios = output.scenarios.map(scenario => ({
    ...scenario,
    variants: scenario.variants.map(v => ({
      ...v,
      allocation: allocations?.[`${scenario.operation} ${scenario.scenario}/${scenario.archetypes} ${v.name}`] ?? null
    }))
  }));

  console.log("\nQuery Condition Benchmark (Embedded QuickJS):");
  console.log(`${output.entities} entities, ${output.rounds} interleaved rounds after ${output.warmup} warmup`);
  if(!output.hasFind) console.log("Query.find() is not available: find and count(condition) variants skipped");
  console.log("ms is per operation; ns/check divides it by the entities the operation checks");
  console.log(allocationNote(allocations));
  const rule = "─".repeat(120);
  console.log(rule);
  console.log(
    "Scenario".padEnd(20) +
    "Variant".padEnd(10) +
    "Matches".padStart(9) +
    "canAttack".padStart(11) +
    "Min ms".padStart(12) +
    "Med ms".padStart(12) +
    "ns/check".padStart(12) +
    "vs loop".padStart(10) +
    ALLOCATION_HEADER
  );
  console.log(rule);
  for(const scenario of scenarios) {
    const loop = scenario.variants.find(v => v.name === "loop")!;
    for(const v of scenario.variants) {
      const medianMs = v.medianMs / scenario.callsPerSample;
      console.log(
        `${scenario.operation} ${scenario.scenario}/${scenario.archetypes}`.padEnd(20) +
        v.name.padEnd(10) +
        String(v.matches).padStart(9) +
        String(v.canAttackCalls).padStart(11) +
        (v.minMs / scenario.callsPerSample).toFixed(4).padStart(12) +
        medianMs.toFixed(4).padStart(12) +
        (medianMs * 1e6 / scenario.checked).toFixed(1).padStart(12) +
        `${(v.medianMs / loop.medianMs).toFixed(2)}x`.padStart(10) +
        formatAllocations(v.allocation)
      );
    }
    console.log(rule);
  }

  if(jsonPath) {
    writeFileSync(resolve(jsonPath), `${JSON.stringify({ ...output, scenarios }, null, 2)}\n`, "utf8");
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
