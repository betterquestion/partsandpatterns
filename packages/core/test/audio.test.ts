import { describe, expect, it } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, Assets, AssetServer } from "../src/assets/index.ts";
import {
  AudioBackendResource,
  AudioBus,
  AudioBuses,
  AudioClip,
  AudioListener,
  AudioPlayer,
  AudioFeature,
  computeSpatialMix,
  createChordClip,
  createToneClip,
  HeadlessAudioBackend,
  NativeAudioBackend,
  SpatialAudio
} from "../src/audio/index.ts";
import { AppLifecyclePhase, PlatformResource } from "../src/platform/index.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";

describe("partsandpatterns/audio", () => {
  it("retries failed uploads and releases clips on the owning backend immediately", () => {
    const first = new HeadlessAudioBackend();
    const second = new HeadlessAudioBackend();
    const upload = first.uploadClip.bind(first);
    let failed = false;
    first.uploadClip = (handle, data) => {
      if(!failed) {
        failed = true;
        return false;
      }
      return upload(handle, data);
    };
    const game = createGame().use(AssetFeature).use(TransformFeature).insertResource(AudioBackendResource, first).use(AudioFeature);
    game.start();
    const clips = game.world.requireResource(AssetServer).ensureStore(AudioClip);
    const a = clips.add(createToneClip(440, 0.1));
    const b = clips.add(createToneClip(880, 0.1));
    const player = game.world.spawn(AudioPlayer({ clip: a, mode: "loop" }));
    game.world.spawn(AudioPlayer({ clip: b, mode: "loop" }));
    game.frame(1 / 60);
    expect(first.uploadedClips.has(a)).toBe(false);
    game.frame(1 / 60);
    expect(first.voices.size).toBe(2);
    game.world.get(player, AudioPlayer)!.paused = true;
    game.frame(1 / 60);
    clips.retain(a);
    expect(clips.release(a)).toBe(false);
    expect(first.voices.size).toBe(2);
    expect(clips.release(a)).toBe(true);
    expect(first.voices.size).toBe(1);
    expect([...first.uploadedClips.keys()]).toEqual([b]);

    game.world.insertResource(AudioBackendResource, second);
    game.frame(1 / 60);
    expect(first.voices.size + first.uploadedClips.size).toBe(0);
    expect(second.voices.size).toBe(1);
    expect([...second.uploadedClips.keys()]).toEqual([b]);
    game.destroy();
    expect(second.voices.size + second.uploadedClips.size).toBe(0);
  });

  it("generates procedural tone and chord clips with valid PCM bounds", () => {
    const tone = createToneClip(440, 0.1, { sampleRate: 48000, waveform: "sine", gain: 0.5 });
    expect(tone.sampleRate).toBe(48000);
    expect(tone.channels).toBe(1);
    expect(tone.samples.length).toBe(4800);
    expect(tone.duration).toBeCloseTo(0.1, 4);

    let maxAbs = 0;
    for(let i = 0; i < tone.samples.length; i++) {
      maxAbs = Math.max(maxAbs, Math.abs(tone.samples[i]!));
    }
    expect(maxAbs).toBeGreaterThan(0.4);
    expect(maxAbs).toBeLessThanOrEqual(0.51);

    const chord = createChordClip([261.63, 329.63, 392.0], 0.15, { waveform: "triangle" });
    expect(chord.samples.length).toBe(7200);
  });

  it("computes spatial attenuation and stereo panning from listener transform", () => {
    // Identity listener at origin facing -Z, right = +X
    /* oxlint-disable style/list-style */
    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ]);
    /* oxlint-enable style/list-style */

    const right = computeSpatialMix(identity, 5, 0, 0, 1, 20, 1);
    expect(right.pan).toBeCloseTo(1, 3);
    expect(right.attenuation).toBeGreaterThan(0);
    expect(right.attenuation).toBeLessThan(1);

    const left = computeSpatialMix(identity, -5, 0, 0, 1, 20, 1);
    expect(left.pan).toBeCloseTo(-1, 3);

    const far = computeSpatialMix(identity, 25, 0, 0, 1, 20, 1);
    expect(far.attenuation).toBe(0);
  });

  it("manages mixer buses, spatial audio, despawn-on-finish, and background auto-pause", () => {
    const backend = new HeadlessAudioBackend();
    const game = createGame()
      .use(AssetFeature)
      .use(TransformFeature)
      .insertResource(AudioBackendResource, backend)
      .use(AudioFeature);

    game.start();

    const assets = game.world.requireResource(AssetServer);
    const buses = game.world.requireResource(AudioBuses);
    const platform = game.world.requireResource(PlatformResource);
    const clip = assets.add(AudioClip, createToneClip(523.25, 0.2));

    // Spawn listener at origin and spatial one-shot despawn emitter to the right
    const SfxBus = new AudioBus("sfx");
    game.world.spawn(AudioListener(), Transform.fromXYZ(0, 0, 0));
    const emitter = game.world.spawn(
      AudioPlayer({ clip, mode: "despawn", volume: 0.8, bus: SfxBus }),
      SpatialAudio({ minDistance: 1, maxDistance: 20, rolloff: 1 }),
      Transform.fromXYZ(4, 0, 0)
    );

    game.frame(1 / 60);

    expect(backend.uploadedClips.has(clip)).toBe(true);
    const voice = [...backend.voices.values()][0];
    expect(voice).toBeDefined();
    const voiceId = voice!.voiceId;
    expect(voice!.pan).toBeCloseTo(1, 2);
    expect(voice!.volume).toBeGreaterThan(0);
    expect(voice!.volume).toBeLessThan(0.8);

    // Muting sfx bus drops effective volume to 0
    buses.setMuted(SfxBus, true);
    game.frame(1 / 60);
    expect(backend.voices.get(voiceId)!.volume).toBe(0);

    // Custom AudioBus works and raw strings are rejected at compile time
    const VoiceBus = new AudioBus("voice");
    buses.setVolume(VoiceBus, 0.5);
    expect(buses.effectiveVolume(VoiceBus)).toBeCloseTo(0.5, 5);
    function checkRawBusStringRejected(): void {
      // @ts-expect-error raw strings are not assignable to AudioBus
      buses.setMuted("sfx", true);
    }
    expect(typeof checkRawBusStringRejected).toBe("function");

    // Backgrounding pauses backend, resuming unpauses
    platform.application.phase = AppLifecyclePhase.Backgrounding;
    game.frame(1 / 60);
    expect(backend.paused).toBe(true);

    platform.application.phase = AppLifecyclePhase.Active;
    game.frame(1 / 60);
    expect(backend.paused).toBe(false);

    // Finishing a "despawn" voice despawns the entity
    backend.finishVoice(voiceId);
    game.frame(1 / 60);
    expect(game.world.alive(emitter)).toBe(false);
    expect(backend.voices.has(voiceId)).toBe(false);
  });

  it("allocates unique uint32 voice IDs so recycled 52-bit entities never kill new voices", () => {
    // Wrap HeadlessAudioBackend with uint32 truncation (matching native JS_ToUint32)
    const inner = new HeadlessAudioBackend();
    const truncatingBackend = {
      name: "truncating-headless",
      uploadClip(h: Parameters<HeadlessAudioBackend["uploadClip"]>[0], c: Parameters<HeadlessAudioBackend["uploadClip"]>[1]) {
        inner.uploadClip(h, c);
      },
      playVoice(voiceId: number, clipHandle: Parameters<HeadlessAudioBackend["playVoice"]>[1], volume: number, pitch: number, pan: number, loop: boolean) {
        return inner.playVoice(voiceId >>> 0, clipHandle, volume, pitch, pan, loop);
      },
      updateVoice(voiceId: number, volume: number, pitch: number, pan: number, loop?: boolean) {
        inner.updateVoice(voiceId >>> 0, volume, pitch, pan, loop);
      },
      pauseVoice(voiceId: number) {
        inner.pauseVoice(voiceId >>> 0);
      },
      resumeVoice(voiceId: number) {
        inner.resumeVoice(voiceId >>> 0);
      },
      isVoicePlaying(voiceId: number) {
        return inner.isVoicePlaying(voiceId >>> 0);
      },
      stopVoice(voiceId: number) {
        inner.stopVoice(voiceId >>> 0);
      },
      setPaused(paused: boolean) {
        inner.setPaused(paused);
      }
    };

    const game = createGame()
      .use(AssetFeature)
      .use(TransformFeature)
      .insertResource(AudioBackendResource, truncatingBackend)
      .use(AudioFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const clip = assets.add(AudioClip, createToneClip(440, 0.5));

    const first = game.world.spawn(AudioPlayer({ clip, mode: "loop" }));
    game.frame(1 / 60);
    expect(inner.voices.size).toBe(1);
    const firstVoiceId = [...inner.voices.keys()][0]!;

    // Despawn and immediately respawn in the same frame so the 32-bit entity index is recycled
    game.world.despawn(first);
    const recycled = game.world.spawn(AudioPlayer({ clip, mode: "loop" }));
    expect(recycled).not.toBe(first);
    expect((recycled >>> 0)).toBe((first >>> 0));

    game.frame(1 / 60);

    expect(inner.voices.size).toBe(1);
    expect(inner.voices.has(firstVoiceId)).toBe(false);
    const recycledVoice = [...inner.voices.values()][0]!;
    expect(recycledVoice.voiceId).not.toBe(firstVoiceId);
    expect(recycledVoice.voiceId).toBeGreaterThan(0);
    expect(recycledVoice.voiceId).toBeLessThanOrEqual(0xffffffff);
    expect(recycledVoice.playing).toBe(true);
  });

  it("pauses and resumes voices without destroying or restarting them", () => {
    const backend = new HeadlessAudioBackend();
    let playCalls = 0;
    let stopCalls = 0;
    let pauseCalls = 0;
    let resumeCalls = 0;
    const origPlay = backend.playVoice.bind(backend);
    const origStop = backend.stopVoice.bind(backend);
    const origPause = backend.pauseVoice.bind(backend);
    const origResume = backend.resumeVoice.bind(backend);
    backend.playVoice = (...args) => {
      playCalls++;
      return origPlay(...args);
    };
    backend.stopVoice = id => {
      stopCalls++;
      origStop(id);
    };
    backend.pauseVoice = id => {
      pauseCalls++;
      origPause(id);
    };
    backend.resumeVoice = id => {
      resumeCalls++;
      return origResume(id);
    };

    const game = createGame()
      .use(AssetFeature)
      .use(TransformFeature)
      .insertResource(AudioBackendResource, backend)
      .use(AudioFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const clip = assets.add(AudioClip, createToneClip(440, 0.5));
    const entity = game.world.spawn(AudioPlayer({ clip, mode: "once" }));

    game.frame(1 / 60);
    expect(playCalls).toBe(1);
    const voiceId = [...backend.voices.keys()][0]!;

    // Pause: should call pauseVoice, NOT stopVoice
    game.world.get(entity, AudioPlayer)!.paused = true;
    game.frame(1 / 60);
    expect(pauseCalls).toBe(1);
    expect(stopCalls).toBe(0);
    expect(backend.voices.get(voiceId)?.paused).toBe(true);

    // Stay paused on subsequent frames without redundant pause calls
    game.frame(1 / 60);
    expect(pauseCalls).toBe(1);
    expect(stopCalls).toBe(0);

    // Resume: if backend.resumeVoice fails, keep paused state and retry on the next frame
    let failNextResume = true;
    backend.resumeVoice = id => {
      resumeCalls++;
      if(failNextResume) {
        failNextResume = false;
        return false;
      }
      return origResume(id);
    };
    game.world.get(entity, AudioPlayer)!.paused = false;
    game.frame(1 / 60);
    expect(resumeCalls).toBe(1);
    expect(backend.voices.get(voiceId)?.paused).toBe(true);

    // Next frame retries resumeVoice on the same voiceId and succeeds without restarting
    game.frame(1 / 60);
    expect(resumeCalls).toBe(2);
    expect(playCalls).toBe(1);
    expect(backend.voices.get(voiceId)?.paused).toBe(false);
    expect(backend.voices.get(voiceId)?.playing).toBe(true);
  });

  it("cleans up voices on missing clip or failed playVoice and propagates loop mode changes", () => {
    const backend = new HeadlessAudioBackend();
    const game = createGame()
      .use(AssetFeature)
      .use(TransformFeature)
      .insertResource(AudioBackendResource, backend)
      .use(AudioFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const clipA = assets.add(AudioClip, createToneClip(440, 0.5));
    const clipB = assets.add(AudioClip, createToneClip(660, 0.5));
    const entity = game.world.spawn(AudioPlayer({ clip: clipA, mode: "loop" }));

    game.frame(1 / 60);
    expect(backend.voices.size).toBe(1);
    const voiceA = [...backend.voices.values()][0]!;
    expect(voiceA.loop).toBe(true);

    // Toggle mode from "loop" -> "once" while active
    const player = game.world.get(entity, AudioPlayer)!;
    player.mode = "once";
    game.frame(1 / 60);
    expect(backend.voices.get(voiceA.voiceId)?.loop).toBe(false);

    // Switch to an unloaded/missing clip handle -> stops previous voice cleanly
    player.clip = 999999 as typeof clipA;
    game.frame(1 / 60);
    expect(backend.voices.size).toBe(0);

    // Restart with clipA
    player.clip = clipA;
    game.frame(1 / 60);
    expect(backend.voices.size).toBe(1);
    const secondVoiceId = [...backend.voices.keys()][0]!;

    // Switch to clipB when playVoice fails -> stops old voice and does not retain stale entry
    const origPlay = backend.playVoice.bind(backend);
    backend.playVoice = () => false;
    player.clip = clipB;
    game.frame(1 / 60);
    expect(backend.voices.has(secondVoiceId)).toBe(false);
    expect(backend.voices.size).toBe(0);

    // Restore playVoice -> clipB starts cleanly
    backend.playVoice = origPlay;
    game.frame(1 / 60);
    expect(backend.voices.size).toBe(1);
    expect([...backend.voices.values()][0]!.clipHandle).toBe(clipB);
  });

  it("attenuates spatial audio continuously to 0 at maxDistance without a pop", () => {
    const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const nearMax = computeSpatialMix(identity, 19.99, 0, 0, 1, 20, 1);
    const atMax = computeSpatialMix(identity, 20.0, 0, 0, 1, 20, 1);
    expect(nearMax.attenuation).toBeGreaterThan(0);
    expect(nearMax.attenuation).toBeLessThan(0.001);
    expect(atMax.attenuation).toBe(0);
  });

  it("keeps procedural clip envelopes continuous when attack + release exceeds duration", () => {
    const tone = createToneClip(0, 0.1, { sampleRate: 1000, waveform: "square", gain: 1.0, attack: 0.08, release: 0.08 });
    // Square wave at phase 0 is +1.0, so samples equal the envelope directly
    let maxStep = 0;
    for(let i = 1; i < tone.samples.length; i++) {
      maxStep = Math.max(maxStep, Math.abs(tone.samples[i]! - tone.samples[i - 1]!));
    }
    expect(tone.samples[0]).toBe(0);
    expect(maxStep).toBeLessThan(0.02);

    const chord = createChordClip([0, 0], 0.1, { sampleRate: 1000, waveform: "square", gain: 1.0, attack: 0.08, release: 0.08 });
    let maxChordStep = 0;
    for(let i = 1; i < chord.samples.length; i++) {
      maxChordStep = Math.max(maxChordStep, Math.abs(chord.samples[i]! - chord.samples[i - 1]!));
    }
    expect(chord.samples[0]).toBe(0);
    expect(maxChordStep).toBeLessThan(0.02);
  });

  it("requires Transform and GlobalTransform on AudioListener and guards non-finite bus volumes", () => {
    const backend = new HeadlessAudioBackend();
    const game = createGame()
      .use(AssetFeature)
      .use(TransformFeature)
      .insertResource(AudioBackendResource, backend)
      .use(AudioFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const buses = game.world.requireResource(AudioBuses);
    const clip = assets.add(AudioClip, createToneClip(440, 0.5));

    // Spawn AudioListener WITHOUT explicit Transform/GlobalTransform
    const listener = game.world.spawn(AudioListener());
    expect(game.world.has(listener, Transform)).toBe(true);

    // Non-finite bus volumes must be ignored rather than propagating NaN
    const SfxBus = new AudioBus("sfx");
    buses.setVolume(SfxBus, 0.75);
    buses.setVolume(SfxBus, Number.NaN);
    buses.setVolume(SfxBus, Number.POSITIVE_INFINITY);
    buses.setVolume(SfxBus, Number.NEGATIVE_INFINITY);
    expect(buses.getVolume(SfxBus)).toBeCloseTo(0.75, 5);
    expect(buses.effectiveVolume(SfxBus)).toBeCloseTo(0.75, 5);

    game.world.spawn(
      AudioPlayer({ clip, mode: "loop", volume: 1.0, bus: SfxBus }),
      SpatialAudio({ minDistance: 1, maxDistance: 20, rolloff: 1 }),
      Transform.fromXYZ(5, 0, 0)
    );
    game.frame(1 / 60);

    const voice = [...backend.voices.values()][0]!;
    expect(voice.pan).toBeCloseTo(1, 2);
    expect(Number.isFinite(voice.volume)).toBe(true);
    expect(voice.volume).toBeGreaterThan(0);
  });

  it("supports hierarchical user-defined buses, DSP effects, and live bus rerouting", () => {
    const backend = new HeadlessAudioBackend();
    const game = createGame()
      .use(AssetFeature)
      .use(TransformFeature)
      .insertResource(AudioBackendResource, backend)
      .use(AudioFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const buses = game.world.requireResource(AudioBuses);
    const clip = assets.add(AudioClip, createToneClip(440, 0.5));

    const SfxBus = new AudioBus("sfx");
    const WeaponsBus = new AudioBus("weapons", SfxBus);
    const UiBus = new AudioBus("ui");

    buses.setVolume(AudioBus.Master, 0.8);
    buses.setVolume(SfxBus, 0.5);
    buses.setVolume(WeaponsBus, 0.5);
    expect(buses.effectiveVolume(WeaponsBus)).toBeCloseTo(0.2, 5);
    expect(buses.getParent(WeaponsBus)).toBe("sfx");
    expect(buses.getParent(SfxBus)).toBe("master");
    expect(buses.getParent(AudioBus.Master)).toBeNull();

    // Prevent cycles when re-parenting
    buses.setParent(SfxBus, WeaponsBus);
    expect(buses.getParent(SfxBus)).toBe("master");

    buses.setLowPass(SfxBus, { enabled: true, cutoffHz: 600, resonance: 1.2 });
    buses.setReverb(WeaponsBus, { enabled: true, roomSize: 0.75, damping: 0.3, wet: 0.45 });

    const player = game.world.spawn(AudioPlayer({ clip, mode: "loop", volume: 1.0, bus: WeaponsBus }));
    game.frame(1 / 60);

    const voice = [...backend.voices.values()][0]!;
    expect(voice.busName).toBe("weapons");
    expect(voice.volume).toBeCloseTo(0.2, 5);
    expect(backend.buses.get("sfx")?.lowPass?.cutoffHz).toBe(600);
    expect(backend.buses.get("weapons")?.reverb?.wet).toBeCloseTo(0.45, 5);

    // Reroute player to UiBus live
    game.world.get(player, AudioPlayer)!.bus = UiBus;
    game.frame(1 / 60);
    expect(voice.busName).toBe("ui");
    expect(voice.volume).toBeCloseTo(0.8, 5);

    // Clear DSP effects
    buses.setLowPass(SfxBus, null);
    buses.setReverb(WeaponsBus, null);
    game.frame(1 / 60);
    expect(backend.buses.get("sfx")?.lowPass).toBeNull();
    expect(backend.buses.get("weapons")?.reverb).toBeNull();
  });

  it("loads #stream audio clips without decoding into JS RAM and routes native bus mixing", async () => {
    const calls: string[] = [];
    const mockNative = {
      isAvailable: () => true,
      uploadClip: () => true,
      loadClipFile: (_id: number, relPath: string, stream?: boolean) => {
        calls.push(`loadClipFile:${relPath}:${String(stream)}`);
        return { sampleRate: 48000, channels: 2, duration: 120 };
      },
      decodeWav: () => {
        throw new Error("should not decode streamed music into JS RAM");
      },
      configureBus: (name: string, parent: string | null, vol: number, muted: boolean) => {
        calls.push(`bus:${name}:${parent ?? "null"}:${vol.toFixed(2)}:${muted}`);
        return true;
      },
      setBusLowPass: (name: string, enabled: boolean, cutoff: number) => {
        if(enabled) calls.push(`lp:${name}:${cutoff}`);
        return true;
      },
      setBusReverb: (name: string, enabled: boolean, _room: number, _damp: number, wet: number) => {
        if(enabled) calls.push(`rev:${name}:${wet.toFixed(2)}`);
        return true;
      },
      play: (_vid: number, _cid: number, vol: number, _pitch: number, _pan: number, _loop: boolean, busName?: string) => {
        calls.push(`play:${busName}:${vol.toFixed(2)}`);
        return true;
      },
      updateVoice: () => {},
      isPlaying: () => true,
      stop: () => {},
      setPaused: () => {}
    };

    const nativeBackend = new NativeAudioBackend(mockNative);
    expect(nativeBackend.name).toBe("sdl-mixer");
    expect(nativeBackend.nativeBusMixing).toBe(true);

    const game = createGame()
      .use(AssetFeature)
      .use(TransformFeature)
      .insertResource(AudioBackendResource, nativeBackend)
      .use(AudioFeature);

    game.start();
    const assets = game.world.requireResource(AssetServer);
    const buses = game.world.requireResource(AudioBuses);
    const MusicBus = new AudioBus("music");
    buses.setVolume(MusicBus, 0.5);
    buses.setLowPass(MusicBus, { enabled: true, cutoffHz: 900 });

    const musicHandle = assets.load(AudioClip, "music/theme.ogg#stream");
    await Promise.resolve();
    game.frame(1 / 60);
    const clipData = game.world.requireResource(Assets(AudioClip)).get(musicHandle)!;
    expect(clipData.stream).toBe(true);
    expect(clipData.samples.length).toBe(0);

    game.world.spawn(AudioPlayer({ clip: musicHandle, mode: "loop", volume: 0.75, bus: MusicBus }));
    game.frame(1 / 60);

    expect(calls).toContain("loadClipFile:music/theme.ogg:true");
    expect(calls).toContain("bus:music:master:0.50:false");
    expect(calls).toContain("lp:music:900");
    // Native bus mixing passes raw player volume (0.75), not pre-multiplied by bus gain (0.375)
    expect(calls).toContain("play:music:0.75");
  });
});
