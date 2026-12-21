import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertNativeHostBuilt } from "partsandpatterns/native";

interface BenchResult {
  readonly name: string,
  readonly entities: number,
  readonly archetypes: number,
  readonly iterations: number,
  readonly minMs: number,
  readonly medianMs: number,
  readonly meanMs: number,
  readonly checksum: number
}

const script = `
import { createGame, system, Update } from "partsandpatterns/app";
import { changed, Component, f32, mut, query, vec3 } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";

const ENTITY_COUNT = 25000;
const ARCHETYPE_COUNT = 32;
const WARMUP = 3;
const RUNS = 15;

const Velocity = Component.Struct("Velocity", { y: f32(0) });
const Position = Component.Struct("Position", { y: f32(0) });
const VecPos = Component.Struct("VecPos", { p: vec3(0, 0, 0) });
const VecVel = Component.Struct("VecVel", { v: vec3(1, 2, 3) });

const ExtraTags = [];
for(let i = 0; i < ARCHETYPE_COUNT; i++) {
  ExtraTags.push(Component.Tag("BenchTag" + i));
}

const nativeNow = getNativeHostGlobal()?.nowMs;
function nowMs() {
  return nativeNow ? nativeNow() : performance.now();
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    minMs: Number(sorted[0].toFixed(3)),
    medianMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(3)),
    meanMs: Number((sum / sorted.length).toFixed(3))
  };
}

function benchSystem(name, entities, archetypes, setup, makeSys, verify) {
  let lastElapsed = 0;
  const game = createGame({ mode: "release" });
  setup(game.world);

  const inner = makeSys();
  const timed = system(inner.params, (ctx) => {
    const t0 = nowMs();
    inner.run(ctx);
    lastElapsed = nowMs() - t0;
  });

  game.addSystem(Update, timed);
  game.start();
  for(let i = 0; i < WARMUP; i++) game.frame(1 / 60);

  const samples = [];
  for(let i = 0; i < RUNS; i++) {
    game.frame(1 / 60);
    samples.push(lastElapsed);
  }

  const checksum = verify(game.world, WARMUP + RUNS);
  return {
    name,
    entities,
    archetypes,
    iterations: RUNS,
    ...stats(samples),
    checksum
  };
}

const results = [];

// 1. Single archetype: count rows
let sinkCount = 0;
results.push(benchSystem(
  "single_arch_count",
  ENTITY_COUNT,
  1,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) world.spawn(Velocity({ y: 0 }));
  },
  () => system({ bodies: query({ velocity: Velocity }) }, ({ bodies }) => {
    let c = 0;
    for(const _ of bodies) c++;
    sinkCount = c;
  }),
  () => sinkCount
));

// 2. Single archetype: count + read entity
let sinkEntitySum = 0;
results.push(benchSystem(
  "single_arch_entity",
  ENTITY_COUNT,
  1,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) world.spawn(Velocity({ y: 0 }));
  },
  () => system({ bodies: query({ velocity: Velocity }) }, ({ bodies }) => {
    let sum = 0;
    for(const row of bodies) sum += row.$entity;
    sinkEntitySum = sum;
  }),
  () => sinkEntitySum
));

// 3. Single archetype: mutate scalar (issue #143 exact workload)
results.push(benchSystem(
  "single_arch_mutate_scalar",
  ENTITY_COUNT,
  1,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) world.spawn(Velocity({ y: 0 }));
  },
  () => system({ bodies: query({ velocity: mut(Velocity) }) }, ({ bodies }) => {
    for(const row of bodies) row.velocity.y += 10;
  }),
  (world, totalRuns) => {
    const q = world.query(query({ velocity: Velocity }));
    let sum = 0;
    let count = 0;
    const expected = totalRuns * 10;
    for(const row of q) {
      if(row.velocity.y !== expected) throw new Error("Mismatch: " + row.velocity.y + " !== " + expected);
      sum += row.velocity.y;
      count++;
    }
    if(count !== ENTITY_COUNT) throw new Error("Count mismatch");
    return sum;
  }
));

// 4. Single archetype: read + mutate 2 scalar components
results.push(benchSystem(
  "single_arch_2comp_scalar",
  ENTITY_COUNT,
  1,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) world.spawn(Position({ y: 0 }), Velocity({ y: 2 }));
  },
  () => system({ bodies: query({ pos: mut(Position), vel: Velocity }) }, ({ bodies }) => {
    for(const row of bodies) row.pos.y += row.vel.y * 0.5;
  }),
  (world, totalRuns) => {
    const q = world.query(query({ pos: Position }));
    let sum = 0;
    const expected = totalRuns * 1;
    for(const row of q) {
      if(row.pos.y !== expected) throw new Error("Mismatch: " + row.pos.y + " !== " + expected);
      sum += row.pos.y;
    }
    return sum;
  }
));

// 5. Single archetype: composite vec3 read + mutate
results.push(benchSystem(
  "single_arch_vec3_mutate",
  ENTITY_COUNT,
  1,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) world.spawn(VecPos(), VecVel());
  },
  () => system({ bodies: query({ pos: mut(VecPos), vel: VecVel }) }, ({ bodies }) => {
    for(const row of bodies) {
      row.pos.p.x += row.vel.v.x;
      row.pos.p.y += row.vel.v.y;
      row.pos.p.z += row.vel.v.z;
    }
  }),
  (world, totalRuns) => {
    const q = world.query(query({ pos: VecPos }));
    let sum = 0;
    for(const row of q) {
      if(row.pos.p.y !== totalRuns * 2) throw new Error("Mismatch: " + row.pos.p.y);
      sum += row.pos.p.y;
    }
    return sum;
  }
));

// 6. Many archetypes (32): count rows
results.push(benchSystem(
  "many_arch_count",
  ENTITY_COUNT,
  ARCHETYPE_COUNT,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) {
      world.spawn(Velocity({ y: 0 }), ExtraTags[i % ARCHETYPE_COUNT]);
    }
  },
  () => system({ bodies: query({ velocity: Velocity }) }, ({ bodies }) => {
    let c = 0;
    for(const _ of bodies) c++;
    sinkCount = c;
  }),
  () => sinkCount
));

// 7. Many archetypes (32): mutate scalar
results.push(benchSystem(
  "many_arch_mutate_scalar",
  ENTITY_COUNT,
  ARCHETYPE_COUNT,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) {
      world.spawn(Velocity({ y: 0 }), ExtraTags[i % ARCHETYPE_COUNT]);
    }
  },
  () => system({ bodies: query({ velocity: mut(Velocity) }) }, ({ bodies }) => {
    for(const row of bodies) row.velocity.y += 10;
  }),
  (world, totalRuns) => {
    const q = world.query(query({ velocity: Velocity }));
    let sum = 0;
    const expected = totalRuns * 10;
    for(const row of q) {
      if(row.velocity.y !== expected) throw new Error("Mismatch: " + row.velocity.y + " !== " + expected);
      sum += row.velocity.y;
    }
    return sum;
  }
));

// 8. Single archetype: changed() filter (steady-state idle = 0 changed)
results.push(benchSystem(
  "single_arch_changed_idle",
  ENTITY_COUNT,
  1,
  (world) => {
    for(let i = 0; i < ENTITY_COUNT; i++) world.spawn(Velocity({ y: 0 }));
  },
  () => system({ bodies: query({ velocity: Velocity }).where(changed(Velocity)) }, ({ bodies }) => {
    let c = 0;
    for(const _ of bodies) c++;
    sinkCount = c;
  }),
  () => sinkCount
));

console.log(JSON.stringify(results));
`;

const hostBin = assertNativeHostBuilt();
const workDir = mkdtempSync(join(import.meta.dir, ".tmp-bench-ecs-"));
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

  const res = spawnSync(hostBin, ["--run", bundleJs], { encoding: "utf8" });
  if(res.status !== 0) {
    throw new Error(`Native host failed (${res.status}): ${res.stderr}\n${res.stdout}`);
  }

  const lines = res.stdout.trim().split("\n");
  const results = JSON.parse(lines[lines.length - 1]!) as BenchResult[];
  console.log("\nECS Query Benchmark (Embedded QuickJS):");
  console.log("─".repeat(86));
  console.log(
    "Workload".padEnd(28) +
    "Entities".padStart(10) +
    "Archs".padStart(7) +
    "Min ms".padStart(11) +
    "Med ms".padStart(11) +
    "Mean ms".padStart(11)
  );
  console.log("─".repeat(86));
  for(const r of results) {
    console.log(
      r.name.padEnd(28) +
      String(r.entities).padStart(10) +
      String(r.archetypes).padStart(7) +
      r.minMs.toFixed(3).padStart(11) +
      r.medianMs.toFixed(3).padStart(11) +
      r.meanMs.toFixed(3).padStart(11)
    );
  }
  console.log("─".repeat(86));
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
