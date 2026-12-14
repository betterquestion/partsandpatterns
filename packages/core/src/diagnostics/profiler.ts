import { Feature, type FrameObserver, type Game } from "../app/index.ts";
import type { World } from "../ecs/index.ts";
import { encodeUtf8, getNativeHostGlobal } from "../platform/index.ts";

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
      if(game.frameObserver === this) game.setFrameObserver(undefined);
    });
  }

  beginFrame() {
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

  snapshot() {
    const first = this.count % this.history;
    const frames = this.frames.length < this.history
      ? this.frames.slice()
      : this.frames.slice(first).concat(this.frames.slice(0, first));
    return { frames, archetypes: this.world ? inspectArchetypes(this.world) : [] };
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
    host.fs.writeSaveBytes(path, encodeUtf8(JSON.stringify(this.toTrace())));
  }
}
