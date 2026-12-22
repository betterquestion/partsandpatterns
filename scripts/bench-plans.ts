import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
    alias: Record<string, string>
  }): Promise<unknown>
}

interface TimingSummary {
  readonly mean: number,
  readonly median: number,
  readonly p95: number,
  readonly min: number,
  readonly max: number
}

interface ScenarioMetrics {
  readonly name: string,
  readonly description: string,
  readonly staticEntities: number,
  readonly churnBatch: number,
  readonly churnInterval: number,
  readonly warmupFrames: number,
  readonly measuredFrames: number,
  readonly churnFrames: number,
  readonly steadyFrames: number,
  readonly transformCalls: number,
  readonly visibilityCalls: number,
  readonly transformMs: TimingSummary,
  readonly visibilityMs: TimingSummary,
  readonly totalFrameMs: TimingSummary,
  readonly churnTransformMs: TimingSummary,
  readonly churnVisibilityMs: TimingSummary,
  readonly churnFrameMs: TimingSummary,
  readonly steadyTransformMs: TimingSummary,
  readonly steadyVisibilityMs: TimingSummary,
  readonly steadyFrameMs: TimingSummary
}

interface PlanBenchReport {
  readonly runtime: string,
  readonly sdlVersion: string | null,
  readonly nativeHooks: {
    readonly propagateTransforms: boolean,
    readonly propagateVisibility: boolean,
    readonly nowMs: boolean
  },
  readonly staticEntities: number,
  readonly churnBatch: number,
  readonly churnInterval: number,
  readonly warmupFrames: number,
  readonly measuredFrames: number,
  readonly scenarios: readonly ScenarioMetrics[]
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const DEFAULT_STATIC_ENTITIES = 3700;
const DEFAULT_CHURN_BATCH = 40;
const DEFAULT_CHURN_INTERVAL = 12;
const DEFAULT_WARMUP_FRAMES = 12;
const DEFAULT_MEASURED_FRAMES = 120;

function parsePositiveIntFlag(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if(idx === -1 || idx + 1 >= process.argv.length) return fallback;
  const parsed = Number(process.argv[idx + 1]);
  if(!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid value for ${flag}: ${process.argv[idx + 1]}`);
  }
  return parsed;
}

const STATIC_ENTITIES = parsePositiveIntFlag("--static", DEFAULT_STATIC_ENTITIES);
const CHURN_BATCH = parsePositiveIntFlag("--batch", DEFAULT_CHURN_BATCH);
const CHURN_INTERVAL = parsePositiveIntFlag("--interval", DEFAULT_CHURN_INTERVAL);
const WARMUP_FRAMES = parsePositiveIntFlag("--warmup", DEFAULT_WARMUP_FRAMES);
const MEASURED_FRAMES = parsePositiveIntFlag("--frames", DEFAULT_MEASURED_FRAMES);

const ALIASES: Record<string, string> = {
  "partsandpatterns/app": resolve(REPO_ROOT, "packages/core/src/app/index.ts"),
  "partsandpatterns/app/schedule": resolve(REPO_ROOT, "packages/core/src/app/schedule.ts"),
  "partsandpatterns/assets": resolve(REPO_ROOT, "packages/core/src/assets/index.ts"),
  "partsandpatterns/ecs": resolve(REPO_ROOT, "packages/core/src/ecs/index.ts"),
  "partsandpatterns/platform": resolve(REPO_ROOT, "packages/core/src/platform/index.ts"),
  "partsandpatterns/render": resolve(REPO_ROOT, "packages/core/src/render/index.ts"),
  "partsandpatterns/transform": resolve(REPO_ROOT, "packages/core/src/transform/index.ts")
};

const ENTRY_SOURCE = `import { createGame, system, type FrameObserver } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { Component, type Entity } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import {
  HeadlessRenderBackend,
  RenderBackendResource,
  RenderFeature,
  Visibility
} from "partsandpatterns/render";
import { ChildOf, Transform, TransformFeature } from "partsandpatterns/transform";

const STATIC_ENTITIES = ${STATIC_ENTITIES};
const CHURN_BATCH = ${CHURN_BATCH};
const CHURN_INTERVAL = ${CHURN_INTERVAL};
const WARMUP_FRAMES = ${WARMUP_FRAMES};
const MEASURED_FRAMES = ${MEASURED_FRAMES};
const DT = 1 / 60;

const StaticTag = Component.Tag("Static");
const EphemeralTag = Component.Tag("Ephemeral");
const HiddenRootTag = Component.Tag("HiddenRoot");

function nowMs(): number {
  const host = getNativeHostGlobal();
  if(host?.nowMs) return host.nowMs();
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function summarize(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  let sum = 0;
  for(let i = 0; i < n; i++) sum += sorted[i]!;
  const mean = n > 0 ? sum / n : 0;
  const mid = Math.floor(n / 2);
  const median = n === 0 ? 0 : n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) * 0.5;
  const p95Idx = n === 0 ? 0 : Math.min(n - 1, Math.ceil(n * 0.95) - 1);
  return {
    mean,
    median,
    p95: n > 0 ? sorted[p95Idx]! : 0,
    min: n > 0 ? sorted[0]! : 0,
    max: n > 0 ? sorted[n - 1]! : 0
  };
}

interface ScenarioConfig {
  readonly name: string,
  readonly description: string,
  readonly mode: "flat" | "mixed" | "hierarchy"
}

const SCENARIOS: readonly ScenarioConfig[] = [
  {
    name: "flat_churn",
    description: "Static unparented entities, spawn/despawn flat entities every N frames",
    mode: "flat"
  },
  {
    name: "mixed_churn",
    description: "Mostly flat static entities + 200-entity hierarchy, spawn/despawn flat entities",
    mode: "mixed"
  },
  {
    name: "hierarchy_churn",
    description: "Static entities arranged in 4-level hierarchies (with transform-less groups), spawn/despawn subtrees",
    mode: "hierarchy"
  }
];

function runScenario(config: ScenarioConfig) {
  const host = getNativeHostGlobal();
  const origTransform = host?.propagateTransforms;
  const origVisibility = host?.propagateVisibility;
  let transformCalls = 0;
  let visibilityCalls = 0;
  if(host && origTransform) {
    Object.assign(host, {
      propagateTransforms(...args: Parameters<typeof origTransform>) {
        transformCalls++;
        return origTransform(...args);
      }
    });
  }
  if(host && origVisibility) {
    Object.assign(host, {
      propagateVisibility(...args: Parameters<typeof origVisibility>) {
        visibilityCalls++;
        return origVisibility(...args);
      }
    });
  }

  let visMs = 0;
  let tfMs = 0;
  const observer: FrameObserver = {
    beginFrame() {
      visMs = 0;
      tfMs = 0;
    },
    now: nowMs,
    record(kind, name, start) {
      if(kind !== "system") return;
      const dur = nowMs() - start;
      if(name === "RenderFeature::visibility") visMs += dur;
      else if(name === "TransformFeature::propagate") tfMs += dur;
    },
    endFrame() {}
  };

  const game = createGame({ mode: "release", warnWriteAmbiguities: false });
  game.insertResource(RenderBackendResource, new HeadlessRenderBackend());
  game.use(AssetFeature).use(TransformFeature).use(RenderFeature);
  game.setFrameObserver(observer);

  const world = game.world;
  const ephemeral: Entity[] = [];
  let frameIndex = 0;

  function populateStatic() {
    if(config.mode === "flat") {
      for(let i = 0; i < STATIC_ENTITIES; i++) {
        world.spawn(StaticTag, Transform.fromXYZ(i % 100, Math.floor(i / 100), 0), Visibility());
      }
      return;
    }

    if(config.mode === "mixed") {
      const hierarchyCount = Math.min(200, STATIC_ENTITIES);
      const flatCount = STATIC_ENTITIES - hierarchyCount;
      for(let i = 0; i < flatCount; i++) {
        world.spawn(StaticTag, Transform.fromXYZ(i % 100, Math.floor(i / 100), 0), Visibility());
      }
      const groups = Math.max(1, Math.floor(hierarchyCount / 4));
      let created = 0;
      for(let g = 0; g < groups && created < hierarchyCount; g++) {
        const root = world.spawn(StaticTag, Transform.fromXYZ(g * 3, 0, 0), Visibility({ mode: g % 5 === 0 ? "hidden" : "inherited" }));
        created++;
        if(created >= hierarchyCount) break;
        // Intermediate entity without Transform or Visibility
        const mid = world.spawn(ChildOf(root));
        created++;
        if(created >= hierarchyCount) break;
        const child = world.spawn(StaticTag, ChildOf(mid), Transform.fromXYZ(1, 0, 0), Visibility());
        created++;
        if(created >= hierarchyCount) break;
        world.spawn(StaticTag, ChildOf(child), Transform.fromXYZ(0, 1, 0), Visibility());
        created++;
      }
      return;
    }

    // Full hierarchy mode: 4-entity chains (root -> transform/vis-less mid -> child -> leaf)
    const groups = Math.max(1, Math.floor(STATIC_ENTITIES / 4));
    let created = 0;
    for(let g = 0; g < groups && created < STATIC_ENTITIES; g++) {
      const root = world.spawn(
        StaticTag,
        g % 7 === 0 ? HiddenRootTag : StaticTag,
        Transform.fromXYZ(g % 64, Math.floor(g / 64), 0),
        Visibility({ mode: g % 7 === 0 ? "hidden" : "inherited" })
      );
      created++;
      if(created >= STATIC_ENTITIES) break;
      const mid = world.spawn(ChildOf(root));
      created++;
      if(created >= STATIC_ENTITIES) break;
      const child = world.spawn(StaticTag, ChildOf(mid), Transform.fromXYZ(1, 0, 0), Visibility());
      created++;
      if(created >= STATIC_ENTITIES) break;
      world.spawn(StaticTag, ChildOf(child), Transform.fromXYZ(0, 1, 0), Visibility());
      created++;
    }
  }

  function churnEntities() {
    while(ephemeral.length > 0) {
      const e = ephemeral.pop()!;
      if(world.alive(e)) world.despawn(e);
    }
    if(config.mode === "hierarchy") {
      // Spawn CHURN_BATCH entities in 4-entity subtrees (despawning root cascades all 4)
      const subtrees = Math.max(1, Math.floor(CHURN_BATCH / 4));
      for(let i = 0; i < subtrees; i++) {
        const root = world.spawn(EphemeralTag, Transform.fromXYZ(i, -10, 0), Visibility());
        const mid = world.spawn(ChildOf(root));
        const child = world.spawn(EphemeralTag, ChildOf(mid), Transform.fromXYZ(0.5, 0, 0), Visibility());
        world.spawn(EphemeralTag, ChildOf(child), Transform.fromXYZ(0, 0.5, 0), Visibility());
        ephemeral.push(root);
      }
    } else {
      for(let i = 0; i < CHURN_BATCH; i++) {
        ephemeral.push(world.spawn(EphemeralTag, Transform.fromXYZ(i, -10, 0), Visibility()));
      }
    }
  }

  let didChurnThisFrame = false;
  game.addSystem(
    Schedule.Update,
    system({}, () => {
      didChurnThisFrame = frameIndex % CHURN_INTERVAL === 0;
      if(didChurnThisFrame) churnEntities();
    }).named("Bench::churn")
  );

  populateStatic();
  game.start();

  for(let f = 0; f < WARMUP_FRAMES; f++) {
    frameIndex++;
    game.frame(DT);
  }

  transformCalls = 0;
  visibilityCalls = 0;

  const totalFrameSamples: number[] = [];
  const transformSamples: number[] = [];
  const visibilitySamples: number[] = [];
  const churnFrameSamples: number[] = [];
  const churnTransformSamples: number[] = [];
  const churnVisibilitySamples: number[] = [];
  const steadyFrameSamples: number[] = [];
  const steadyTransformSamples: number[] = [];
  const steadyVisibilitySamples: number[] = [];

  for(let f = 0; f < MEASURED_FRAMES; f++) {
    frameIndex++;
    const start = nowMs();
    game.frame(DT);
    const frameMs = nowMs() - start;

    totalFrameSamples.push(frameMs);
    transformSamples.push(tfMs);
    visibilitySamples.push(visMs);
    if(didChurnThisFrame) {
      churnFrameSamples.push(frameMs);
      churnTransformSamples.push(tfMs);
      churnVisibilitySamples.push(visMs);
    } else {
      steadyFrameSamples.push(frameMs);
      steadyTransformSamples.push(tfMs);
      steadyVisibilitySamples.push(visMs);
    }
  }

  game.destroy();
  if(host) {
    Object.assign(host, {
      propagateTransforms: origTransform,
      propagateVisibility: origVisibility
    });
  }

  const result = {
    name: config.name,
    description: config.description,
    staticEntities: STATIC_ENTITIES,
    churnBatch: CHURN_BATCH,
    churnInterval: CHURN_INTERVAL,
    warmupFrames: WARMUP_FRAMES,
    measuredFrames: MEASURED_FRAMES,
    churnFrames: churnFrameSamples.length,
    steadyFrames: steadyFrameSamples.length,
    transformCalls,
    visibilityCalls,
    transformMs: summarize(transformSamples),
    visibilityMs: summarize(visibilitySamples),
    totalFrameMs: summarize(totalFrameSamples),
    churnTransformMs: summarize(churnTransformSamples),
    churnVisibilityMs: summarize(churnVisibilitySamples),
    churnFrameMs: summarize(churnFrameSamples),
    steadyTransformMs: summarize(steadyTransformSamples),
    steadyVisibilityMs: summarize(steadyVisibilitySamples),
    steadyFrameMs: summarize(steadyFrameSamples)
  };
  console.error(
    "[bench-plans] " + config.name +
    " churn(tf=" + result.churnTransformMs.mean.toFixed(2) + "ms" +
    " vis=" + result.churnVisibilityMs.mean.toFixed(2) + "ms" +
    " frame=" + result.churnFrameMs.mean.toFixed(2) + "ms)" +
    " steady(tf=" + result.steadyTransformMs.mean.toFixed(2) + "ms" +
    " vis=" + result.steadyVisibilityMs.mean.toFixed(2) + "ms)"
  );
  return result;
}

const host = getNativeHostGlobal();
const scenarios = SCENARIOS.map(runScenario);

const report = {
  runtime: host?.jsRuntime ?? "unknown",
  sdlVersion: host?.sdlVersion ?? null,
  nativeHooks: {
    propagateTransforms: typeof host?.propagateTransforms === "function",
    propagateVisibility: typeof host?.propagateVisibility === "function",
    nowMs: typeof host?.nowMs === "function"
  },
  staticEntities: STATIC_ENTITIES,
  churnBatch: CHURN_BATCH,
  churnInterval: CHURN_INTERVAL,
  warmupFrames: WARMUP_FRAMES,
  measuredFrames: MEASURED_FRAMES,
  scenarios
};

console.log(JSON.stringify(report));
`;

function formatMs(ms: number): string {
  return ms.toFixed(2);
}

function padLeft(value: string, width: number): string {
  return value.length >= width ? value : " ".repeat(width - value.length) + value;
}

function padRight(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

function printTable(report: PlanBenchReport): void {
  const header = [
    padRight("Scenario", 16),
    padLeft("ChurnTF", 9),
    padLeft("ChurnVis", 9),
    padLeft("ChurnFrm", 9),
    padLeft("ChurnP95", 9),
    padLeft("SteadyTF", 9),
    padLeft("SteadyVis", 9),
    padLeft("AllMean", 9),
    padLeft("AllMax", 9)
  ].join(" | ");
  const sep = "-".repeat(header.length);
  console.log(
    `Plan Benchmark (${report.runtime}, SDL ${report.sdlVersion ?? "n/a"}, ` +
    `static=${report.staticEntities}, batch=${report.churnBatch}, every=${report.churnInterval}f, ` +
    `warmup=${report.warmupFrames}, frames=${report.measuredFrames})`
  );
  console.log(
    `Native hooks: propagateTransforms=${report.nativeHooks.propagateTransforms}, ` +
    `propagateVisibility=${report.nativeHooks.propagateVisibility}, nowMs=${report.nativeHooks.nowMs}`
  );
  console.log(sep);
  console.log(header);
  console.log(sep);
  for(const s of report.scenarios) {
    console.log([
      padRight(s.name, 16),
      padLeft(formatMs(s.churnTransformMs.mean), 9),
      padLeft(formatMs(s.churnVisibilityMs.mean), 9),
      padLeft(formatMs(s.churnFrameMs.mean), 9),
      padLeft(formatMs(s.churnFrameMs.p95), 9),
      padLeft(formatMs(s.steadyTransformMs.mean), 9),
      padLeft(formatMs(s.steadyVisibilityMs.mean), 9),
      padLeft(formatMs(s.totalFrameMs.mean), 9),
      padLeft(formatMs(s.totalFrameMs.max), 9)
    ].join(" | "));
  }
  console.log(sep);
  console.log("");
}

async function main(): Promise<void> {
  const hostBin = assertNativeHostBuilt();
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-plans-"));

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
      alias: ALIASES
    });

    const run = spawnSync(hostBin, ["--run", bundlePath], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024
    });

    if(run.stderr) {
      process.stderr.write(run.stderr);
    }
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

    const report = JSON.parse(lastLine) as PlanBenchReport;
    printTable(report);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
