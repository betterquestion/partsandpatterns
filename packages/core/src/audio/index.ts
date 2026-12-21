import { Feature, PostUpdate, system, type Game } from "../app/index.ts";
import { AssetUploads } from "../assets/uploads.ts";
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
  readonly duration: number,
  readonly stream?: boolean,
  readonly sourcePath?: string,
  readonly encodedBytes?: Uint8Array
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
    const attackEnv = attack > 0 ? Math.min(1, t / attack) : 1;
    const releaseEnv = release > 0 ? Math.max(0, Math.min(1, (durationSec - t) / release)) : 1;
    const env = attackEnv * releaseEnv;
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
    const attackEnv = attack > 0 ? Math.min(1, t / attack) : 1;
    const releaseEnv = release > 0 ? Math.max(0, Math.min(1, (durationSec - t) / release)) : 1;
    const env = attackEnv * releaseEnv;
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
  static readonly Master = new AudioBus("master", null);

  readonly parent: AudioBus | null;

  constructor(readonly name: string, parent: AudioBus | null = AudioBus.Master) {
    if(name === "master") {
      this.parent = null;
    } else {
      this.parent = parent ?? AudioBus.Master;
    }
  }
}

export type AudioPlaybackMode = "once" | "loop" | "despawn";

export const AudioPlayer = Component.Struct("AudioPlayer", {
  clip: handle<AudioClipData>(),
  mode: managed<AudioPlaybackMode>(() => "once"),
  volume: f32(1.0),
  pitch: f32(1.0),
  bus: managed<AudioBus>(() => AudioBus.Master),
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

export const AudioListener = Component.Tag("AudioListener", {
  requires: [() => Transform(), () => GlobalTransform()]
});

// ---------------------------------------------------------------------------
// Mixer Buses Resource
// ---------------------------------------------------------------------------

export interface AudioLowPassEffect {
  readonly enabled: boolean,
  readonly cutoffHz: number,
  readonly resonance?: number
}

export interface AudioReverbEffect {
  readonly enabled: boolean,
  readonly roomSize?: number,
  readonly damping?: number,
  readonly wet?: number
}

export interface AudioBusState {
  volume: number,
  muted: boolean,
  parent: string | null,
  lowPass: AudioLowPassEffect | null,
  reverb: AudioReverbEffect | null
}

export class AudioBusesState {
  private readonly buses = new Map<string, AudioBusState>([
    [
      AudioBus.Master.name,
      { volume: 1.0, muted: false, parent: null, lowPass: null, reverb: null }
    ]
  ]);
  private _version = 1;

  get version(): number {
    return this._version;
  }

  private ensureName(name: string, parentName: string | null = AudioBus.Master.name): AudioBusState {
    let bus = this.buses.get(name);
    if(!bus) {
      const normalizedParent = name === AudioBus.Master.name ? null : (parentName ?? AudioBus.Master.name);
      bus = {
        volume: 1.0,
        muted: false,
        parent: normalizedParent,
        lowPass: null,
        reverb: null
      };
      this.buses.set(name, bus);
      this._version++;
    }
    return bus;
  }

  private registerBus(bus: AudioBus, visited = new Set<string>()): AudioBusState {
    if(visited.has(bus.name)) {
      return this.ensureName(bus.name, AudioBus.Master.name);
    }
    visited.add(bus.name);
    let parentName: string | null = null;
    if(bus.name !== AudioBus.Master.name) {
      const parentBus = bus.parent ?? AudioBus.Master;
      if(parentBus.name !== bus.name) {
        this.registerBus(parentBus, visited);
        parentName = parentBus.name;
      } else {
        parentName = AudioBus.Master.name;
      }
    }
    return this.ensureName(bus.name, parentName);
  }

  private hasAncestor(startName: string, candidateAncestor: string): boolean {
    let cur: string | null = startName;
    const seen = new Set<string>();
    while(cur !== null && !seen.has(cur)) {
      if(cur === candidateAncestor) return true;
      seen.add(cur);
      cur = this.buses.get(cur)?.parent ?? null;
    }
    return false;
  }

  setParent(bus: AudioBus, parent: AudioBus | null): void {
    if(bus.name === AudioBus.Master.name) return;
    const state = this.registerBus(bus);
    const nextParent = parent ?? AudioBus.Master;
    if(nextParent.name === bus.name) return;
    this.registerBus(nextParent);
    if(this.hasAncestor(nextParent.name, bus.name)) return;
    if(state.parent !== nextParent.name) {
      state.parent = nextParent.name;
      this._version++;
    }
  }

  getParent(bus: AudioBus): string | null {
    return this.registerBus(bus).parent;
  }

  setVolume(bus: AudioBus, volume: number): void {
    if(!Number.isFinite(volume)) return;
    const clamped = Math.max(0, volume);
    const state = this.registerBus(bus);
    if(state.volume !== clamped) {
      state.volume = clamped;
      this._version++;
    }
  }

  getVolume(bus: AudioBus): number {
    return this.registerBus(bus).volume;
  }

  setMuted(bus: AudioBus, muted: boolean): void {
    const state = this.registerBus(bus);
    if(state.muted !== muted) {
      state.muted = muted;
      this._version++;
    }
  }

  isMuted(bus: AudioBus): boolean {
    return this.registerBus(bus).muted;
  }

  setLowPass(bus: AudioBus, effect: AudioLowPassEffect | null): void {
    const state = this.registerBus(bus);
    if(!effect || !effect.enabled) {
      state.lowPass = null;
    } else {
      const cutoffHz = Number.isFinite(effect.cutoffHz) ? Math.max(20, Math.min(20000, effect.cutoffHz)) : 20000;
      const resonance = effect.resonance !== undefined && Number.isFinite(effect.resonance)
        ? Math.max(0.1, Math.min(12, effect.resonance))
        : 0.70710678;
      state.lowPass = { enabled: true, cutoffHz, resonance };
    }
    this._version++;
  }

  getLowPass(bus: AudioBus): AudioLowPassEffect | null {
    return this.registerBus(bus).lowPass;
  }

  setReverb(bus: AudioBus, effect: AudioReverbEffect | null): void {
    const state = this.registerBus(bus);
    if(!effect || !effect.enabled) {
      state.reverb = null;
    } else {
      const roomSize = effect.roomSize !== undefined && Number.isFinite(effect.roomSize)
        ? Math.max(0, Math.min(1, effect.roomSize))
        : 0.5;
      const damping = effect.damping !== undefined && Number.isFinite(effect.damping)
        ? Math.max(0, Math.min(1, effect.damping))
        : 0.5;
      const wet = effect.wet !== undefined && Number.isFinite(effect.wet)
        ? Math.max(0, Math.min(1, effect.wet))
        : 0.3;
      state.reverb = { enabled: true, roomSize, damping, wet };
    }
    this._version++;
  }

  getReverb(bus: AudioBus): AudioReverbEffect | null {
    return this.registerBus(bus).reverb;
  }

  effectiveVolume(bus: AudioBus): number {
    this.registerBus(bus);
    let gain = 1.0;
    let cur: string | null = bus.name;
    const seen = new Set<string>();
    while(cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const state = this.buses.get(cur);
      if(!state) break;
      if(state.muted || state.volume <= 0) return 0;
      gain *= state.volume;
      cur = state.parent;
    }
    return gain;
  }

  busNames(): string[] {
    return [...this.buses.keys()];
  }

  entries(): ReadonlyArray<readonly [string, Readonly<AudioBusState>]> {
    return [...this.buses.entries()];
  }
}

export type ReadonlyAudioBusesState = ExclusiveReadonly<
  AudioBusesState,
  "setParent" | "setVolume" | "setMuted" | "setLowPass" | "setReverb"
>;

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
    const inv = clampedMin / (clampedMin + Math.max(0, rolloff) * Math.max(0, dist - clampedMin));
    const span = maxDistance > minDistance ? Math.max(0, 1 - (dist - minDistance) / (maxDistance - minDistance)) : 1;
    attenuation = Math.max(0, Math.min(1, inv * span));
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
  readonly nativeBusMixing?: boolean,
  uploadClip(handle: Handle<AudioClipData>, clip: AudioClipData): boolean | void,
  deleteClip?(handle: Handle<AudioClipData>): boolean | void,
  configureBus?(name: string, parentName: string | null, volume: number, muted: boolean): void,
  setBusLowPass?(name: string, enabled: boolean, cutoffHz: number, resonance: number): void,
  setBusReverb?(name: string, enabled: boolean, roomSize: number, damping: number, wet: number): void,
  playVoice(
    voiceId: number,
    clipHandle: Handle<AudioClipData>,
    volume: number,
    pitch: number,
    pan: number,
    loop: boolean,
    busName?: string
  ): boolean,
  updateVoice(voiceId: number, volume: number, pitch: number, pan: number, loop?: boolean): void,
  setVoiceBus?(voiceId: number, busName: string): void,
  pauseVoice(voiceId: number): void,
  resumeVoice(voiceId: number): boolean | void,
  isVoicePlaying(voiceId: number): boolean,
  stopVoice(voiceId: number): void,
  setPaused(paused: boolean): void
}

export interface HeadlessBusRecord {
  name: string,
  parentName: string | null,
  volume: number,
  muted: boolean,
  lowPass: AudioLowPassEffect | null,
  reverb: AudioReverbEffect | null
}

export interface HeadlessVoiceRecord {
  voiceId: number,
  clipHandle: Handle<AudioClipData>,
  busName: string,
  volume: number,
  pitch: number,
  pan: number,
  loop: boolean,
  playing: boolean,
  paused: boolean
}

/** Deterministic in-memory audio backend for headless unit testing. */
export class HeadlessAudioBackend implements AudioBackend {
  readonly name = "headless";
  readonly nativeBusMixing = false;
  readonly uploadedClips = new Map<number, AudioClipData>();
  readonly voices = new Map<number, HeadlessVoiceRecord>();
  readonly buses = new Map<string, HeadlessBusRecord>();
  paused = false;

  uploadClip(handle: Handle<AudioClipData>, clip: AudioClipData): void {
    this.uploadedClips.set(handle, clip);
  }

  deleteClip(handle: Handle<AudioClipData>) {
    for(const [id, voice] of this.voices) {
      if(voice.clipHandle === handle) this.stopVoice(id);
    }
    return this.uploadedClips.delete(handle);
  }

  configureBus(name: string, parentName: string | null, volume: number, muted: boolean): void {
    const existing = this.buses.get(name);
    if(existing) {
      existing.parentName = parentName;
      existing.volume = volume;
      existing.muted = muted;
    } else {
      this.buses.set(name, { name, parentName, volume, muted, lowPass: null, reverb: null });
    }
  }

  setBusLowPass(name: string, enabled: boolean, cutoffHz: number, resonance: number): void {
    const existing = this.buses.get(name) ?? {
      name,
      parentName: name === "master" ? null : "master",
      volume: 1.0,
      muted: false,
      lowPass: null,
      reverb: null
    };
    existing.lowPass = enabled ? { enabled: true, cutoffHz, resonance } : null;
    this.buses.set(name, existing);
  }

  setBusReverb(name: string, enabled: boolean, roomSize: number, damping: number, wet: number): void {
    const existing = this.buses.get(name) ?? {
      name,
      parentName: name === "master" ? null : "master",
      volume: 1.0,
      muted: false,
      lowPass: null,
      reverb: null
    };
    existing.reverb = enabled ? { enabled: true, roomSize, damping, wet } : null;
    this.buses.set(name, existing);
  }

  playVoice(
    voiceId: number,
    clipHandle: Handle<AudioClipData>,
    volume: number,
    pitch: number,
    pan: number,
    loop: boolean,
    busName = AudioBus.Master.name
  ): boolean {
    if(!this.uploadedClips.has(clipHandle)) return false;
    this.voices.set(voiceId, { voiceId, clipHandle, busName, volume, pitch, pan, loop, playing: true, paused: false });
    return true;
  }

  updateVoice(voiceId: number, volume: number, pitch: number, pan: number, loop?: boolean): void {
    const v = this.voices.get(voiceId);
    if(!v) return;
    v.volume = volume;
    v.pitch = pitch;
    v.pan = pan;
    if(loop !== undefined) {
      v.loop = loop;
    }
  }

  setVoiceBus(voiceId: number, busName: string): void {
    const v = this.voices.get(voiceId);
    if(!v) return;
    v.busName = busName;
  }

  pauseVoice(voiceId: number): void {
    const v = this.voices.get(voiceId);
    if(!v) return;
    v.paused = true;
  }

  resumeVoice(voiceId: number): boolean {
    const v = this.voices.get(voiceId);
    if(!v) return false;
    v.paused = false;
    return true;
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
    if(v && !v.loop && !v.paused) {
      v.playing = false;
    }
  }
}

export interface NativeHostAudioVoiceDiagnostics {
  readonly active: boolean,
  readonly paused: boolean,
  readonly loop: boolean,
  readonly sourceExhausted: boolean,
  readonly clipId: number,
  readonly frameCursor: number,
  readonly totalFrames: number,
  readonly totalFramesRendered: number,
  readonly chunkRenders: number,
  readonly volume: number,
  readonly pitch: number,
  readonly pan: number,
  readonly lastPeakL: number,
  readonly lastPeakR: number,
  readonly lastRmsL: number,
  readonly lastRmsR: number,
  readonly busName?: string
}

export interface NativeHostAudioBusDiagnostics {
  readonly name: string,
  readonly parentName: string,
  readonly volume: number,
  readonly effectiveGain: number,
  readonly muted: boolean,
  readonly lowpassEnabled: boolean,
  readonly lowpassCutoffHz: number,
  readonly lowpassResonance: number,
  readonly reverbEnabled: boolean,
  readonly reverbRoomSize: number,
  readonly reverbDamping: number,
  readonly reverbWet: number,
  readonly lastPeakL: number,
  readonly lastPeakR: number,
  readonly lastRmsL: number,
  readonly lastRmsR: number
}

export interface NativeHostAudioClipMeta {
  readonly sampleRate: number,
  readonly channels: number,
  readonly duration: number
}

export interface NativeHostAudioBinding {
  isAvailable(): boolean,
  getDecoders?(): string[],
  freeClip?(clipId: number): boolean,
  uploadClip(clipId: number, samples: Float32Array, sampleRate: number, channels: number): boolean,
  loadClipFile?(clipId: number, relativePath: string, stream?: boolean): NativeHostAudioClipMeta | null,
  loadClipBytes?(clipId: number, bytes: Uint8Array, stream?: boolean): NativeHostAudioClipMeta | null,
  decode?(bytes: Uint8Array): { sampleRate: number, channels: number, samples: Float32Array },
  decodeWav(bytes: Uint8Array): { sampleRate: number, channels: number, samples: Float32Array },
  configureBus?(name: string, parentName: string | null, volume: number, muted: boolean): boolean,
  setBusLowPass?(name: string, enabled: boolean, cutoffHz: number, resonance: number): boolean,
  setBusReverb?(name: string, enabled: boolean, roomSize: number, damping: number, wet: number): boolean,
  play(
    voiceId: number,
    clipId: number,
    volume: number,
    pitch: number,
    pan: number,
    loop: boolean,
    busName?: string
  ): boolean,
  updateVoice(voiceId: number, volume: number, pitch: number, pan: number, loop?: boolean): void,
  setVoiceBus?(voiceId: number, busName: string): boolean,
  pauseVoice?(voiceId: number): void,
  resumeVoice?(voiceId: number): boolean,
  isPlaying(voiceId: number): boolean,
  stop(voiceId: number): void,
  setPaused(paused: boolean): void,
  getVoiceDiagnostics?(voiceId: number): NativeHostAudioVoiceDiagnostics | null,
  getBusDiagnostics?(name: string): NativeHostAudioBusDiagnostics | null,
  getActiveVoiceCount?(): number
}

function getNativeAudioBinding(): NativeHostAudioBinding | undefined {
  const host = getNativeHostGlobal() as (ReturnType<typeof getNativeHostGlobal> & { audio?: NativeHostAudioBinding }) | undefined;
  return host?.audio;
}

export class NativeAudioBackend implements AudioBackend {
  readonly name = "sdl-mixer";
  readonly nativeBusMixing: boolean;
  private readonly audio: NativeHostAudioBinding;

  deleteClip(handle: Handle<AudioClipData>) {
    return this.audio.freeClip?.(handle);
  }

  constructor(audio: NativeHostAudioBinding) {
    this.audio = audio;
    this.nativeBusMixing = typeof audio.configureBus === "function";
  }

  uploadClip(handle: Handle<AudioClipData>, clip: AudioClipData) {
    if(clip.stream && clip.sourcePath && this.audio.loadClipFile) {
      return this.audio.loadClipFile(handle, clip.sourcePath, true) !== null;
    }
    if(clip.encodedBytes && this.audio.loadClipBytes) {
      return this.audio.loadClipBytes(handle, clip.encodedBytes, Boolean(clip.stream)) !== null;
    }
    return this.audio.uploadClip(handle, clip.samples, clip.sampleRate, clip.channels);
  }

  configureBus(name: string, parentName: string | null, volume: number, muted: boolean): void {
    this.audio.configureBus?.(name, parentName, volume, muted);
  }

  setBusLowPass(name: string, enabled: boolean, cutoffHz: number, resonance: number): void {
    this.audio.setBusLowPass?.(name, enabled, cutoffHz, resonance);
  }

  setBusReverb(name: string, enabled: boolean, roomSize: number, damping: number, wet: number): void {
    this.audio.setBusReverb?.(name, enabled, roomSize, damping, wet);
  }

  playVoice(
    voiceId: number,
    clipHandle: Handle<AudioClipData>,
    volume: number,
    pitch: number,
    pan: number,
    loop: boolean,
    busName = AudioBus.Master.name
  ): boolean {
    return this.audio.play(voiceId, clipHandle, volume, pitch, pan, loop, busName);
  }

  updateVoice(voiceId: number, volume: number, pitch: number, pan: number, loop?: boolean): void {
    this.audio.updateVoice(voiceId, volume, pitch, pan, loop);
  }

  setVoiceBus(voiceId: number, busName: string): void {
    this.audio.setVoiceBus?.(voiceId, busName);
  }

  pauseVoice(voiceId: number): void {
    this.audio.pauseVoice?.(voiceId);
  }

  resumeVoice(voiceId: number): boolean {
    return this.audio.resumeVoice ? this.audio.resumeVoice(voiceId) : true;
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
  voiceId: number,
  clipHandle: Handle<AudioClipData>,
  busName: string,
  paused: boolean,
  loop: boolean
}

export class AudioFeature extends Feature {
  static override readonly requires = [AssetFeature, TransformFeature];
  build(game: Game): void {
    const assets = game.world.requireResource(AssetServer);
    const clipStore = assets.ensureStore(AudioClip);

    assets.registerLoader(AudioClip, async (path, fs) => {
      const { filePath, subAsset } = parseAssetPath(path);
      if(subAsset === "stream") {
        return {
          sampleRate: 48000,
          channels: 2,
          samples: new Float32Array(0),
          duration: 0,
          stream: true,
          sourcePath: filePath
        };
      }
      const bytes = await fs.readAssetBytes(filePath);
      const native = getNativeAudioBinding();
      if(!native) {
        throw new Error(`Audio decoding for "${path}" requires the native SDL3_mixer audio host`);
      }
      const decoded = native.decode ? native.decode(bytes) : native.decodeWav(bytes);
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
    const activeVoiceIds = new Set<number>();
    let nextVoiceId = 1;
    let lastAppPaused = false;
    let lastBackend: AudioBackend | undefined;
    let lastBusesVersion = -1;

    function allocateVoiceId(): number {
      let id = nextVoiceId;
      for(let tries = 0; tries < 0xffffffff; tries++) {
        nextVoiceId = id === 0xffffffff ? 1 : id + 1;
        if(!activeVoiceIds.has(id)) {
          return id;
        }
        id = nextVoiceId;
      }
      return id;
    }

    function stopEntry(backend: AudioBackend, entity: Entity, entry: ActiveVoiceEntry): void {
      backend.stopVoice(entry.voiceId);
      activeVoiceIds.delete(entry.voiceId);
      activeVoices.delete(entity);
    }

    const uploads = new AssetUploads<AudioClipData, AudioBackend>(
      clipStore,
      (backend, handle, data) => backend.uploadClip(handle, data),
      (backend, handle) => {
        for(const [entity, entry] of activeVoices) {
          if(entry.clipHandle === handle) stopEntry(backend, entity, entry);
        }
        backend.deleteClip?.(handle);
      }
    );
    game.onDestroy(() => uploads.destroy());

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
        ({ platform, clips, buses, commands, listeners, players }) => {
          const backend = game.world.requireResource(AudioBackendResource);
          // 1. Auto-pause/resume audio on Application backgrounding/suspension
          const phase = platform.application.phase;
          const appPaused = phase === AppLifecyclePhase.Backgrounding || phase === AppLifecyclePhase.Suspended;
          const backendChanged = backend !== lastBackend;
          if(backendChanged || appPaused !== lastAppPaused) {
            lastBackend = backend;
            backend.setPaused(appPaused);
            lastAppPaused = appPaused;
          }

          // 2. Sync hierarchical submix buses and DSP effects to backend
          function syncBuses(): void {
            if(!backendChanged && buses.version === lastBusesVersion) return;
            lastBusesVersion = buses.version;
            if(!backend.configureBus) return;
            for(const [name, state] of buses.entries()) {
              backend.configureBus(name, state.parent, state.volume, state.muted);
              if(backend.setBusLowPass) {
                if(state.lowPass?.enabled) {
                  backend.setBusLowPass(name, true, state.lowPass.cutoffHz, state.lowPass.resonance ?? 0.70710678);
                } else {
                  backend.setBusLowPass(name, false, 20000, 0.70710678);
                }
              }
              if(backend.setBusReverb) {
                if(state.reverb?.enabled) {
                  backend.setBusReverb(
                    name,
                    true,
                    state.reverb.roomSize ?? 0.5,
                    state.reverb.damping ?? 0.5,
                    state.reverb.wet ?? 0.3
                  );
                } else {
                  backend.setBusReverb(name, false, 0.5, 0.5, 0);
                }
              }
            }
          }

          // 3. Upload dirty audio clips to backend
          uploads.sync(backend);

          // 4. Locate primary AudioListener world matrix (if any)
          let listenerMat: Float32Array | null = null;
          for(const { gt } of listeners) {
            listenerMat = gt.matrix.data;
            break;
          }

          // 5. Sync active AudioPlayer entities
          const seen = new Set<Entity>();
          for(const { $entity: entity, p, spatial, gt } of players) {
            seen.add(entity);
            const entry = activeVoices.get(entity);

            if(!p.playing) {
              if(entry) {
                stopEntry(backend, entity, entry);
              }
              continue;
            }

            const clipData = clips.get(p.clip);
            if(!clipData) {
              if(entry) {
                stopEntry(backend, entity, entry);
              }
              continue;
            }

            const busGain = buses.effectiveVolume(p.bus);
            syncBuses();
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

            const rawVolume = backend.nativeBusMixing ? (p.volume * attenuation) : (p.volume * busGain * attenuation);
            const finalVolume = Number.isFinite(rawVolume) ? Math.max(0, rawVolume) : 0;
            const pitch = Number.isFinite(p.pitch) ? p.pitch : 1.0;
            const loop = p.mode === "loop";
            const busName = p.bus.name;

            if(p.paused) {
              if(entry) {
                if(entry.clipHandle !== p.clip) {
                  stopEntry(backend, entity, entry);
                } else {
                  if(!entry.paused) {
                    backend.pauseVoice(entry.voiceId);
                    entry.paused = true;
                  }
                  if(entry.busName !== busName) {
                    backend.setVoiceBus?.(entry.voiceId, busName);
                    entry.busName = busName;
                  }
                  backend.updateVoice(entry.voiceId, finalVolume, pitch, pan, loop);
                  entry.loop = loop;
                }
              }
              continue;
            }

            if(!entry || entry.clipHandle !== p.clip) {
              if(entry) {
                stopEntry(backend, entity, entry);
              }
              const voiceId = allocateVoiceId();
              const ok = backend.playVoice(voiceId, p.clip, finalVolume, pitch, pan, loop, busName);
              if(ok) {
                activeVoiceIds.add(voiceId);
                activeVoices.set(entity, { voiceId, clipHandle: p.clip, busName, paused: false, loop });
              }
            } else {
              if(entry.paused) {
                if(backend.resumeVoice(entry.voiceId) === false) {
                  continue;
                }
                entry.paused = false;
              }
              if(!backend.isVoicePlaying(entry.voiceId)) {
                stopEntry(backend, entity, entry);
                p.playing = false;
                if(p.mode === "despawn") {
                  commands.despawn(entity);
                }
              } else {
                if(entry.busName !== busName) {
                  backend.setVoiceBus?.(entry.voiceId, busName);
                  entry.busName = busName;
                }
                backend.updateVoice(entry.voiceId, finalVolume, pitch, pan, loop);
                entry.loop = loop;
              }
            }
          }
          syncBuses();

          // 6. Stop voices for despawned entities
          for(const [entity, entry] of activeVoices) {
            if(!seen.has(entity)) {
              stopEntry(backend, entity, entry);
            }
          }
        }
      ).named("AudioFeature::sync").after(TransformPropagateSet)
    );
  }
}
