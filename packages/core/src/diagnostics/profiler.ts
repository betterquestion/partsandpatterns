import { Feature, type FrameObserver, type Game } from "../app/index.ts";
import type { World } from "../ecs/index.ts";
import { encodeUtf8, getNativeHostGlobal, type NativeGpuProfile } from "../platform/index.ts";

export interface ProfileSpan {
  readonly kind: "schedule" | "system" | "render",
  readonly name: string,
  readonly startMs: number,
  readonly durationMs: number
}

export interface FrameProfile {
  readonly number: number,
  readonly startMs: number,
  readonly durationMs: number,
  readonly spans: readonly ProfileSpan[],
  readonly entities: number,
  readonly archetypes: number,
  readonly gpuPasses?: NativeGpuProfile["passes"],
  readonly droppedSpans: number
}

/** Allocated backing stores, excluding JS objects and the contents of managed fields. */
export function inspectArchetypes(world: World) {
  const rows = [];
  for(const arch of world._archetypes()) {
    let fieldBytes = 0;
    let tickBytes = 0;
    let managedSlots = 0;
    for(const ticks of arch.changedTicks.values()) tickBytes += ticks.byteLength;
    for(const columns of arch.columns.values()) {
      for(const column of Object.values(columns)) {
        if(Array.isArray(column)) managedSlots += column.length;
        else fieldBytes += column.byteLength;
      }
    }
    rows.push({
      key: arch.key,
      components: Array.from(arch.components.values(), def => def.name),
      count: arch.count,
      capacity: arch.capacity,
      fieldBytes,
      tickBytes,
      entityBytes: arch.entities.byteLength,
      allocatedBytes: fieldBytes + tickBytes + arch.entities.byteLength,
      managedSlots
    });
  }
  return rows;
}

export interface ProfilerOptions {
  readonly history?: number,
  readonly maxSpans?: number,
  readonly now?: () => number
}

function defaultClock() {
  return getNativeHostGlobal()?.nowMs ?? (() => performance.now());
}

/** Install one instance per game. Sampling is disabled unless explicitly installed. */
export class Profiler extends Feature implements FrameObserver {
  private readonly frames: FrameProfile[] = [];
  private readonly history: number;
  private readonly maxSpans: number;
  private world?: World;
  private spans: ProfileSpan[] = [];
  private started = 0;
  private count = 0;
  private dropped = 0;
  private recording = false;
  private readonly gpu = getNativeHostGlobal()?.gpu;
  readonly now: () => number;

  constructor(options: ProfilerOptions = {}) {
    super();
    this.history = options.history ?? 120;
    this.maxSpans = options.maxSpans ?? 2048;
    this.now = options.now ?? defaultClock();
    for(const limit of [this.history, this.maxSpans]) {
      if(!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("Profiler limits must be positive integers");
    }
  }

  build(game: Game) {
    if(this.world) throw new Error("Create a separate profiler for each game");
    this.world = game.world;
    game.setFrameObserver(this);
    game.onDestroy(() => {
      if(game.frameObserver === this) {
        this.gpu?.profileFrame?.(0);
        this.collectGpu(true);
        game.setFrameObserver(undefined);
      }
    });
  }

  private collectGpu(wait: boolean) {
    if(!this.gpu?.pollProfile) return;
    for(let i = 0; i < 4; i++) {
      const result: NativeGpuProfile | null = this.gpu.pollProfile(wait);
      if(!result) break;
      const index = (result.frame - 1) % this.history;
      const frame = this.frames[index];
      if(frame && frame.number === result.frame) this.frames[index] = { ...frame, gpuPasses: result.passes };
    }
  }

  beginFrame() {
    this.collectGpu(false);
    this.gpu?.profileFrame?.(this.count + 1);
    this.recording = true;
    this.spans = [];
    this.dropped = 0;
    this.started = this.now();
  }

  record(kind: ProfileSpan["kind"], name: string, startMs: number) {
    if(!this.recording) return;
    if(this.spans.length >= this.maxSpans) {
      this.dropped++;
      return;
    }
    this.spans.push({ kind, name, startMs, durationMs: this.now() - startMs });
  }

  endFrame() {
    this.gpu?.profileFrame?.(0);
    this.recording = false;
    const world = this.world!;
    this.frames[this.count % this.history] = {
      number: this.count + 1,
      startMs: this.started,
      durationMs: this.now() - this.started,
      spans: this.spans,
      entities: world.entityCount,
      archetypes: world.archetypeCount,
      droppedSpans: this.dropped
    };
    this.count++;
  }

  get latest() {
    return this.frames[(this.count - 1) % this.history];
  }

  recentFrames(limit = this.history) {
    if(!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Expected a non-negative frame limit");
    const frames: FrameProfile[] = [];
    const first = this.count - Math.min(limit, this.frames.length);
    for(let i = first; i < this.count; i++) frames.push(this.frames[i % this.history]!);
    return frames;
  }

  snapshot() {
    return { frames: this.recentFrames(), archetypes: this.world ? inspectArchetypes(this.world) : [] };
  }

  toTrace() {
    const { frames, archetypes } = this.snapshot();
    const traceEvents = [];
    for(const frame of frames) {
      traceEvents.push({
        name: "Frame",
        cat: "frame",
        ph: "X",
        pid: 1,
        tid: 1,
        ts: frame.startMs * 1000,
        dur: frame.durationMs * 1000,
        args: {
          number: frame.number,
          entities: frame.entities,
          archetypes: frame.archetypes,
          droppedSpans: frame.droppedSpans
        }
      });
      // Device timestamps have their own clock. Export durations as counters
      // keyed to the submitting frame rather than inventing CPU start times.
      if(frame.gpuPasses) {
        const totals: Record<string, number> = {};
        for(const pass of frame.gpuPasses) totals[pass.name] = (totals[pass.name] ?? 0) + pass.durationMs;
        for(const [name, ms] of Object.entries(totals)) {
          traceEvents.push({
            name: "GPU " + name + " (ms)",
            cat: "gpu",
            ph: "C",
            pid: 1,
            tid: 2,
            ts: frame.startMs * 1000,
            args: { ms }
          });
        }
      }
      for(const span of frame.spans) {
        traceEvents.push({
          name: span.name,
          cat: span.kind,
          ph: "X",
          pid: 1,
          tid: 1,
          ts: span.startMs * 1000,
          dur: span.durationMs * 1000
        });
      }
    }
    return { traceEvents, archetypes };
  }

  saveTrace(path = "profile.trace.json") {
    const host = getNativeHostGlobal();
    if(!host) throw new Error("Use toTrace() outside the native host");
    this.collectGpu(true);
    host.fs.writeSaveBytes(path, encodeUtf8(JSON.stringify(this.toTrace())));
  }
}
