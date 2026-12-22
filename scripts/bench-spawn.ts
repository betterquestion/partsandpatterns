// Benchmark for spawn, add, remove and despawn in embedded QuickJS.
// Usage: bun scripts/bench-spawn.ts [--json <path>]
// Uses the public ECS API only, so it also runs against a checkout without the archetype caches.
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

interface CaseResult {
  readonly name: string,
  /** What one operation is. */
  readonly unit: string,
  readonly operations: number,
  readonly minUs: number,
  readonly medianUs: number,
  /** Creating the arguments alone, which the figures above include. */
  readonly argumentsUs: number,
  readonly samplesUs: readonly number[],
  /** Of the world after one pass, including archetype and row order, ids and change ticks. */
  readonly checksum: string,
  readonly allocation?: Allocations | null,
  readonly argumentsAllocation?: Allocations | null
}

interface BenchOutput {
  readonly warmup: number,
  readonly cases: readonly CaseResult[],
  readonly mismatches: readonly string[]
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const CORE_SRC = resolve(REPO_ROOT, "packages/core/src");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const ENTRY_SOURCE = `
import { Commands, Component, f32, vec3, World } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { Transform } from "partsandpatterns/transform";

${ALLOCATION_PROBE_SOURCE}
const BATCH = 1000;
const COMBINATIONS = 256;
const WARMUP = 2;
const MIN_ROUNDS = 7;
const MAX_ROUNDS = 201;
const CASE_MS = 900;

const Tag = Component.Tag("SpawnBenchTag");
const Health = Component.Struct("SpawnBenchHealth", { hp: f32(100), max: f32(100) });
const Velocity = Component.Struct("SpawnBenchVelocity", { linear: vec3(0, 0, 0), angular: vec3(0, 0, 0) });
const Tags = [];
for(let i = 0; i < 8; i++) Tags.push(Component.Tag("SpawnBenchTag" + i));

const nativeNow = getNativeHostGlobal()?.nowMs;
function nowMs() {
  return nativeNow ? nativeNow() : performance.now();
}

function sink() {}

// 256 input lists, one for each subset of the eight tags.
const COMBINATION_INPUTS = [];
for(let mask = 0; mask < COMBINATIONS; mask++) {
  const inputs = [Health()];
  for(let bit = 0; bit < 8; bit++) {
    if(mask & (1 << bit)) inputs.push(Tags[bit]);
  }
  COMBINATION_INPUTS.push(inputs);
}

const entities = new Array(BATCH);
for(let i = 0; i < BATCH; i++) entities[i] = 0;
let cursor = 0;

// A world whose storage has already grown to hold a batch of the given entities.
function warmWorld(spawn) {
  const world = new World();
  for(let i = 0; i < BATCH; i++) entities[i] = spawn(world, i);
  for(let i = 0; i < BATCH; i++) world.despawn(entities[i]);
  return world;
}

function despawnAll(world) {
  for(let i = 0; i < BATCH; i++) world.despawn(entities[i]);
}

/** A case that spawns a batch into a warm world, which is emptied again outside the measurement. */
function spawnCase(name, spawn, args) {
  return {
    name,
    unit: "spawn",
    operations: BATCH,
    create: () => ({ world: warmWorld(spawn) }),
    run({ world }) {
      for(let i = 0; i < BATCH; i++) entities[i] = spawn(world, i);
    },
    reset: ({ world }) => despawnAll(world),
    args
  };
}

const CASES = [
  spawnCase("empty", world => world.spawn(), () => sink()),
  spawnCase("tag", world => world.spawn(Tag), () => sink(Tag)),
  spawnCase("one component", (world, i) => world.spawn(Health({ hp: i })), i => sink(Health({ hp: i }))),
  spawnCase("two with init",
    (world, i) => world.spawn(Health({ hp: i }), Velocity({ linear: [i, 0, 0] })),
    i => sink(Health({ hp: i }), Velocity({ linear: [i, 0, 0] }))),
  spawnCase("Transform (requires)",
    (world, i) => world.spawn(Transform({ position: [i, 0, 0] })),
    // The required instance is made by its factory, so it counts as an argument too.
    i => { sink(Transform({ position: [i, 0, 0] })); Transform.requires?.[0](); }),
  spawnCase("Transform + 2 + tag",
    (world, i) => world.spawn(Transform({ position: [i, 0, 0] }), Health({ hp: i }), Velocity(), Tag),
    i => sink(Transform({ position: [i, 0, 0] }), Health({ hp: i }), Velocity(), Tag)),
  spawnCase("2 structs + 8 tags",
    (world, i) => world.spawn(Health({ hp: i }), Velocity(), Tags[0], Tags[1], Tags[2], Tags[3], Tags[4], Tags[5], Tags[6], Tags[7]),
    i => sink(Health({ hp: i }), Velocity(), Tags[0], Tags[1], Tags[2], Tags[3], Tags[4], Tags[5], Tags[6], Tags[7])),
  spawnCase("256 combinations",
    (world, i) => world.spawn(COMBINATION_INPUTS[(i * 37) % COMBINATIONS]),
    i => sink(COMBINATION_INPUTS[(i * 37) % COMBINATIONS])),
  {
    name: "first spawn of a kind",
    unit: "new combination",
    operations: COMBINATIONS,
    // Every pass uses a new world, so every spawn creates its archetype.
    create: () => ({ world: new World() }),
    run({ world }) {
      for(let i = 0; i < COMBINATIONS; i++) entities[i] = world.spawn(COMBINATION_INPUTS[i]);
    },
    reset: state => { state.world = new World(); },
    args: i => sink(COMBINATION_INPUTS[i])
  },
  {
    name: "Commands.spawn + flush",
    unit: "spawn",
    operations: BATCH,
    create() {
      const world = warmWorld((w, i) => w.spawn(Health({ hp: i }), Velocity()));
      return { world, commands: new Commands(world) };
    },
    run({ commands }) {
      for(let i = 0; i < BATCH; i++) entities[i] = commands.spawn(Health({ hp: i }), Velocity());
      commands.flush();
    },
    reset: ({ world }) => despawnAll(world),
    args: i => sink(Health({ hp: i }), Velocity())
  },
  {
    name: "add + remove a tag",
    unit: "pair",
    operations: BATCH,
    create() {
      const world = new World();
      for(let i = 0; i < BATCH; i++) entities[i] = world.spawn(Health({ hp: i }), Velocity());
      return { world };
    },
    run({ world }) {
      for(let i = 0; i < BATCH; i++) {
        world.add(entities[i], Tag);
        world.remove(entities[i], Tag);
      }
    },
    args: () => { sink(Tag); sink(Tag); }
  },
  {
    name: "add + remove a struct",
    unit: "pair",
    operations: BATCH,
    create() {
      const world = new World();
      for(let i = 0; i < BATCH; i++) entities[i] = world.spawn(Health({ hp: i }));
      return { world };
    },
    run({ world }) {
      for(let i = 0; i < BATCH; i++) {
        world.add(entities[i], Velocity({ linear: [i, 0, 0] }));
        world.remove(entities[i], Velocity);
      }
    },
    args: i => { sink(Velocity({ linear: [i, 0, 0] })); sink(Velocity); }
  },
  {
    name: "add existing component",
    unit: "add",
    operations: BATCH,
    create() {
      const world = new World();
      for(let i = 0; i < BATCH; i++) entities[i] = world.spawn(Health(), Velocity());
      return { world };
    },
    run({ world }) {
      for(let i = 0; i < BATCH; i++) world.add(entities[i], Health({ hp: i }));
    },
    args: i => sink(Health({ hp: i }))
  },
  {
    name: "despawn",
    unit: "despawn",
    operations: BATCH,
    create() {
      const world = new World();
      const state = { world };
      this.reset(state);
      return state;
    },
    run({ world }) {
      despawnAll(world);
    },
    reset({ world }) {
      for(let i = 0; i < BATCH; i++) entities[i] = world.spawn(Health({ hp: i }), Velocity(), Tag);
    },
    args: () => {}
  },
  {
    name: "despawn + respawn churn",
    unit: "pair",
    operations: BATCH,
    create() {
      const world = new World();
      for(let i = 0; i < BATCH; i++) entities[i] = world.spawn(Health({ hp: i }), Velocity(), Tags[i % 4]);
      cursor = 0;
      return { world };
    },
    run({ world }) {
      for(let i = 0; i < BATCH; i++) {
        // Skips around the batch, so that rows are removed from the middle.
        cursor = (cursor + 7) % BATCH;
        world.despawn(entities[cursor]);
        entities[cursor] = world.spawn(Health({ hp: i }), Velocity(), Tags[i % 4]);
      }
    },
    args: i => sink(Health({ hp: i }), Velocity(), Tags[i % 4])
  }
];

// FNV-1a over the numbers and strings fed to it.
function createHash() {
  let hash = 0x811c9dc5;
  return {
    add(value) {
      const text = String(value);
      for(let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
      hash = Math.imul(hash ^ 0x1f, 0x01000193) >>> 0;
    },
    get value() {
      return hash.toString(16).padStart(8, "0");
    }
  };
}

function hashRow(hash, arch, row) {
  for(const [id, def] of arch.components) {
    hash.add(def.name);
    const columns = arch.columns.get(id);
    if(!columns) continue;
    for(const field of def.fieldNames) {
      const stride = def.schema[field].stride;
      for(let lane = 0; lane < stride; lane++) hash.add(columns[field][row * stride + lane]);
    }
  }
}

/** Everything observable about storage, so that two checkouts can be compared. */
function orderedChecksum(world) {
  const hash = createHash();
  hash.add(world.entityCount);
  hash.add(world.archetypeVersion);
  for(const arch of world._archetypes()) {
    hash.add("archetype " + arch.count + " " + arch.rowRevision);
    for(let row = 0; row < arch.count; row++) {
      hash.add(arch.entities[row]);
      hashRow(hash, arch, row);
      for(const ticks of arch.changedTicks.values()) hash.add(ticks[row]);
    }
  }
  return hash.value;
}

/** Entities and their values, whatever order the archetypes and rows are in. */
function contents(world) {
  const rows = [];
  for(const arch of world._archetypes()) {
    for(let row = 0; row < arch.count; row++) {
      const hash = createHash();
      hashRow(hash, arch, row);
      rows.push(arch.entities[row] + ":" + hash.value);
    }
  }
  return rows.sort().join();
}

// The same entities built by spawn() and by adding one component at a time to an empty one.
function crossCheck() {
  const mismatches = [];
  const inputs = [
    () => [Health({ hp: 7 })],
    () => [Transform({ position: [1, 2, 3] })],
    () => [Transform({ position: [4, 5, 6] }), Health({ hp: 8 }), Velocity({ angular: [1, 1, 1] }), Tag],
    ...COMBINATION_INPUTS.map(list => () => list)
  ];
  const whole = new World();
  const piecewise = new World();
  const commanded = new World();
  const commands = new Commands(commanded);
  // Twice over, so that the second time finds every combination already resolved.
  for(let round = 0; round < 2; round++) {
    for(const make of inputs) {
      whole.spawn(...make());
      const entity = piecewise.spawn();
      for(const input of make()) piecewise.add(entity, input);
      commands.spawn(...make());
    }
    commands.flush();
  }
  const expected = contents(whole);
  if(contents(piecewise) !== expected) mismatches.push("spawn and add() one at a time disagree");
  if(contents(commanded) !== expected) mismatches.push("spawn and Commands.spawn disagree");
  return mismatches;
}

const mismatches = countingAllocations ? [] : crossCheck();
const cases = [];

function median(samples) {
  return [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

function runArguments(c) {
  for(let i = 0; i < c.operations; i++) c.args(i);
}

for(const c of CASES) {
  const state = c.create();
  if(countingAllocations) {
    measureAllocations(c.name, () => {
      const counted = countAllocations(value => c.run(value), state);
      c.reset?.(state);
      return counted;
    }, c.operations);
    measureAllocations(c.name + " arguments", () => countAllocations(runArguments, c), c.operations);
    continue;
  }

  const samples = [];
  const argumentSamples = [];
  let checksum = "";
  let started = 0;
  for(let round = -WARMUP; round < MAX_ROUNDS; round++) {
    if(round === 0) started = nowMs();
    if(round >= MIN_ROUNDS && nowMs() - started > CASE_MS) break;
    let t0 = nowMs();
    c.run(state);
    const elapsed = nowMs() - t0;
    // Taken after a fixed number of passes, so that it does not depend on the machine.
    if(round === 0) checksum = orderedChecksum(state.world);
    c.reset?.(state);
    t0 = nowMs();
    runArguments(c);
    const argumentTime = nowMs() - t0;
    if(round >= 0) {
      samples.push(elapsed * 1000 / c.operations);
      argumentSamples.push(argumentTime * 1000 / c.operations);
    }
  }
  cases.push({
    name: c.name,
    unit: c.unit,
    operations: c.operations,
    minUs: Math.min(...samples),
    medianUs: median(samples),
    argumentsUs: median(argumentSamples),
    samplesUs: samples,
    checksum
  });
}

console.log(JSON.stringify(countingAllocations ? allocationResults : { warmup: WARMUP, cases, mismatches }));
`;

const jsonFlag = process.argv.indexOf("--json");
const jsonPath = jsonFlag === -1 ? undefined : process.argv[jsonFlag + 1];
if(jsonFlag !== -1 && !jsonPath) throw new Error("--json requires a path");

async function main(): Promise<void> {
  const startedAt = performance.now();
  const hostBin = assertNativeHostBuilt();
  const buildType = getNativeArtifactManifest()?.buildType ?? "unknown";
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-spawn-"));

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
    const cases = output.cases.map(c => ({
      ...c,
      allocation: allocations?.[c.name] ?? null,
      argumentsAllocation: allocations?.[`${c.name} arguments`] ?? null
    }));

    console.log("\nSpawn Benchmark (Embedded QuickJS):");
    console.log(`${buildType} host, median of rounds after ${output.warmup} warmup`);
    console.log("Time and allocations include creating the arguments, shown on their own under Args.");
    if(buildType !== "Release") console.log("Not a release host: do not compare these timings.");
    console.log(allocationNote(allocations));
    const rule = "─".repeat(116);
    console.log(rule);
    console.log(
      "Case".padEnd(26) +
      "Per".padEnd(17) +
      "Rounds".padStart(7) +
      "Min us".padStart(9) +
      "Med us".padStart(9) +
      "Args us".padStart(9) +
      ALLOCATION_HEADER +
      "Args allocs".padStart(13) +
      "Checksum".padStart(11)
    );
    console.log(rule);
    for(const c of cases) {
      console.log(
        c.name.padEnd(26) +
        c.unit.padEnd(17) +
        String(c.samplesUs.length).padStart(7) +
        c.minUs.toFixed(2).padStart(9) +
        c.medianUs.toFixed(2).padStart(9) +
        c.argumentsUs.toFixed(2).padStart(9) +
        formatAllocations(c.allocation) +
        (c.argumentsAllocation ? c.argumentsAllocation.allocations.toFixed(2) : "-").padStart(13) +
        c.checksum.padStart(11)
      );
    }
    console.log(rule);

    if(jsonPath) {
      writeFileSync(resolve(jsonPath), `${JSON.stringify({ buildType, ...output, cases }, null, 2)}\n`, "utf8");
      console.log(`Raw results written to ${resolve(jsonPath)}`);
    }
    console.log(`Total time: ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);

    if(output.mismatches.length > 0) {
      console.error(`World states disagree:\n${output.mismatches.join("\n")}`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
