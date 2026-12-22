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
  readonly totalSprites: number,
  readonly textureCount: number,
  readonly layerCount: number,
  readonly cameraLayersMask: number,
  readonly cameraZoom: number,
  readonly moving: boolean,
  readonly inFrustumEstimate: number,
  readonly submittedSprites: number,
  readonly jsToNativeDrawCalls: number,
  readonly drawMeshCalls: number,
  readonly drawSpritesCalls: number,
  readonly mergedGpuDraws: number,
  readonly savedDraws: number,
  readonly renderStatsDrawCalls: number,
  readonly triangles: number,
  readonly transformUpdatedCount: number,
  readonly totalFrameMs: TimingSummary,
  readonly updateMs: TimingSummary,
  readonly visibilityMs: TimingSummary,
  readonly transformMs: TimingSummary,
  readonly renderTotalMs: TimingSummary,
  readonly renderExtractCullSortMs: TimingSummary,
  readonly renderSubmitMs: TimingSummary
}

interface SpriteBenchReport {
  readonly runtime: string,
  readonly sdlVersion: string | null,
  readonly nativeHooks: {
    readonly propagateTransforms: boolean,
    readonly propagateVisibility: boolean,
    readonly extractMeshes: boolean,
    readonly nowMs: boolean
  },
  readonly viewport: { readonly width: number, readonly height: number },
  readonly gridSize: number,
  readonly totalSprites: number,
  readonly warmupFrames: number,
  readonly measuredFrames: number,
  readonly dt: number,
  readonly scenarios: readonly ScenarioMetrics[]
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const GRID_SIZE = 100;
const TOTAL_SPRITES = GRID_SIZE * GRID_SIZE;
const DEFAULT_WARMUP_FRAMES = 3;
const DEFAULT_MEASURED_FRAMES = 10;
const VIEWPORT_WIDTH = 1000;
const VIEWPORT_HEIGHT = 1000;
const DT = 1 / 60;

function parsePositiveIntFlag(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if(idx === -1 || idx + 1 >= process.argv.length) return fallback;
  const parsed = Number(process.argv[idx + 1]);
  if(!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid value for ${flag}: ${process.argv[idx + 1]}`);
  }
  return parsed;
}

const WARMUP_FRAMES = parsePositiveIntFlag("--warmup", DEFAULT_WARMUP_FRAMES);
const MEASURED_FRAMES = parsePositiveIntFlag("--frames", DEFAULT_MEASURED_FRAMES);
if(MEASURED_FRAMES === 0) {
  throw new Error("--frames must be at least 1");
}

const ALIASES: Record<string, string> = {
  "partsandpatterns/app": resolve(REPO_ROOT, "packages/core/src/app/index.ts"),
  "partsandpatterns/app/schedule": resolve(REPO_ROOT, "packages/core/src/app/schedule.ts"),
  "partsandpatterns/assets": resolve(REPO_ROOT, "packages/core/src/assets/index.ts"),
  "partsandpatterns/diagnostics": resolve(REPO_ROOT, "packages/core/src/diagnostics/index.ts"),
  "partsandpatterns/ecs": resolve(REPO_ROOT, "packages/core/src/ecs/index.ts"),
  "partsandpatterns/platform": resolve(REPO_ROOT, "packages/core/src/platform/index.ts"),
  "partsandpatterns/render": resolve(REPO_ROOT, "packages/core/src/render/index.ts"),
  "partsandpatterns/transform": resolve(REPO_ROOT, "packages/core/src/transform/index.ts")
};

const ENTRY_SOURCE = `import { createGame, system, type FrameObserver } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import { Commands, mut, query, type Handle } from "partsandpatterns/ecs";
import {
  createHeadlessPlatform,
  getNativeHostGlobal,
  PlatformResource,
  type NativeHostGpuBinding
} from "partsandpatterns/platform";
import {
  Camera2D,
  NativeGpuRenderBackend,
  ParticleEmitter,
  RenderBackendResource,
  RenderFeature,
  RenderLayers,
  RenderStats,
  Sprite,
  Texture,
  type TextureData
} from "partsandpatterns/render";
import { Transform, TransformFeature, TransformStats } from "partsandpatterns/transform";

const GRID_SIZE = ${GRID_SIZE};
const TOTAL_SPRITES = ${TOTAL_SPRITES};
const WARMUP_FRAMES = ${WARMUP_FRAMES};
const MEASURED_FRAMES = ${MEASURED_FRAMES};
const VIEWPORT_WIDTH = ${VIEWPORT_WIDTH};
const VIEWPORT_HEIGHT = ${VIEWPORT_HEIGHT};
const DT = ${DT};
const CAMERA_CENTER_X = (GRID_SIZE - 1) * 0.5;
const CAMERA_CENTER_Y = (GRID_SIZE - 1) * 0.5;
// With a 1000x1000 ortho viewport:
// - zoom 9.5 => visible span ~105.26x105.26 (contains all 100x100 sprites including edge half-extents)
// - zoom 100 => visible span 10x10 (contains ~100 sprites centered at [49.5, 49.5])
const FULL_ZOOM = 9.5;
const PARTIAL_ZOOM = 100;

interface ScenarioConfig {
  readonly name: string,
  readonly description: string,
  readonly zoom: number,
  readonly moving: boolean,
  readonly textureCount: number,
  readonly layerCount: number,
  readonly cameraLayersMask: number,
  readonly withParticles?: boolean
}

const SCENARIOS: readonly ScenarioConfig[] = [
  {
    name: "full_grid_static",
    description: "100x100 ortho view, static transforms, 1 texture",
    zoom: FULL_ZOOM,
    moving: false,
    textureCount: 1,
    layerCount: 1,
    cameraLayersMask: 1
  },
  {
    name: "partial_cam_static",
    description: "~10x10 ortho view, static transforms, 1 texture",
    zoom: PARTIAL_ZOOM,
    moving: false,
    textureCount: 1,
    layerCount: 1,
    cameraLayersMask: 1
  },
  {
    name: "full_grid_moving",
    description: "100x100 ortho view, moving transforms, 1 texture",
    zoom: FULL_ZOOM,
    moving: true,
    textureCount: 1,
    layerCount: 1,
    cameraLayersMask: 1
  },
  {
    name: "partial_cam_moving",
    description: "~10x10 ortho view, moving transforms, 1 texture",
    zoom: PARTIAL_ZOOM,
    moving: true,
    textureCount: 1,
    layerCount: 1,
    cameraLayersMask: 1
  },
  {
    name: "varied_textures_layers",
    description: "~10x10 ortho view, 8 textures, 4 RenderLayers (cam sees 2)",
    zoom: PARTIAL_ZOOM,
    moving: false,
    textureCount: 8,
    layerCount: 4,
    cameraLayersMask: 0b0011
  },
  {
    name: "full_grid_particles",
    description: "100x100 ortho view, static transforms, 1 texture, 1 active ParticleEmitter",
    zoom: FULL_ZOOM,
    moving: false,
    textureCount: 1,
    layerCount: 1,
    cameraLayersMask: 1,
    withParticles: true
  }
];

function nowMs(): number {
  const host = getNativeHostGlobal();
  if(host?.nowMs) return host.nowMs();
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

interface DrawFrameCounters {
  drawMeshCalls: number,
  drawSpritesCalls: number,
  mergedGpuDraws: number,
  savedDraws: number,
  gizmoCalls: number,
  uiCalls: number
}

/**
 * Headless NativeHostGpuBinding wrapper matching gpu_renderer.c's instance_run()
 * adjacent draw merging rules so NativeGpuRenderBackend executes its full submit() path.
 */
function createInstrumentedGpu(): {
  readonly binding: NativeHostGpuBinding,
  readonly counters: DrawFrameCounters
} {
  const counters: DrawFrameCounters = {
    drawMeshCalls: 0,
    drawSpritesCalls: 0,
    mergedGpuDraws: 0,
    savedDraws: 0,
    gizmoCalls: 0,
    uiCalls: 0
  };

  let hasPrev = false;
  let prevMeshId = 0;
  let prevTexId = 0;
  let prevFlags = 0;
  let prevCastShadows = false;
  const prevMaterial = new Float32Array(24);
  const prevWords = new Uint32Array(prevMaterial.buffer);
  let cachedMatBuf: ArrayBufferLike | null = null;
  let cachedMatOffset = -1;
  let cachedMatLen = -1;
  let cachedMatWords = prevWords;

  function getMatWords(material: Float32Array): Uint32Array {
    const len = Math.min(24, material.length);
    if(
      cachedMatBuf !== material.buffer ||
      cachedMatOffset !== material.byteOffset ||
      cachedMatLen !== len
    ) {
      cachedMatBuf = material.buffer;
      cachedMatOffset = material.byteOffset;
      cachedMatLen = len;
      cachedMatWords = new Uint32Array(material.buffer, material.byteOffset, len);
    }
    return cachedMatWords;
  }

  function resetRunState(): void {
    hasPrev = false;
  }

  function snapshotMaterial(material: Float32Array): void {
    const matWords = getMatWords(material);
    for(let i = 4; i <= 11; i++) {
      prevMaterial[i] = material[i] ?? 0;
    }
    for(let i = 16; i <= 18; i++) {
      prevMaterial[i] = material[i] ?? 0;
    }
    for(let i = 20; i <= 23; i++) {
      prevWords[i] = i < matWords.length ? (matWords[i] ?? 0) : 0;
    }
  }

  function matchesPreviousRun(
    meshId: number,
    texId: number,
    drawFlags: number,
    castShadows: boolean,
    material: Float32Array
  ): boolean {
    if(!hasPrev) return false;
    if(
      prevMeshId !== meshId ||
      prevTexId !== texId ||
      prevFlags !== drawFlags ||
      prevCastShadows !== castShadows
    ) {
      return false;
    }
    for(let i = 4; i <= 11; i++) {
      if(prevMaterial[i] !== (material[i] ?? 0)) return false;
    }
    for(let i = 16; i <= 18; i++) {
      if(prevMaterial[i] !== (material[i] ?? 0)) return false;
    }
    const matWords = getMatWords(material);
    for(let i = 20; i <= 23; i++) {
      if(prevWords[i] !== (i < matWords.length ? (matWords[i] ?? 0) : 0)) return false;
    }
    return true;
  }

  const binding: NativeHostGpuBinding = {
    isAvailable(): boolean {
      return true;
    },
    uploadMesh(): boolean {
      return true;
    },
    uploadTexture(): boolean {
      return true;
    },
    deleteMesh(): boolean {
      return true;
    },
    deleteTexture(): boolean {
      return true;
    },
    beginFrame(): boolean {
      counters.drawMeshCalls = 0;
      counters.drawSpritesCalls = 0;
      counters.mergedGpuDraws = 0;
      counters.savedDraws = 0;
      counters.gizmoCalls = 0;
      counters.uiCalls = 0;
      resetRunState();
      return true;
    },
    beginCamera(): boolean {
      resetRunState();
      return true;
    },
    drawMesh(
      meshId: number,
      _model: Float32Array,
      material: Float32Array,
      baseTexId = 0,
      castShadows = false,
      drawFlags = 0
    ): void {
      counters.drawMeshCalls++;
      const texId = baseTexId >>> 0;
      const flags = drawFlags >>> 0;
      const cast = Boolean(castShadows);
      if(matchesPreviousRun(meshId >>> 0, texId, flags, cast, material)) {
        counters.savedDraws++;
      } else {
        hasPrev = true;
        prevMeshId = meshId >>> 0;
        prevTexId = texId;
        prevFlags = flags;
        prevCastShadows = cast;
        snapshotMaterial(material);
        counters.mergedGpuDraws++;
      }
    },
    drawSprites(
      meshId: number,
      count: number,
      _floats: Float32Array,
      meta: Uint32Array
    ): void {
      counters.drawSpritesCalls++;
      const mid = meshId >>> 0;
      for(let i = 0; i < count; i++) {
        const texId = meta[i * 2]! >>> 0;
        const flags = meta[i * 2 + 1]! >>> 0;
        if(hasPrev && prevMeshId === mid && prevTexId === texId && prevFlags === flags && !prevCastShadows) {
          counters.savedDraws++;
        } else {
          hasPrev = true;
          prevMeshId = mid;
          prevTexId = texId;
          prevFlags = flags;
          prevCastShadows = false;
          counters.mergedGpuDraws++;
        }
      }
    },
    drawGizmoLines(): void {
      counters.gizmoCalls++;
      resetRunState();
    },
    drawUiQuads(): void {
      counters.uiCalls++;
      resetRunState();
    },
    endFrame(): number {
      return counters.savedDraws;
    }
  };

  return { binding, counters };
}

interface SpanTotals {
  updateMs: number,
  visibilityMs: number,
  transformMs: number,
  renderTotalMs: number,
  renderSubmitMs: number
}

function createSpanObserver(): {
  readonly observer: FrameObserver,
  readonly totals: SpanTotals
} {
  const totals: SpanTotals = {
    updateMs: 0,
    visibilityMs: 0,
    transformMs: 0,
    renderTotalMs: 0,
    renderSubmitMs: 0
  };

  const observer: FrameObserver = {
    beginFrame(): void {
      totals.updateMs = 0;
      totals.visibilityMs = 0;
      totals.transformMs = 0;
      totals.renderTotalMs = 0;
      totals.renderSubmitMs = 0;
    },
    now: nowMs,
    record(kind: "schedule" | "system" | "render", name: string, start: number): void {
      const dur = nowMs() - start;
      if(kind === "system") {
        if(name === "Bench::moveSprites") totals.updateMs += dur;
        else if(name === "RenderFeature::visibility") totals.visibilityMs += dur;
        else if(name === "TransformFeature::propagate") totals.transformMs += dur;
        else if(name === "RenderFeature::render") totals.renderTotalMs += dur;
      } else if(kind === "render" && name === "SubmitFrame") {
        totals.renderSubmitMs += dur;
      }
    },
    endFrame(): void {}
  };

  return { observer, totals };
}

function summarize(values: number[]): {
  mean: number,
  median: number,
  p95: number,
  min: number,
  max: number
} {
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

function countSpritesInFrustum(config: ScenarioConfig, offsetX: number, offsetY: number): number {
  const halfW = (VIEWPORT_WIDTH * 0.5) / Math.max(0.001, config.zoom);
  const halfH = (VIEWPORT_HEIGHT * 0.5) / Math.max(0.001, config.zoom);
  const minX = CAMERA_CENTER_X - halfW;
  const maxX = CAMERA_CENTER_X + halfW;
  const minY = CAMERA_CENTER_Y - halfH;
  const maxY = CAMERA_CENTER_Y + halfH;
  const spriteHalf = 0.5;
  let visible = 0;

  for(let i = 0; i < TOTAL_SPRITES; i++) {
    const layerIdx = config.layerCount > 1 ? ((i % config.layerCount) + Math.floor(i / config.textureCount)) & 3 : 0;
    const layerMask = 1 << layerIdx;
    if((layerMask & config.cameraLayersMask) === 0) continue;

    const x = (i % GRID_SIZE) + offsetX;
    const y = Math.floor(i / GRID_SIZE) + offsetY;
    if(x + spriteHalf > minX && x - spriteHalf < maxX && y + spriteHalf > minY && y - spriteHalf < maxY) {
      visible++;
    }
  }
  return visible;
}

function runScenario(config: ScenarioConfig) {
  const { binding: gpu, counters } = createInstrumentedGpu();
  const { observer, totals } = createSpanObserver();
  const game = createGame({ mode: "release", warnWriteAmbiguities: false });
  game.insertResource(PlatformResource, createHeadlessPlatform({
    width: VIEWPORT_WIDTH,
    height: VIEWPORT_HEIGHT
  }));
  game.insertResource(RenderBackendResource, new NativeGpuRenderBackend(gpu));
  game.use(AssetFeature).use(TransformFeature).use(RenderFeature);
  game.setFrameObserver(observer);

  let frameIndex = 0;
  let offsetX = 0;
  let offsetY = 0;

  game.addSystem(
    Schedule.Startup,
    system({ commands: Commands, textures: Assets(Texture) }, ({ commands, textures }) => {
      const texHandles: Array<Handle<TextureData>> = [];
      for(let t = 0; t < config.textureCount; t++) {
        const v = 64 + Math.floor((t * 191) / Math.max(1, config.textureCount - 1));
        texHandles.push(textures.add({
          width: 1,
          height: 1,
          pixels: new Uint8Array([v, (v * 3) & 255, 255 - v, 255])
        }));
      }

      if(config.layerCount > 1) {
        commands.spawn(
          Camera2D({ zoom: config.zoom }),
          Transform({ position: [CAMERA_CENTER_X, CAMERA_CENTER_Y, 0] }),
          RenderLayers({ mask: config.cameraLayersMask })
        );
      } else {
        commands.spawn(
          Camera2D({ zoom: config.zoom }),
          Transform({ position: [CAMERA_CENTER_X, CAMERA_CENTER_Y, 0] })
        );
      }

      for(let i = 0; i < TOTAL_SPRITES; i++) {
        const texture = texHandles[i % config.textureCount]!;
        if(config.layerCount > 1) {
          const layerIdx = ((i % config.layerCount) + Math.floor(i / config.textureCount)) & 3;
          commands.spawn(
            Transform({ position: [i % GRID_SIZE, Math.floor(i / GRID_SIZE), 0] }),
            Sprite({ texture }),
            RenderLayers({ mask: 1 << layerIdx })
          );
        } else {
          commands.spawn(
            Transform({ position: [i % GRID_SIZE, Math.floor(i / GRID_SIZE), 0] }),
            Sprite({ texture })
          );
        }
      }

      if(config.withParticles) {
        commands.spawn(
          Transform({ position: [CAMERA_CENTER_X, CAMERA_CENTER_Y, 0] }),
          ParticleEmitter({
            mode: "2d",
            maxParticles: 64,
            rate: 30,
            bursts: [{ time: 0, count: 16 }],
            lifetimeMin: 1,
            lifetimeMax: 2,
            sizeMin: 1,
            sizeMax: 2,
            texture: texHandles[0]!
          })
        );
      }
    }).named("Bench::setup")
  );

  if(config.moving) {
    game.addSystem(
      Schedule.Update,
      system({ sprites: query({ t: mut(Transform), s: Sprite }) }, ({ sprites }) => {
        const phase = frameIndex * 0.1;
        offsetX = Math.sin(phase) * 0.25;
        offsetY = Math.cos(phase) * 0.25;
        let i = 0;
        for(const { t } of sprites) {
          t.position.x = (i % GRID_SIZE) + offsetX;
          t.position.y = Math.floor(i / GRID_SIZE) + offsetY;
          i++;
        }
      }).named("Bench::moveSprites")
    );
  }

  const startStart = nowMs();
  game.start();
  const startupMs = nowMs() - startStart;
  console.error("[bench-sprites] " + config.name + " startup=" + startupMs.toFixed(1) + "ms");

  // Warmup (includes initial GPU texture/quad upload on frame 0 and JIT/GC stabilization)
  for(let f = 0; f < WARMUP_FRAMES; f++) {
    frameIndex++;
    game.frame(DT);
  }
  console.error("[bench-sprites] " + config.name + " warmup done (" + WARMUP_FRAMES + " frames)");

  const totalFrameSamples: number[] = [];
  const updateSamples: number[] = [];
  const visibilitySamples: number[] = [];
  const transformSamples: number[] = [];
  const renderTotalSamples: number[] = [];
  const renderExtractCullSortSamples: number[] = [];
  const renderSubmitSamples: number[] = [];

  let lastDrawMeshCalls = 0;
  let lastDrawSpritesCalls = 0;
  let lastMergedGpuDraws = 0;
  let lastSavedDraws = 0;
  let lastInFrustum = 0;
  let lastSubmittedSprites = 0;
  let lastRenderStatsDrawCalls = 0;
  let lastTriangles = 0;
  let lastTransformUpdated = 0;

  for(let f = 0; f < MEASURED_FRAMES; f++) {
    frameIndex++;
    const start = nowMs();
    game.frame(DT);
    const frameMs = nowMs() - start;

    totalFrameSamples.push(frameMs);
    updateSamples.push(totals.updateMs);
    visibilitySamples.push(totals.visibilityMs);
    transformSamples.push(totals.transformMs);
    renderTotalSamples.push(totals.renderTotalMs);
    renderExtractCullSortSamples.push(Math.max(0, totals.renderTotalMs - totals.renderSubmitMs));
    renderSubmitSamples.push(totals.renderSubmitMs);

    const rStats = game.world.requireResource(RenderStats);
    const tStats = game.world.requireResource(TransformStats);
    lastDrawMeshCalls = counters.drawMeshCalls;
    lastDrawSpritesCalls = counters.drawSpritesCalls;
    lastMergedGpuDraws = counters.mergedGpuDraws;
    lastSavedDraws = counters.savedDraws;
    lastInFrustum = countSpritesInFrustum(config, offsetX, offsetY);
    lastSubmittedSprites = rStats.visibleSprites;
    lastRenderStatsDrawCalls = rStats.drawCalls;
    lastTriangles = rStats.triangles;
    lastTransformUpdated = tStats.lastUpdatedCount;
  }

  game.destroy();

  const totalSummary = summarize(totalFrameSamples);
  console.error("[bench-sprites] " + config.name + " done mean=" + totalSummary.mean.toFixed(2) + "ms");

  return {
    name: config.name,
    description: config.description,
    totalSprites: TOTAL_SPRITES,
    textureCount: config.textureCount,
    layerCount: config.layerCount,
    cameraLayersMask: config.cameraLayersMask,
    cameraZoom: config.zoom,
    moving: config.moving,
    inFrustumEstimate: lastInFrustum,
    submittedSprites: lastSubmittedSprites,
    jsToNativeDrawCalls: lastDrawMeshCalls + lastDrawSpritesCalls,
    drawMeshCalls: lastDrawMeshCalls,
    drawSpritesCalls: lastDrawSpritesCalls,
    mergedGpuDraws: lastMergedGpuDraws,
    savedDraws: lastSavedDraws,
    renderStatsDrawCalls: lastRenderStatsDrawCalls,
    triangles: lastTriangles,
    transformUpdatedCount: lastTransformUpdated,
    totalFrameMs: totalSummary,
    updateMs: summarize(updateSamples),
    visibilityMs: summarize(visibilitySamples),
    transformMs: summarize(transformSamples),
    renderTotalMs: summarize(renderTotalSamples),
    renderExtractCullSortMs: summarize(renderExtractCullSortSamples),
    renderSubmitMs: summarize(renderSubmitSamples)
  };
}

const host = getNativeHostGlobal();
const scenarios = SCENARIOS.map(runScenario);

const report = {
  runtime: host?.jsRuntime ?? "unknown",
  sdlVersion: host?.sdlVersion ?? null,
  nativeHooks: {
    propagateTransforms: typeof host?.propagateTransforms === "function",
    propagateVisibility: typeof host?.propagateVisibility === "function",
    extractMeshes: typeof host?.extractMeshes === "function",
    nowMs: typeof host?.nowMs === "function"
  },
  viewport: {
    width: VIEWPORT_WIDTH,
    height: VIEWPORT_HEIGHT
  },
  gridSize: GRID_SIZE,
  totalSprites: TOTAL_SPRITES,
  warmupFrames: WARMUP_FRAMES,
  measuredFrames: MEASURED_FRAMES,
  dt: DT,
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

function printTable(report: SpriteBenchReport): void {
  const header = [
    padRight("Scenario", 24),
    padLeft("Frame(ms)", 10),
    padLeft("Transf(ms)", 11),
    padLeft("Ext+Cull", 10),
    padLeft("Submit(ms)", 11),
    padLeft("InFrust", 8),
    padLeft("Submit", 8),
    padLeft("JS->Nat", 8),
    padLeft("Merged", 7),
    padLeft("Upd(ms)", 8)
  ].join(" | ");

  const sep = "-".repeat(header.length);
  console.log(
    `Sprite Benchmark Baseline (${report.runtime}, SDL ${report.sdlVersion ?? "n/a"}, ` +
    `${report.gridSize}x${report.gridSize}=${report.totalSprites} sprites, ` +
    `warmup=${report.warmupFrames}, frames=${report.measuredFrames})`
  );
  console.log(
    `Native hooks: propagateTransforms=${report.nativeHooks.propagateTransforms}, ` +
    `propagateVisibility=${report.nativeHooks.propagateVisibility}, ` +
    `extractMeshes=${report.nativeHooks.extractMeshes}, nowMs=${report.nativeHooks.nowMs}`
  );
  console.log(sep);
  console.log(header);
  console.log(sep);
  for(const s of report.scenarios) {
    console.log([
      padRight(s.name, 24),
      padLeft(formatMs(s.totalFrameMs.mean), 10),
      padLeft(formatMs(s.transformMs.mean), 11),
      padLeft(formatMs(s.renderExtractCullSortMs.mean), 10),
      padLeft(formatMs(s.renderSubmitMs.mean), 11),
      padLeft(String(s.inFrustumEstimate), 8),
      padLeft(String(s.submittedSprites), 8),
      padLeft(String(s.jsToNativeDrawCalls), 8),
      padLeft(String(s.mergedGpuDraws), 7),
      padLeft(formatMs(s.updateMs.mean), 8)
    ].join(" | "));
  }
  console.log(sep);
  console.log("");
}

async function main(): Promise<void> {
  const hostBin = assertNativeHostBuilt();
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-sprites-"));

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

    const report = JSON.parse(lastLine) as SpriteBenchReport;
    printTable(report);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
