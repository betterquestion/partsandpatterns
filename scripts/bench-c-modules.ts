import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  compileCModulesShared,
  createCModulesPlugin,
  nativeSharedLibExtension,
  type CompiledCModule
} from "../packages/core/src/cli/c-esbuild.ts";
import { assertNativeHostBuilt } from "../packages/core/src/native/index.ts";

interface EsbuildLike {
  build(options: {
    entryPoints: string[],
    bundle: boolean,
    format: "iife",
    platform: "browser",
    target: string,
    outfile: string,
    absWorkingDir: string,
    alias: Record<string, string>,
    plugins: unknown[]
  }): Promise<unknown>
}

interface BenchMetrics {
  readonly runtime: "quickjs-ng",
  readonly entities: number,
  readonly warmupSteps: number,
  readonly steps: number,
  readonly dt: number,
  readonly jsTotalMs: number,
  readonly jsMsPerStep: number,
  readonly cTotalMs: number,
  readonly cMsPerStep: number,
  readonly speedup: number,
  readonly exactMatches: number,
  readonly maxAbsDiff: number,
  readonly firstMismatch: {
    readonly index: number,
    readonly js: number,
    readonly c: number
  } | null
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const ECS_ENTRY = resolve(REPO_ROOT, "packages/core/src/ecs/index.ts");
const PLATFORM_ENTRY = resolve(REPO_ROOT, "packages/core/src/platform/index.ts");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const ENTITY_COUNT = 25_000;
const WARMUP_STEPS = 10;
const BENCH_STEPS = 200;
const DT = 1 / 64;

const C_SOURCE = `#include <partsandpatterns.h>

PNP_EXPORT void integrate(PnpMutableFloat32View position, PnpFloat32View velocity, float dt) {
  if (position.length != velocity.length) {
    return;
  }
  for (uint32_t i = 0; i < position.length; i++) {
    position.data[i] += velocity.data[i] * dt;
  }
}
`;

const ENTRY_SOURCE = `import { Component, f32, mut, query, World } from "partsandpatterns/ecs";
import { integrate } from "./integrate.c";

const ENTITY_COUNT = ${ENTITY_COUNT};
const WARMUP_STEPS = ${WARMUP_STEPS};
const BENCH_STEPS = ${BENCH_STEPS};
const DT = ${DT};

const Position = Component.Struct("Position", { x: f32(0) });
const Velocity = Component.Struct("Velocity", { x: f32(0) });

function createPopulatedWorld(): World {
  const world = new World();
  for(let i = 0; i < ENTITY_COUNT; i++) {
    const px = ((i % 250) - 125) * 0.5;
    const vx = ((i % 17) - 8) * 0.25;
    world.spawn(Position({ x: px }), Velocity({ x: vx }));
  }
  return world;
}

function stepJs(q: ReturnType<World["query"]>): void {
  for(const [, { pos, vel }] of q) {
    pos.x = Math.fround(pos.x + Math.fround(vel.x * DT));
  }
}

function stepC(q: ReturnType<World["query"]>): void {
  for(const chunk of q.chunks()) {
    const pos = chunk.columns.pos;
    const vel = chunk.columns.vel;
    if(!pos || !vel) continue;
    integrate(pos.x, vel.x, DT);
  }
}

function readPositions(q: ReturnType<World["query"]>): Float32Array {
  const out = new Float32Array(ENTITY_COUNT);
  let offset = 0;
  for(const chunk of q.chunks()) {
    const pos = chunk.columns.pos;
    if(!pos) continue;
    out.set(pos.x, offset);
    offset += chunk.count;
  }
  return out;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

const descriptor = query({ pos: mut(Position), vel: Velocity });

// Warm up both paths on disposable worlds so timing starts from identical initial state.
const warmJsWorld = createPopulatedWorld();
const warmJsQuery = warmJsWorld.query(descriptor);
for(let s = 0; s < WARMUP_STEPS; s++) {
  stepJs(warmJsQuery);
}

const warmCWorld = createPopulatedWorld();
const warmCQuery = warmCWorld.query(descriptor);
for(let s = 0; s < WARMUP_STEPS; s++) {
  stepC(warmCQuery);
}

const jsWorld = createPopulatedWorld();
const jsQuery = jsWorld.query(descriptor);
const jsStart = nowMs();
for(let s = 0; s < BENCH_STEPS; s++) {
  stepJs(jsQuery);
}
const jsTotalMs = nowMs() - jsStart;

const cWorld = createPopulatedWorld();
const cQuery = cWorld.query(descriptor);
const cStart = nowMs();
for(let s = 0; s < BENCH_STEPS; s++) {
  stepC(cQuery);
}
const cTotalMs = nowMs() - cStart;

const jsPos = readPositions(jsQuery);
const cPos = readPositions(cQuery);
let exactMatches = 0;
let maxAbsDiff = 0;
let firstMismatch: { index: number, js: number, c: number } | null = null;
for(let i = 0; i < ENTITY_COUNT; i++) {
  const a = jsPos[i]!;
  const b = cPos[i]!;
  const diff = Math.abs(a - b);
  if(diff > maxAbsDiff) maxAbsDiff = diff;
  if(a === b) {
    exactMatches++;
  } else if(firstMismatch === null) {
    firstMismatch = { index: i, js: a, c: b };
  }
}

const result = {
  runtime: "quickjs-ng",
  entities: ENTITY_COUNT,
  warmupSteps: WARMUP_STEPS,
  steps: BENCH_STEPS,
  dt: DT,
  jsTotalMs,
  jsMsPerStep: jsTotalMs / BENCH_STEPS,
  cTotalMs,
  cMsPerStep: cTotalMs / BENCH_STEPS,
  speedup: cTotalMs > 0 ? jsTotalMs / cTotalMs : 0,
  exactMatches,
  maxAbsDiff,
  firstMismatch
};

console.log(JSON.stringify(result));
`;

async function main(): Promise<void> {
  const hostBin = assertNativeHostBuilt();
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-c-"));

  try {
    const cPath = join(workDir, "integrate.c");
    const entryPath = join(workDir, "entry.ts");
    const bundlePath = join(workDir, "bundle.js");
    const sharedLibPath = join(workDir, `integrate${nativeSharedLibExtension()}`);

    writeFileSync(cPath, C_SOURCE, "utf8");
    writeFileSync(entryPath, ENTRY_SOURCE, "utf8");

    const modules: CompiledCModule[] = [];
    await esbuild({
      entryPoints: [entryPath],
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2022",
      outfile: bundlePath,
      absWorkingDir: workDir,
      alias: {
        "partsandpatterns/ecs": ECS_ENTRY,
        "partsandpatterns/platform": PLATFORM_ENTRY
      },
      plugins: [
        createCModulesPlugin({
          rootDir: workDir,
          onModule: mod => {
            modules.push(mod);
          }
        })
      ]
    });

    if(modules.length !== 1) {
      throw new Error(`Expected 1 compiled C module, got ${modules.length}`);
    }

    compileCModulesShared(modules, sharedLibPath);

    const run = spawnSync(
      hostBin,
      ["--c-module", sharedLibPath, "--run", bundlePath],
      { encoding: "utf8" }
    );

    if(run.status !== 0) {
      throw new Error(
        `Native host failed (exit ${run.status ?? "unknown"}):\n${run.stderr}\n${run.stdout}`
      );
    }

    const lines = run.stdout.trim().split("\n");
    const lastLine = lines[lines.length - 1];
    if(!lastLine) {
      throw new Error(`Expected JSON benchmark output from QuickJS host, got:\n${run.stdout}`);
    }

    const metrics = JSON.parse(lastLine) as BenchMetrics;
    console.log(JSON.stringify(metrics, null, 2));

    if(metrics.exactMatches !== metrics.entities) {
      throw new Error(
        `Final positions diverged: ${metrics.exactMatches}/${metrics.entities} exact matches ` +
        `(maxAbsDiff=${metrics.maxAbsDiff}, firstMismatch=${JSON.stringify(metrics.firstMismatch)})`
      );
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
