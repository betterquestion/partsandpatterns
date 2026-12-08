import { Feature, PostUpdate, system, type Game } from "../app/index.ts";
import { AssetFeature, Assets, AssetServer, defineAssetType, parseAssetPath } from "../assets/index.ts";
import {
  bool,
  Commands,
  Component,
  defineResource,
  f32,
  handle,
  managed,
  mut,
  optional,
  query,
  type Entity,
  type ExclusiveReadonly,
  type Handle
} from "../ecs/index.ts";
import { AppLifecyclePhase, getNativeHostGlobal, PlatformResource } from "../platform/index.ts";
import { GlobalTransform, Transform, TransformFeature, TransformPropagateSet } from "../transform/index.ts";

// ---------------------------------------------------------------------------
// AudioClip Asset & Procedural Generators
// ---------------------------------------------------------------------------

export interface AudioClipData {
  readonly sampleRate: number,
  readonly channels: number,
  readonly samples: Float32Array,
  readonly duration: number
}

export const AudioClip = defineAssetType<AudioClipData>("AudioClip");

export type Waveform = "sine" | "triangle" | "square" | "sawtooth";

export interface ToneOptions {
  readonly sampleRate?: number,
  readonly waveform?: Waveform,
  readonly gain?: number,
  readonly attack?: number,
  readonly release?: number
}

function sampleWave(phase: number, waveform: Waveform): number {
  const t = phase - Math.floor(phase);
  switch(waveform) {
    case "sine":
      return Math.sin(t * Math.PI * 2);
    case "triangle":
      return 1 - 4 * Math.abs(t - 0.5);
    case "square":
      return t < 0.5 ? 1 : -1;
    case "sawtooth":
      return 2 * t - 1;
  }
}

/** Generate a mono procedural tone AudioClip with smooth attack/release envelope. */
export function createToneClip(freqHz: number, durationSec: number, options: ToneOptions = {}): AudioClipData {
  const sampleRate = options.sampleRate ?? 48000;
  const waveform = options.waveform ?? "sine";
  const gain = options.gain ?? 0.35;
  const attack = options.attack ?? Math.min(0.01, durationSec * 0.2);
  const release = options.release ?? Math.min(0.06, durationSec * 0.4);

  const count = Math.max(1, Math.floor(sampleRate * durationSec));
  const samples = new Float32Array(count);

  for(let i = 0; i < count; i++) {
    const t = i / sampleRate;
    let env = 1;
    if(attack > 0 && t < attack) {
      env = t / attack;
    } else if(release > 0 && t > durationSec - release) {
      env = Math.max(0, (durationSec - t) / release);
    }
    samples[i] = sampleWave(t * freqHz, waveform) * gain * env;
  }

  return {
    sampleRate,
    channels: 1,
    samples,
    duration: count / sampleRate
  };
}

/** Generate a mono procedural chord AudioClip by summing multiple frequencies. */
export function createChordClip(freqsHz: readonly number[], durationSec: number, options: ToneOptions = {}): AudioClipData {
  const sampleRate = options.sampleRate ?? 48000;
  const waveform = options.waveform ?? "sine";
  const gain = (options.gain ?? 0.35) / Math.max(1, freqsHz.length);
  const attack = options.attack ?? Math.min(0.015, durationSec * 0.2);
  const release = options.release ?? Math.min(0.08, durationSec * 0.45);

  const count = Math.max(1, Math.floor(sampleRate * durationSec));
  const samples = new Float32Array(count);

  for(let i = 0; i < count; i++) {
    const t = i / sampleRate;
    let env = 1;
    if(attack > 0 && t < attack) {
      env = t / attack;
    } else if(release > 0 && t > durationSec - release) {
      env = Math.max(0, (durationSec - t) / release);
    }
    let sum = 0;
    for(let f = 0; f < freqsHz.length; f++) {
      sum += sampleWave(t * freqsHz[f]!, waveform);
    }
    samples[i] = sum * gain * env;
  }

  return {
    sampleRate,
    channels: 1,
    samples,
    duration: count / sampleRate
  };
}

// ---------------------------------------------------------------------------
// ECS Audio Components
// ---------------------------------------------------------------------------

export class AudioBus {
  static readonly Master = new AudioBus("master");
  static readonly Sfx = new AudioBus("sfx");
  static readonly Music = new AudioBus("music");
  static readonly Ui = new AudioBus("ui");

  constructor(readonly name: string) {}
}

export type AudioPlaybackMode = "once" | "loop" | "despawn";

export const AudioPlayer = Component.Struct("AudioPlayer", {
  clip: handle<AudioClipData>(),
  mode: managed<AudioPlaybackMode>(() => "once"),
  volume: f32(1.0),
  pitch: f32(1.0),
  bus: managed<AudioBus>(() => AudioBus.Sfx),
  playing: bool(true),
  paused: bool(false)
});

export const SpatialAudio = Component.Struct(
  "SpatialAudio",
  {
    minDistance: f32(1.0),
    maxDistance: f32(25.0),
    rolloff: f32(1.0)
  },
  {
    requires: [() => Transform(), () => GlobalTransform()]
  }
);

export const AudioListener = Component.Tag("AudioListener");

// ---------------------------------------------------------------------------
// Mixer Buses Resource
// ---------------------------------------------------------------------------

export interface AudioBusState {
  volume: number,
  muted: boolean
}

export class AudioBusesState {
  private readonly buses = new Map<string, AudioBusState>([
    [AudioBus.Master.name, { volume: 1.0, muted: false }],
    [AudioBus.Sfx.name, { volume: 1.0, muted: false }],
    [AudioBus.Music.name, { volume: 0.8, muted: false }],
    [AudioBus.Ui.name, { volume: 1.0, muted: false }]
  ]);

  private ensure(name: string): AudioBusState {
    let bus = this.buses.get(name);
    if(!bus) {
      bus = { volume: 1.0, muted: false };
      this.buses.set(name, bus);
    }
    return bus;
  }

  setVolume(bus: AudioBus, volume: number): void {
    this.ensure(bus.name).volume = Math.max(0, volume);
  }

  getVolume(bus: AudioBus): number {
    return this.ensure(bus.name).volume;
  }

  setMuted(bus: AudioBus, muted: boolean): void {
    this.ensure(bus.name).muted = muted;
  }

  isMuted(bus: AudioBus): boolean {
    return this.ensure(bus.name).muted;
  }

  effectiveVolume(bus: AudioBus): number {
    const master = this.ensure(AudioBus.Master.name);
    if(master.muted || master.volume <= 0) return 0;
    if(bus.name === AudioBus.Master.name) return master.volume;
    const b = this.ensure(bus.name);
    if(b.muted || b.volume <= 0) return 0;
    return master.volume * b.volume;
  }

  busNames(): string[] {
    return [...this.buses.keys()];
  }
}

export type ReadonlyAudioBusesState = ExclusiveReadonly<AudioBusesState, "setVolume" | "setMuted">;

export const AudioBuses = defineResource<AudioBusesState, ReadonlyAudioBusesState>(
  "AudioBuses",
  () => new AudioBusesState()
);
export type AudioBuses = ReadonlyAudioBusesState;

// ---------------------------------------------------------------------------
// Spatial Mixing Math
// ---------------------------------------------------------------------------

export interface SpatialMixResult {
  readonly attenuation: number,
  readonly pan: number
}

/** Compute inverse-distance attenuation and stereo pan [-1, 1] from listener world matrix. */
export function computeSpatialMix(
  listenerMatrix: Float32Array,
  emitterX: number,
  emitterY: number,
  emitterZ: number,
  minDistance: number,
  maxDistance: number,
  rolloff: number
): SpatialMixResult {
  const lx = listenerMatrix[12]!;
  const ly = listenerMatrix[13]!;
  const lz = listenerMatrix[14]!;

  const dx = emitterX - lx;
  const dy = emitterY - ly;
  const dz = emitterZ - lz;
  const dist = Math.hypot(dx, dy, dz);

  let attenuation = 1.0;
  if(dist >= maxDistance && maxDistance > minDistance) {
    attenuation = 0.0;
  } else if(dist > minDistance) {
    const clampedMin = Math.max(0.001, minDistance);
    const inv = clampedMin / (clampedMin + Math.max(0, rolloff) * (dist - clampedMin));
    const span = maxDistance > minDistance ? Math.max(0, 1 - (dist - minDistance) / (maxDistance - minDistance)) : 1;
    attenuation = Math.max(0, Math.min(1, inv * (0.25 + 0.75 * span)));
  }

  let pan = 0;
  if(dist > 1e-4) {
    // Listener right vector is column 0 of the world matrix
    const rx = listenerMatrix[0]!;
    const ry = listenerMatrix[1]!;
    const rz = listenerMatrix[2]!;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    const dot = (dx * rx + dy * ry + dz * rz) / (dist * rLen);
    pan = Math.max(-1, Math.min(1, dot));
  }

  return { attenuation, pan };
}

// ---------------------------------------------------------------------------
// Audio Backend Abstraction (Headless + Native SDL3 Audio)
// ---------------------------------------------------------------------------

export interface AudioBackend {
  readonly name: string,
  uploadClip(handle: Handle<AudioClipData>, clip: AudioClipData): void,
  playVoice(voiceId: number, clipHandle: Handle<AudioClipData>, volume: number, pitch: number, pan: number, loop: boolean): boolean,
  updateVoice(voiceId: number, volume: number, pitch: number, pan: number): void,
  isVoicePlaying(voiceId: number): boolean,
  stopVoice(voiceId: number): void,
  setPaused(paused: boolean): void
}

export interface HeadlessVoiceRecord {
  voiceId: number,
  clipHandle: Handle<AudioClipData>,
  volume: number,
  pitch: number,
  pan: number,
  loop: boolean,
  playing: boolean
}

/** Deterministic in-memory audio backend for headless unit testing. */
export class HeadlessAudioBackend implements AudioBackend {
  readonly name = "headless";
  readonly uploadedClips = new Map<number, AudioClipData>();
  readonly voices = new Map<number, HeadlessVoiceRecord>();
  paused = false;

  uploadClip(handle: Handle<AudioClipData>, clip: AudioClipData): void {
    this.uploadedClips.set(handle, clip);
  }

  playVoice(
    voiceId: number,
    clipHandle: Handle<AudioClipData>,
    volume: number,
    pitch: number,
    pan: number,
    loop: boolean
  ): boolean {
    if(!this.uploadedClips.has(clipHandle)) return false;
    this.voices.set(voiceId, { voiceId, clipHandle, volume, pitch, pan, loop, playing: true });
    return true;
  }

  updateVoice(voiceId: number, volume: number, pitch: number, pan: number): void {
    const v = this.voices.get(voiceId);
    if(!v) return;
    v.volume = volume;
    v.pitch = pitch;
    v.pan = pan;
  }

  isVoicePlaying(voiceId: number): boolean {
    const v = this.voices.get(voiceId);
    return Boolean(v && v.playing);
  }

  stopVoice(voiceId: number): void {
    this.voices.delete(voiceId);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  /** Test helper to simulate a non-looping voice finishing playback. */
  finishVoice(voiceId: number): void {
    const v = this.voices.get(voiceId);
    if(v && !v.loop) {
      v.playing = false;
    }
  }
}

export interface NativeHostAudioBinding {
  isAvailable(): boolean,
  uploadClip(clipId: number, samples: Float32Array, sampleRate: number, channels: number): boolean,
  decodeWav(bytes: Uint8Array): { sampleRate: number, channels: number, samples: Float32Array },
  play(voiceId: number, clipId: number, volume: number, pitch: number, pan: number, loop: boolean): boolean,
  updateVoice(voiceId: number, volume: number, pitch: number, pan: number): void,
  isPlaying(voiceId: number): boolean,
  stop(voiceId: number): void,
  setPaused(paused: boolean): void
}

function getNativeAudioBinding(): NativeHostAudioBinding | undefined {
  const host = getNativeHostGlobal() as (ReturnType<typeof getNativeHostGlobal> & { audio?: NativeHostAudioBinding }) | undefined;
  return host?.audio;
}

export class NativeAudioBackend implements AudioBackend {
  readonly name = "sdl-audio";
  private readonly audio: NativeHostAudioBinding;

  constructor(audio: NativeHostAudioBinding) {
    this.audio = audio;
  }

  uploadClip(handle: Handle<AudioClipData>, clip: AudioClipData): void {
    this.audio.uploadClip(handle, clip.samples, clip.sampleRate, clip.channels);
  }

  playVoice(
    voiceId: number,
    clipHandle: Handle<AudioClipData>,
    volume: number,
    pitch: number,
    pan: number,
    loop: boolean
  ): boolean {
    return this.audio.play(voiceId, clipHandle, volume, pitch, pan, loop);
  }

  updateVoice(voiceId: number, volume: number, pitch: number, pan: number): void {
    this.audio.updateVoice(voiceId, volume, pitch, pan);
  }

  isVoicePlaying(voiceId: number): boolean {
    return this.audio.isPlaying(voiceId);
  }

  stopVoice(voiceId: number): void {
    this.audio.stop(voiceId);
  }

  setPaused(paused: boolean): void {
    this.audio.setPaused(paused);
  }
}

export function createDefaultAudioBackend(): AudioBackend {
  const native = getNativeAudioBinding();
  if(native && native.isAvailable()) {
    return new NativeAudioBackend(native);
  }
  return new HeadlessAudioBackend();
}

export const AudioBackendResource = defineResource<AudioBackend, AudioBackend>("AudioBackend", () => createDefaultAudioBackend());

// ---------------------------------------------------------------------------
// AudioFeature
// ---------------------------------------------------------------------------

interface ActiveVoiceEntry {
  clipHandle: Handle<AudioClipData>,
  started: boolean
}

export class AudioFeature extends Feature {
  static override readonly requires = [AssetFeature, TransformFeature];
  build(game: Game): void {
    const assets = game.world.requireResource(AssetServer);
    assets.ensureStore(AudioClip);

    assets.registerLoader(AudioClip, async (path, fs) => {
      const { filePath } = parseAssetPath(path);
      const bytes = await fs.readAssetBytes(filePath);
      const native = getNativeAudioBinding();
      if(!native) {
        throw new Error(`WAV decoding for "${path}" requires the native SDL3 audio host`);
      }
      const decoded = native.decodeWav(bytes);
      const frames = decoded.channels > 0 ? decoded.samples.length / decoded.channels : 0;
      return {
        sampleRate: decoded.sampleRate,
        channels: decoded.channels,
        samples: decoded.samples,
        duration: decoded.sampleRate > 0 ? frames / decoded.sampleRate : 0
      };
    });

    if(!game.world.hasResource(AudioBuses)) {
      game.insertResource(AudioBuses);
    }
    if(!game.world.hasResource(AudioBackendResource)) {
      game.insertResource(AudioBackendResource, createDefaultAudioBackend());
    }

    const activeVoices = new Map<Entity, ActiveVoiceEntry>();
    let lastAppPaused = false;

    game.addSystem(
      PostUpdate,
      system(
        {
          platform: PlatformResource,
          clips: Assets(AudioClip),
          buses: AudioBuses,
          backend: AudioBackendResource,
          commands: Commands,
          listeners: query({ gt: GlobalTransform }).where(AudioListener),
          players: query({
            p: mut(AudioPlayer),
            spatial: optional(SpatialAudio),
            gt: optional(GlobalTransform)
          })
        },
        ({ platform, clips, buses, backend, commands, listeners, players }) => {
          // 1. Auto-pause/resume audio on Application backgrounding/suspension
          const phase = platform.application.phase;
          const appPaused = phase === AppLifecyclePhase.Backgrounding || phase === AppLifecyclePhase.Suspended;
          if(appPaused !== lastAppPaused) {
            backend.setPaused(appPaused);
            lastAppPaused = appPaused;
          }

          // 2. Upload dirty audio clips to backend
          const dirty = clips.dirtyHandles();
          for(let i = 0; i < dirty.length; i++) {
            const h = dirty[i]!;
            const data = clips.get(h);
            if(data) backend.uploadClip(h, data);
          }
          clips.clearDirty();

          // 3. Locate primary AudioListener world matrix (if any)
          let listenerMat: Float32Array | null = null;
          for(const [, { gt }] of listeners) {
            listenerMat = gt.matrix.data;
            break;
          }

          // 4. Sync active AudioPlayer entities
          const seen = new Set<Entity>();
          for(const [entity, { p, spatial, gt }] of players) {
            seen.add(entity);
            const entry = activeVoices.get(entity);

            if(!p.playing || p.paused) {
              if(entry) {
                backend.stopVoice(entity);
                activeVoices.delete(entity);
              }
              continue;
            }

            const clipData = clips.get(p.clip);
            if(!clipData) continue;

            const busGain = buses.effectiveVolume(p.bus);
            let attenuation = 1.0;
            let pan = 0.0;
            if(spatial && gt && listenerMat) {
              const m = gt.matrix.data;
              const mix = computeSpatialMix(
                listenerMat,
                m[12]!,
                m[13]!,
                m[14]!,
                spatial.minDistance,
                spatial.maxDistance,
                spatial.rolloff
              );
              attenuation = mix.attenuation;
              pan = mix.pan;
            }

            const finalVolume = Math.max(0, p.volume * busGain * attenuation);
            const loop = p.mode === "loop";

            if(!entry || entry.clipHandle !== p.clip) {
              const ok = backend.playVoice(entity, p.clip, finalVolume, p.pitch, pan, loop);
              if(ok) {
                activeVoices.set(entity, { clipHandle: p.clip, started: true });
              }
            } else if(!backend.isVoicePlaying(entity)) {
              backend.stopVoice(entity);
              activeVoices.delete(entity);
              p.playing = false;
              if(p.mode === "despawn") {
                commands.despawn(entity);
              }
            } else {
              backend.updateVoice(entity, finalVolume, p.pitch, pan);
            }
          }

          // 5. Stop voices for despawned entities
          for(const [entity] of activeVoices) {
            if(!seen.has(entity)) {
              backend.stopVoice(entity);
              activeVoices.delete(entity);
            }
          }
        }
      ).named("AudioFeature::sync").after(TransformPropagateSet)
    );
  }
}
