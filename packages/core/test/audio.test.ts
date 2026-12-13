import { describe, expect, it } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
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
  SpatialAudio
} from "../src/audio/index.ts";
import { AppLifecyclePhase, PlatformResource } from "../src/platform/index.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";

describe("partsandpatterns/audio", () => {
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
    game.world.spawn(AudioListener(), Transform.fromXYZ(0, 0, 0));
    const emitter = game.world.spawn(
      AudioPlayer({ clip, mode: "despawn", volume: 0.8, bus: AudioBus.Sfx }),
      SpatialAudio({ minDistance: 1, maxDistance: 20, rolloff: 1 }),
      Transform.fromXYZ(4, 0, 0)
    );

    game.frame(1 / 60);

    expect(backend.uploadedClips.has(clip)).toBe(true);
    const voice = backend.voices.get(emitter);
    expect(voice).toBeDefined();
    expect(voice!.pan).toBeCloseTo(1, 2);
    expect(voice!.volume).toBeGreaterThan(0);
    expect(voice!.volume).toBeLessThan(0.8);

    // Muting sfx bus drops effective volume to 0
    buses.setMuted(AudioBus.Sfx, true);
    game.frame(1 / 60);
    expect(backend.voices.get(emitter)!.volume).toBe(0);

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
    backend.finishVoice(emitter);
    game.frame(1 / 60);
    expect(game.world.alive(emitter)).toBe(false);
    expect(backend.voices.has(emitter)).toBe(false);
  });
});
