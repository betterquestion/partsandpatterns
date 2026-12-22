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
  readonly totalEntities: number,
  readonly distinctMeshes: number,
  readonly distinctMaterials: number,
  readonly visibleMeshes: number,
  readonly jsToNativeDrawCalls: number,
  readonly drawMeshCalls: number,
  readonly drawMeshesCalls: number,
  readonly drawMeshesCount: number,
  readonly mergedGpuDraws: number,
  readonly savedDraws: number,
  readonly renderStatsDrawCalls: number,
  readonly triangles: number,
  readonly allocCount: number | null,
  readonly allocBytes: number | null,
  readonly totalFrameMs: TimingSummary,
  readonly transformMs: TimingSummary,
  readonly renderTotalMs: TimingSummary,
  readonly renderExtractMs: TimingSummary,
  readonly renderSortMs: TimingSummary,
  readonly renderSubmitMs: TimingSummary
}

interface MeshBenchReport {
  readonly runtime: string,
  readonly sdlVersion: string | null,
  readonly nativeHooks: {
    readonly propagateTransforms: boolean,
    readonly propagateVisibility: boolean,
    readonly extractMeshes: boolean,
    readonly extractPackedMeshes: boolean,
    readonly sortPackedMeshes: boolean,
    readonly drawMeshes: boolean,
    readonly nowMs: boolean
  },
  readonly warmupFrames: number,
  readonly measuredFrames: number,
  readonly dt: number,
  readonly scenarios: readonly ScenarioMetrics[]
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const DEFAULT_WARMUP_FRAMES = 3;
const DEFAULT_MEASURED_FRAMES = 10;
const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 720;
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
  "partsandpatterns/math": resolve(REPO_ROOT, "packages/core/src/math/index.ts"),
  "partsandpatterns/platform": resolve(REPO_ROOT, "packages/core/src/platform/index.ts"),
  "partsandpatterns/render": resolve(REPO_ROOT, "packages/core/src/render/index.ts"),
  "partsandpatterns/transform": resolve(REPO_ROOT, "packages/core/src/transform/index.ts")
};

const ENTRY_SOURCE = `import { createGame, system, type FrameObserver } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import { Commands, mut, query, type Handle } from "partsandpatterns/ecs";
import { Color, Mat4 } from "partsandpatterns/math";
import {
  createHeadlessPlatform,
  getNativeHostGlobal,
  PlatformResource,
  type NativeHostGpuBinding
} from "partsandpatterns/platform";
import {
  Camera3D,
  CastShadows,
  createCubeMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  NativeGpuRenderBackend,
  ReceiveShadows,
  RenderBackendResource,
  RenderFeature,
  RenderLayers,
  RenderStats,
  Skin,
  StandardMaterial,
  type MeshData,
  type StandardMaterialData
} from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";

const WARMUP_FRAMES = ${WARMUP_FRAMES};
const MEASURED_FRAMES = ${MEASURED_FRAMES};
const VIEWPORT_WIDTH = ${VIEWPORT_WIDTH};
const VIEWPORT_HEIGHT = ${VIEWPORT_HEIGHT};
const DT = ${DT};

interface ScenarioConfig {
  readonly name: string,
  readonly description: string,
  readonly entityCount: number,
  readonly distinctMeshes: number,
  readonly distinctMaterials: number,
  readonly halfVisible: boolean,
  readonly moving: boolean,
  readonly mixedSpecial?: boolean,
  readonly multiCamera?: boolean
}

const SCENARIOS: readonly ScenarioConfig[] = [
  {
    name: "shared_3705_half",
    description: "3,705 entities (~half visible), 4 shared meshes & 4 materials",
    entityCount: 3705,
    distinctMeshes: 4,
    distinctMaterials: 4,
    halfVisible: true,
    moving: false
  },
  {
    name: "shared_3705_all",
    description: "3,705 entities (all visible), 4 shared meshes & 4 materials",
    entityCount: 3705,
    distinctMeshes: 4,
    distinctMaterials: 4,
    halfVisible: false,
    moving: false
  },
  {
    name: "shared_3705_moving",
    description: "3,705 entities (~half visible), moving transforms, 4 meshes & 4 materials",
    entityCount: 3705,
    distinctMeshes: 4,
    distinctMaterials: 4,
    halfVisible: true,
    moving: true
  },
  {
    name: "distinct_400_all",
    description: "400 entities (all visible), 400 distinct meshes & 400 distinct materials",
    entityCount: 400,
    distinctMeshes: 400,
    distinctMaterials: 400,
    halfVisible: false,
    moving: false
  },
  {
    name: "distinct_400x5_all",
    description: "2,000 entities (all visible), 400 distinct meshes & 400 materials (5 each)",
    entityCount: 2000,
    distinctMeshes: 400,
    distinctMaterials: 400,
    halfVisible: false,
    moving: false
  },
  {
    name: "mixed_opaque_special",
    description: "3,705 opaque + 50 transparent + 50 shadow casters + 20 skinned",
    entityCount: 3705,
    distinctMeshes: 4,
    distinctMaterials: 4,
    halfVisible: true,
    moving: false,
    mixedSpecial: true
  },
  {
    name: "multi_cam_shared",
    description: "2 cameras (overlapping layers), 3,705 entities, 4 meshes & 4 materials",
    entityCount: 3705,
    distinctMeshes: 4,
    distinctMaterials: 4,
    halfVisible: true,
    moving: false,
    multiCamera: true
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
  drawMeshesCalls: number,
  drawMeshesCount: number,
  mergedGpuDraws: number,
  savedDraws: number,
  gizmoCalls: number,
  uiCalls: number
}

function createInstrumentedGpu(): {
  readonly binding: NativeHostGpuBinding,
  readonly counters: DrawFrameCounters
} {
  const counters: DrawFrameCounters = {
    drawMeshCalls: 0,
    drawMeshesCalls: 0,
    drawMeshesCount: 0,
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

  function resetRunState(): void {
    hasPrev = false;
  }

  function snapshot(meshId: number, texId: number, flags: number, cast: boolean, mat: Float32Array, matOff: number, matWords: Uint32Array, recvShadows: number): void {
    hasPrev = true;
    prevMeshId = meshId;
    prevTexId = texId;
    prevFlags = flags;
    prevCastShadows = cast;
    for(let i = 4; i <= 11; i++) {
      prevMaterial[i] = i === 10 ? recvShadows : (mat[matOff + i] ?? 0);
    }
    for(let i = 16; i <= 18; i++) {
      prevMaterial[i] = mat[matOff + i] ?? 0;
    }
    for(let i = 20; i <= 23; i++) {
      prevWords[i] = matOff + i < matWords.length ? (matWords[matOff + i] ?? 0) : 0;
    }
  }

  function matchesPrev(meshId: number, texId: number, flags: number, cast: boolean, mat: Float32Array, matOff: number, matWords: Uint32Array, recvShadows: number): boolean {
    if(!hasPrev) return false;
    if(prevMeshId !== meshId || prevTexId !== texId || prevFlags !== flags || prevCastShadows !== cast) {
      return false;
    }
    for(let i = 4; i <= 11; i++) {
      const val = i === 10 ? recvShadows : (mat[matOff + i] ?? 0);
      if(prevMaterial[i] !== val) return false;
    }
    for(let i = 16; i <= 18; i++) {
      if(prevMaterial[i] !== (mat[matOff + i] ?? 0)) return false;
    }
    for(let i = 20; i <= 23; i++) {
      if(prevWords[i] !== (matOff + i < matWords.length ? (matWords[matOff + i] ?? 0) : 0)) return false;
    }
    return true;
  }

  let cachedMatBuf: ArrayBufferLike | null = null;
  let cachedMatOffset = -1;
  let cachedMatLen = -1;
  let cachedMatWords = prevWords;

  function getMatWords(material: Float32Array): Uint32Array {
    if(
      cachedMatBuf !== material.buffer ||
      cachedMatOffset !== material.byteOffset ||
      cachedMatLen !== material.length
    ) {
      cachedMatBuf = material.buffer;
      cachedMatOffset = material.byteOffset;
      cachedMatLen = material.length;
      cachedMatWords = new Uint32Array(material.buffer, material.byteOffset, material.length);
    }
    return cachedMatWords;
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
      counters.drawMeshesCalls = 0;
      counters.drawMeshesCount = 0;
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
      const mid = meshId >>> 0;
      const tid = baseTexId >>> 0;
      const fl = drawFlags >>> 0;
      const cast = Boolean(castShadows);
      const recv = material[10] ?? 0;
      const matWords = getMatWords(material);
      if(matchesPrev(mid, tid, fl, cast, material, 0, matWords, recv)) {
        counters.savedDraws++;
      } else {
        snapshot(mid, tid, fl, cast, material, 0, matWords, recv);
        counters.mergedGpuDraws++;
      }
    },
    drawMeshes(
      count: number,
      _packedFloats: Float32Array,
      packedMeta: Uint32Array,
      _materialCount: number,
      materialFloats: Float32Array,
      materialMeta: Uint32Array,
      shadowsEnabled: boolean
    ): number {
      counters.drawMeshesCalls++;
      counters.drawMeshesCount += count;
      const matWords = getMatWords(materialFloats);
      for(let i = 0; i < count; i++) {
        const mOff = i * 3;
        const meshId = packedMeta[mOff]! >>> 0;
        const matIdx = packedMeta[mOff + 1]! >>> 0;
        const rawFlags = packedMeta[mOff + 2]! >>> 0;
        const drawFlags = rawFlags & 1; // GPU_DRAW_FLAG_DOUBLE_SIDED
        const recv = shadowsEnabled && ((rawFlags & 2) !== 0) ? 1 : 0;
        const texId = materialMeta[matIdx * 2]! >>> 0;
        const matOff = matIdx * 24;
        if(matchesPrev(meshId, texId, drawFlags, false, materialFloats, matOff, matWords, recv)) {
          counters.savedDraws++;
        } else {
          snapshot(meshId, texId, drawFlags, false, materialFloats, matOff, matWords, recv);
          counters.mergedGpuDraws++;
        }
      }
      return count * 12; // cube mesh has 12 triangles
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
  transformMs: number,
  renderTotalMs: number,
  renderSubmitMs: number,
  sortMs: number
}

const origArraySort = Array.prototype.sort;
let inFrame = false;
let currentSortMs = 0;

Array.prototype.sort = function<T>(this: T[], compareFn?: (a: T, b: T) => number): T[] {
  if(!inFrame || this.length <= 1) {
    return origArraySort.call(this, compareFn);
  }
  const t0 = nowMs();
  const res = origArraySort.call(this, compareFn);
  currentSortMs += nowMs() - t0;
  return res;
};

function createSpanObserver(): {
  readonly observer: FrameObserver,
  readonly totals: SpanTotals
} {
  const totals: SpanTotals = {
    transformMs: 0,
    renderTotalMs: 0,
    renderSubmitMs: 0,
    sortMs: 0
  };

  const observer: FrameObserver = {
    beginFrame(): void {
      totals.transformMs = 0;
      totals.renderTotalMs = 0;
      totals.renderSubmitMs = 0;
      totals.sortMs = 0;
    },
    now: nowMs,
    record(kind: "schedule" | "system" | "render", name: string, start: number): void {
      const dur = nowMs() - start;
      if(kind === "system") {
        if(name === "TransformFeature::propagate") totals.transformMs += dur;
        else if(name === "RenderFeature::render") totals.renderTotalMs += dur;
      } else if(kind === "render" && name === "SubmitFrame") {
        totals.renderSubmitMs += dur;
      }
    },
    endFrame(): void {}
  };

  return { observer, totals };
}

function summarize(values: number[]): TimingSummary {
  const sorted = origArraySort.call(values.slice(), (a, b) => a - b);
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

function makeSkinnedCube(size: number): MeshData {
  const base = createCubeMesh(size);
  const vc = base.vertexCount;
  const joints = new Uint16Array(vc * 4);
  const weights = new Float32Array(vc * 4);
  for(let i = 0; i < vc; i++) {
    weights[i * 4] = 1;
  }
  return { ...base, joints, weights };
}

function runScenario(config: ScenarioConfig): ScenarioMetrics {
  const host = getNativeHostGlobal();
  const origSortPacked = host?.sortPackedMeshes;
  if(host && origSortPacked) {
    (host as { sortPackedMeshes?: typeof origSortPacked }).sortPackedMeshes = (...args) => {
      const t0 = nowMs();
      origSortPacked(...args);
      if(inFrame) currentSortMs += nowMs() - t0;
    };
  }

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

  game.addSystem(
    Schedule.Startup,
    system({ commands: Commands, meshes: Assets(Mesh), materials: Assets(Material) }, ({ commands, meshes, materials }) => {
      const meshHandles: Array<Handle<MeshData>> = [];
      for(let i = 0; i < config.distinctMeshes; i++) {
        meshHandles.push(meshes.add(createCubeMesh(0.5 + (i % 5) * 0.05)));
      }
      const matHandles: Array<Handle<StandardMaterialData>> = [];
      for(let i = 0; i < config.distinctMaterials; i++) {
        const t = i / Math.max(1, config.distinctMaterials);
        matHandles.push(materials.add(StandardMaterial({
          baseColor: Color.linear(0.2 + 0.8 * t, 0.3 + 0.5 * ((i * 7) % 10) / 10, 0.8 - 0.6 * t, 1),
          metallic: (i % 4) * 0.25,
          roughness: 0.2 + (i % 5) * 0.15,
          doubleSided: (i % 7) === 0,
          alphaMode: (i % 11) === 0 ? "mask" : "opaque",
          alphaCutoff: 0.5
        })));
      }

      if(config.multiCamera) {
        commands.spawn(
          Camera3D({ order: 0, fovY: Math.PI / 3, near: 0.1, far: 500 }),
          Transform.fromXYZ(0, 0, 80),
          RenderLayers({ mask: 0b011 })
        );
        commands.spawn(
          Camera3D({ order: 1, fovY: Math.PI / 3, near: 0.1, far: 500 }),
          Transform.fromXYZ(10, 5, 90),
          RenderLayers({ mask: 0b110 })
        );
      } else {
        commands.spawn(
          Camera3D({ fovY: Math.PI / 3, near: 0.1, far: 500 }),
          Transform.fromXYZ(0, 0, 80)
        );
      }

      if(config.mixedSpecial) {
        commands.spawn(
          DirectionalLight({ shadows: true, illuminance: 10000 }),
          Transform.fromXYZ(10, 20, 10)
        );
      }

      // Place entities in front of camera (z = 0) or behind camera (z = 120) when halfVisible is true
      const cols = Math.ceil(Math.sqrt(config.entityCount));
      for(let i = 0; i < config.entityCount; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const visible = !config.halfVisible || (i % 2 === 0);
        const x = (col - cols * 0.5) * 0.9;
        const y = (row - cols * 0.5) * 0.9;
        const z = visible ? 0 : 120;
        const mesh = meshHandles[i % meshHandles.length]!;
        const mat = matHandles[i % matHandles.length]!;
        if(config.multiCamera) {
          const layerMask = 1 << (i % 3);
          commands.spawn(
            Transform.fromXYZ(x, y, z),
            Mesh3D({ mesh }),
            MeshMaterial({ material: mat }),
            RenderLayers({ mask: layerMask })
          );
        } else {
          commands.spawn(
            Transform.fromXYZ(x, y, z),
            Mesh3D({ mesh }),
            MeshMaterial({ material: mat }),
            ReceiveShadows
          );
        }
      }

      if(config.mixedSpecial) {
        const blendMat = materials.add(StandardMaterial({
          baseColor: Color.linear(0.4, 0.8, 1.0, 0.5),
          alphaMode: "blend"
        }));
        const casterMat = materials.add(StandardMaterial({
          baseColor: Color.linear(0.9, 0.4, 0.2, 1.0)
        }));
        const skinnedMesh = meshes.add(makeSkinnedCube(0.6));
        const idMat = Mat4.identity().data;
        for(let i = 0; i < 50; i++) {
          commands.spawn(
            Transform.fromXYZ((i - 25) * 1.1, 2, -2),
            Mesh3D({ mesh: meshHandles[0]! }),
            MeshMaterial({ material: blendMat })
          );
        }
        for(let i = 0; i < 50; i++) {
          commands.spawn(
            Transform.fromXYZ((i - 25) * 1.1, -2, -2),
            Mesh3D({ mesh: meshHandles[1 % meshHandles.length]! }),
            MeshMaterial({ material: casterMat }),
            CastShadows,
            ReceiveShadows
          );
        }
        for(let i = 0; i < 20; i++) {
          commands.spawn(
            Transform.fromXYZ((i - 10) * 1.5, 4, -2),
            Mesh3D({ mesh: skinnedMesh }),
            MeshMaterial({ material: matHandles[0]! }),
            Skin({ matrices: new Float32Array(idMat) })
          );
        }
      }
    }).named("Bench::setup")
  );

  if(config.moving) {
    game.addSystem(
      Schedule.Update,
      system({ meshes: query({ t: mut(Transform), m: Mesh3D }) }, ({ meshes }) => {
        const phase = frameIndex * 0.1;
        const dx = Math.sin(phase) * 0.2;
        const dy = Math.cos(phase) * 0.2;
        for(const { t } of meshes) {
          t.position.x += dx * 0.01;
          t.position.y += dy * 0.01;
        }
      }).named("Bench::moveMeshes")
    );
  }

  game.start();
  for(let f = 0; f < WARMUP_FRAMES; f++) {
    frameIndex++;
    game.frame(DT);
  }

  const totalFrameSamples: number[] = [];
  const transformSamples: number[] = [];
  const renderTotalSamples: number[] = [];
  const renderExtractSamples: number[] = [];
  const renderSortSamples: number[] = [];
  const renderSubmitSamples: number[] = [];

  const allocBefore = new Float64Array(2);
  const allocAfter = new Float64Array(2);
  const hasAlloc = typeof host?.readAllocations === "function";
  if(hasAlloc) host!.readAllocations!(allocBefore);

  let lastDrawMeshCalls = 0;
  let lastDrawMeshesCalls = 0;
  let lastDrawMeshesCount = 0;
  let lastMergedGpuDraws = 0;
  let lastSavedDraws = 0;
  let lastRenderStatsDrawCalls = 0;
  let lastTriangles = 0;
  let lastVisibleMeshes = 0;

  for(let f = 0; f < MEASURED_FRAMES; f++) {
    frameIndex++;
    currentSortMs = 0;
    inFrame = true;
    const start = nowMs();
    game.frame(DT);
    const frameMs = nowMs() - start;
    inFrame = false;

    const sortMs = currentSortMs;
    const submitMs = totals.renderSubmitMs;
    const renderMs = totals.renderTotalMs;
    const extractMs = Math.max(0, renderMs - submitMs - sortMs);

    totalFrameSamples.push(frameMs);
    transformSamples.push(totals.transformMs);
    renderTotalSamples.push(renderMs);
    renderExtractSamples.push(extractMs);
    renderSortSamples.push(sortMs);
    renderSubmitSamples.push(submitMs);

    const rStats = game.world.requireResource(RenderStats);
    lastDrawMeshCalls = counters.drawMeshCalls;
    lastDrawMeshesCalls = counters.drawMeshesCalls;
    lastDrawMeshesCount = counters.drawMeshesCount;
    lastMergedGpuDraws = counters.mergedGpuDraws;
    lastSavedDraws = counters.savedDraws;
    lastRenderStatsDrawCalls = rStats.drawCalls;
    lastTriangles = rStats.triangles;
    lastVisibleMeshes = rStats.visibleMeshes;
  }

  let allocCount: number | null = null;
  let allocBytes: number | null = null;
  if(hasAlloc) {
    host!.readAllocations!(allocAfter);
    allocCount = Math.round((allocAfter[0]! - allocBefore[0]!) / MEASURED_FRAMES);
    allocBytes = Math.round((allocAfter[1]! - allocBefore[1]!) / MEASURED_FRAMES);
  }

  if(host && origSortPacked) {
    (host as { sortPackedMeshes?: typeof origSortPacked }).sortPackedMeshes = origSortPacked;
  }

  game.destroy();

  const totalEntities = config.entityCount + (config.mixedSpecial ? 120 : 0);
  const totalSummary = summarize(totalFrameSamples);
  console.error("[bench-meshes] " + config.name + " mean=" + totalSummary.mean.toFixed(2) + "ms");

  return {
    name: config.name,
    description: config.description,
    totalEntities,
    distinctMeshes: config.distinctMeshes,
    distinctMaterials: config.distinctMaterials,
    visibleMeshes: lastVisibleMeshes,
    jsToNativeDrawCalls: lastDrawMeshCalls + lastDrawMeshesCalls,
    drawMeshCalls: lastDrawMeshCalls,
    drawMeshesCalls: lastDrawMeshesCalls,
    drawMeshesCount: lastDrawMeshesCount,
    mergedGpuDraws: lastMergedGpuDraws,
    savedDraws: lastSavedDraws,
    renderStatsDrawCalls: lastRenderStatsDrawCalls,
    triangles: lastTriangles,
    allocCount,
    allocBytes,
    totalFrameMs: totalSummary,
    transformMs: summarize(transformSamples),
    renderTotalMs: summarize(renderTotalSamples),
    renderExtractMs: summarize(renderExtractSamples),
    renderSortMs: summarize(renderSortSamples),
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
    extractPackedMeshes: typeof host?.extractPackedMeshes === "function",
    sortPackedMeshes: typeof host?.sortPackedMeshes === "function",
    drawMeshes: typeof host?.gpu?.drawMeshes === "function",
    nowMs: typeof host?.nowMs === "function"
  },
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

function printTable(report: MeshBenchReport): void {
  const header = [
    padRight("Scenario", 22),
    padLeft("Frame", 7),
    padLeft("Render", 7),
    padLeft("Extract", 8),
    padLeft("Sort", 7),
    padLeft("Submit", 7),
    padLeft("Visible", 7),
    padLeft("drawMesh", 8),
    padLeft("drawBulk", 8),
    padLeft("Merged", 6),
    padLeft("Tris", 7)
  ].join(" | ");

  const sep = "-".repeat(header.length);
  console.log(
    `Mesh Benchmark (${report.runtime}, SDL ${report.sdlVersion ?? "n/a"}, ` +
    `warmup=${report.warmupFrames}, frames=${report.measuredFrames})`
  );
  console.log(
    `Native hooks: extractMeshes=${report.nativeHooks.extractMeshes}, ` +
    `extractPackedMeshes=${report.nativeHooks.extractPackedMeshes}, ` +
    `sortPackedMeshes=${report.nativeHooks.sortPackedMeshes}, ` +
    `drawMeshes=${report.nativeHooks.drawMeshes}`
  );
  console.log(sep);
  console.log(header);
  console.log(sep);
  for(const s of report.scenarios) {
    console.log([
      padRight(s.name, 22),
      padLeft(formatMs(s.totalFrameMs.mean), 7),
      padLeft(formatMs(s.renderTotalMs.mean), 7),
      padLeft(formatMs(s.renderExtractMs.mean), 8),
      padLeft(formatMs(s.renderSortMs.mean), 7),
      padLeft(formatMs(s.renderSubmitMs.mean), 7),
      padLeft(String(s.visibleMeshes), 7),
      padLeft(String(s.drawMeshCalls), 8),
      padLeft(`${s.drawMeshesCalls}(${s.drawMeshesCount})`, 8),
      padLeft(String(s.mergedGpuDraws), 6),
      padLeft(String(s.triangles), 7)
    ].join(" | "));
  }
  console.log(sep);
  console.log("");
}

async function main(): Promise<void> {
  const hostBin = assertNativeHostBuilt();
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-meshes-"));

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

    const report = JSON.parse(lastLine) as MeshBenchReport;
    printTable(report);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
