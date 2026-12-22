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

interface FillScenarioReport {
  readonly name: string,
  readonly backend: string,
  readonly gpuPasses: Record<string, TimingSummary>,
  readonly frameMs: TimingSummary,
  readonly renderMs: TimingSummary,
  readonly drawCalls: number,
  readonly triangles: number,
  readonly warmupFrames: number,
  readonly measuredFrames: number
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const coreRequire = createRequire(resolve(REPO_ROOT, "packages/core/package.json"));
const { build: esbuild } = coreRequire("esbuild") as EsbuildLike;

const WIDTH = 1280;
const HEIGHT = 720;

interface ScenarioDef {
  readonly name: string,
  readonly sprites: number,
  readonly spriteWidth: number,
  readonly spriteHeight: number,
  readonly textures: number,
  readonly blend: "alpha" | "additive",
  readonly bloom: boolean,
  readonly tint: boolean
}

const SCENARIOS: readonly ScenarioDef[] = [
  {
    name: "swapchain_alpha_overdraw",
    sprites: 64,
    spriteWidth: 1280,
    spriteHeight: 720,
    textures: 1,
    blend: "alpha",
    bloom: false,
    tint: true
  },
  {
    name: "swapchain_additive_overdraw",
    sprites: 64,
    spriteWidth: 1280,
    spriteHeight: 720,
    textures: 1,
    blend: "additive",
    bloom: false,
    tint: true
  },
  {
    name: "hdr_alpha_overdraw",
    sprites: 64,
    spriteWidth: 1280,
    spriteHeight: 720,
    textures: 1,
    blend: "alpha",
    bloom: true,
    tint: true
  },
  {
    name: "mixed_400_overlapping",
    sprites: 400,
    spriteWidth: 256,
    spriteHeight: 256,
    textures: 4,
    blend: "alpha",
    bloom: false,
    tint: true
  }
];

function parseIntFlag(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if(idx === -1 || idx + 1 >= process.argv.length) return fallback;
  const parsed = Number(process.argv[idx + 1]);
  if(!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid value for ${flag}: ${process.argv[idx + 1]}`);
  }
  return parsed;
}

function parseStringFlag(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if(idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1]!;
}

const WARMUP_FRAMES = parseIntFlag("--warmup", 3);
const MEASURED_FRAMES = parseIntFlag("--frames", 10);
const SPRITES_OVERRIDE = parseIntFlag("--sprites", 0);
const ONLY_SCENARIO = parseStringFlag("--scenario");
const JSON_OUT = process.argv.includes("--json");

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

function makeEntrySource(def: ScenarioDef): string {
  const totalFrames = WARMUP_FRAMES + MEASURED_FRAMES;
  return `import { createGame, mountNativeApp, system, type FrameObserver } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import { Commands, type Handle } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import {
  Camera2D,
  Fxaa,
  RenderBackendResource,
  RenderFeature,
  RenderStats,
  Sprite,
  Texture,
  type TextureData
} from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";

const WARMUP = ${WARMUP_FRAMES};
const MEASURED = ${MEASURED_FRAMES};
const TOTAL_FRAMES = ${totalFrames};
const DEF = ${JSON.stringify(def)};

const host = getNativeHostGlobal();
const nowMs = host?.nowMs ?? (() => performance.now());
const gpu = host?.gpu;

function summarize(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  let sum = 0;
  for(let i = 0; i < n; i++) sum += sorted[i]!;
  const mid = Math.floor(n / 2);
  const median = n === 0 ? 0 : n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) * 0.5;
  const p95Idx = n === 0 ? 0 : Math.min(n - 1, Math.ceil(n * 0.95) - 1);
  return {
    mean: n > 0 ? sum / n : 0,
    median,
    p95: n > 0 ? sorted[p95Idx]! : 0,
    min: n > 0 ? sorted[0]! : 0,
    max: n > 0 ? sorted[n - 1]! : 0
  };
}

function makeTexture(seed: number): TextureData {
  const w = 64;
  const h = 64;
  const pixels = new Uint8Array(w * h * 4);
  for(let y = 0; y < h; y++) {
    for(let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      pixels[i] = ((x * 4 + seed * 37) & 255);
      pixels[i + 1] = ((y * 4 + seed * 73) & 255);
      pixels[i + 2] = (((x ^ y) * 4 + seed * 113) & 255);
      pixels[i + 3] = 96 + ((x + y + seed * 19) & 127);
    }
  }
  return { width: w, height: h, pixels };
}

let frameIdx = 0;
let lastFrameStart = 0;
let renderDur = 0;
const frameSamples: number[] = [];
const renderSamples: number[] = [];
const gpuPassSamples: Record<string, number[]> = {};

function collectGpuSamples(wait: boolean) {
  if(!gpu?.pollProfile) return;
  for(;;) {
    const res = gpu.pollProfile(wait);
    if(!res) break;
    if(res.frame > WARMUP) {
      for(const p of res.passes) {
        let arr = gpuPassSamples[p.name];
        if(!arr) { arr = []; gpuPassSamples[p.name] = arr; }
        arr.push(p.durationMs);
      }
    }
  }
}

const observer: FrameObserver = {
  beginFrame() {
    renderDur = 0;
  },
  now: nowMs,
  record(kind, name, start) {
    if(kind === "system" && name === "RenderFeature::render") {
      renderDur += nowMs() - start;
    }
  },
  endFrame() {}
};

const setup = system({ commands: Commands, textures: Assets(Texture) }, ({ commands, textures }) => {
  const handles: Array<Handle<TextureData>> = [];
  for(let t = 0; t < DEF.textures; t++) handles.push(textures.add(makeTexture(t)));

  if(DEF.bloom) {
    commands.spawn(
      Camera2D(),
      Transform.fromXYZ(0, 0, 0),
      Fxaa()
    );
  } else {
    commands.spawn(Camera2D(), Transform.fromXYZ(0, 0, 0));
  }

  for(let i = 0; i < DEF.sprites; i++) {
    const tex = handles[i % handles.length]!;
    const spread = DEF.sprites > 200 ? 1 : 0;
    const x = spread ? ((i * 97) % 1024) - 512 : ((i % 7) - 3) * 4;
    const y = spread ? ((i * 53) % 480) - 240 : ((Math.floor(i / 7) % 5) - 2) * 4;
    const r = DEF.tint ? 0.5 + 0.5 * ((i * 17) % 11) / 10 : 1;
    const g = DEF.tint ? 0.4 + 0.6 * ((i * 29) % 13) / 12 : 1;
    const b = DEF.tint ? 0.3 + 0.7 * ((i * 43) % 17) / 16 : 1;
    const a = DEF.blend === "additive" ? 0.08 : 0.35;
    commands.spawn(
      Transform.fromXYZ(x, y, -i * 0.001),
      Sprite({
        texture: tex,
        width: DEF.spriteWidth,
        height: DEF.spriteHeight,
        blend: DEF.blend,
        color: { r, g, b, a }
      })
    );
  }
});

let printed = false;
const tick = system({ stats: RenderStats, backend: RenderBackendResource }, ({ stats, backend }) => {
  const t = nowMs();
  collectGpuSamples(false);
  frameIdx++;
  if(frameIdx > WARMUP + 1 && frameIdx <= TOTAL_FRAMES) {
    frameSamples.push(t - lastFrameStart);
  }
  if(frameIdx > WARMUP && frameIdx <= TOTAL_FRAMES) {
    renderSamples.push(renderDur);
  }
  lastFrameStart = t;
  if(gpu?.profileFrame && frameIdx >= WARMUP && frameIdx < TOTAL_FRAMES) {
    gpu.profileFrame(frameIdx);
  }
  if(frameIdx === TOTAL_FRAMES && !printed) {
    printed = true;
    collectGpuSamples(true);
    const gpuPasses: Record<string, ReturnType<typeof summarize>> = {};
    for(const [k, v] of Object.entries(gpuPassSamples)) {
      gpuPasses[k] = summarize(v);
    }
    const report = {
      name: DEF.name,
      backend: backend.name,
      gpuPasses,
      frameMs: summarize(frameSamples),
      renderMs: summarize(renderSamples),
      drawCalls: stats.drawCalls,
      triangles: stats.triangles,
      warmupFrames: WARMUP,
      measuredFrames: MEASURED
    };
    console.log("FILL_BENCH " + JSON.stringify(report));
  }
});

const game = createGame({ mode: "release", warnWriteAmbiguities: false });
game.setFrameObserver(observer);
game.use(AssetFeature).use(TransformFeature).use(RenderFeature);
game.addSystem(Schedule.Startup, setup);
game.addSystem(Schedule.Update, tick);
mountNativeApp(game);
`;
}

async function runScenario(hostBin: string, def: ScenarioDef, workDir: string): Promise<FillScenarioReport> {
  const entryPath = join(workDir, `${def.name}.ts`);
  const bundlePath = join(workDir, `${def.name}.js`);
  writeFileSync(entryPath, makeEntrySource(def), "utf8");
  await esbuild({
    entryPoints: [entryPath],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    outfile: bundlePath,
    absWorkingDir: REPO_ROOT,
    alias: ALIASES
  });

  const env: Record<string, string | undefined> = {
    ...process.env,
    SDL_AUDIODRIVER: "dummy",
    SDL_VIDEODRIVER: "x11",
    SDL_GPU_DRIVER: "vulkan"
  };

  const totalFrames = WARMUP_FRAMES + MEASURED_FRAMES;
  const cmd = Bun.which("xvfb-run")
    ? ["xvfb-run", "-a", hostBin, "--app", bundlePath, "--width", String(WIDTH), "--height", String(HEIGHT), "--no-vsync", "--frames", String(totalFrames)]
    : [hostBin, "--app", bundlePath, "--width", String(WIDTH), "--height", String(HEIGHT), "--no-vsync", "--frames", String(totalFrames)];

  const res = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8", env });
  if(res.status !== 0) {
    throw new Error(`Scenario ${def.name} failed (exit ${res.status}):\n${res.stderr}\n${res.stdout}`);
  }
  const line = res.stdout.split(/\r?\n/).find(l => l.startsWith("FILL_BENCH "));
  if(!line) {
    throw new Error(`Scenario ${def.name} produced no FILL_BENCH line.\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  }
  const report = JSON.parse(line.slice("FILL_BENCH ".length)) as FillScenarioReport;
  if(report.backend !== "sdl-gpu") {
    throw new Error(`Scenario ${def.name} ran on backend=${report.backend}, expected sdl-gpu`);
  }
  return report;
}

async function main(): Promise<void> {
  const hostBin = assertNativeHostBuilt();
  const workDir = mkdtempSync(join(tmpdir(), "pnp-bench-sprite-fill-"));
  try {
    const selected = (ONLY_SCENARIO
      ? SCENARIOS.filter(s => s.name === ONLY_SCENARIO)
      : SCENARIOS).map(s => SPRITES_OVERRIDE > 0 ? { ...s, sprites: SPRITES_OVERRIDE } : s);
    if(selected.length === 0) throw new Error(`Unknown scenario: ${ONLY_SCENARIO}`);
    const reports: FillScenarioReport[] = [];
    for(const def of selected) {
      reports.push(await runScenario(hostBin, def, workDir));
    }
    if(JSON_OUT) {
      console.log(JSON.stringify(reports, null, 2));
      return;
    }
    console.log(`Sprite Fill-Rate Benchmark (${WIDTH}x${HEIGHT}, vsync=off, warmup=${WARMUP_FRAMES}, frames=${MEASURED_FRAMES})`);
    console.log("-".repeat(108));
    console.log(
      "Scenario".padEnd(28) + " | " +
      "Frame(med)".padStart(10) + " | " +
      "Render(med)".padStart(11) + " | " +
      "GPU pass".padStart(10) + " | " +
      "GPU(med)".padStart(9) + " | " +
      "GPU(mean)".padStart(9) + " | " +
      "GPU(p95)".padStart(9) + " | " +
      "Draws".padStart(5)
    );
    console.log("-".repeat(108));
    for(const r of reports) {
      const mainPass = r.gpuPasses.Main ? "Main" : r.gpuPasses.HDR ? "HDR" : Object.keys(r.gpuPasses)[0] ?? "n/a";
      const gp = r.gpuPasses[mainPass];
      console.log(
        r.name.padEnd(28) + " | " +
        r.frameMs.median.toFixed(3).padStart(10) + " | " +
        r.renderMs.median.toFixed(3).padStart(11) + " | " +
        mainPass.padStart(10) + " | " +
        (gp ? gp.median.toFixed(3) : "n/a").padStart(9) + " | " +
        (gp ? gp.mean.toFixed(3) : "n/a").padStart(9) + " | " +
        (gp ? gp.p95.toFixed(3) : "n/a").padStart(9) + " | " +
        String(r.drawCalls).padStart(5)
      );
    }
    console.log("-".repeat(108));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
