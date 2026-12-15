import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveNativeHostArtifact } from "../src/native/index.ts";

interface NativeAudioTestResult {
  readonly sequentialPlaysSucceeded: number,
  readonly activeVoicesAfterSequentialDrain: number,
  readonly pauseFrameBefore: number,
  readonly pauseFrameMid: number,
  readonly pauseFrameAfterHold: number,
  readonly pauseFrameAfterResume: number,
  readonly stereoHardLeftPeakL: number,
  readonly stereoHardLeftPeakR: number,
  readonly stereoMovedRightPeakL: number,
  readonly stereoMovedRightPeakR: number,
  readonly stereoMovedFrameBefore: number,
  readonly stereoMovedFrameAfter: number,
  readonly stereoChunkRenders: number,
  readonly multichannelPeakL: number,
  readonly multichannelPeakR: number,
  readonly loopDisabledFinished: boolean,
  readonly recycledEntityVoiceSurvived: boolean
}

describe("partsandpatterns/audio native SDL3 mixer", () => {
  it("reclaims >64 sequential one-shots, preserves pause position, updates live pan, clamps stereo pan, and downmixes multichannel audio", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-audio-native-"));

    try {
      const entryTs = join(tmp, "audio_app.ts");
      const bundleJs = join(tmp, "audio_app.bundle.js");
      const coreSrc = join(import.meta.dir, "..", "src");

      writeFileSync(
        entryTs,
        `
import { createGame, mountNativeApp, Update, system } from "${join(coreSrc, "app", "index.ts")}";
import { AssetFeature, AssetServer } from "${join(coreSrc, "assets", "index.ts")}";
import {
  AudioClip,
  AudioFeature,
  AudioPlayer,
  createToneClip,
  type NativeHostAudioBinding
} from "${join(coreSrc, "audio", "index.ts")}";
import { getNativeHostGlobal } from "${join(coreSrc, "platform", "index.ts")}";
import { TransformFeature } from "${join(coreSrc, "transform", "index.ts")}";

function getAudio(): NativeHostAudioBinding {
  const host = getNativeHostGlobal() as (ReturnType<typeof getNativeHostGlobal> & { audio?: NativeHostAudioBinding }) | undefined;
  if(!host?.audio || !host.audio.isAvailable()) {
    throw new Error("Native SDL3 audio binding unavailable");
  }
  return host.audio;
}

let phase = 0;
let phaseFrame = 0;
let seqIndex = 0;
let sequentialPlaysSucceeded = 0;
let activeVoicesAfterSequentialDrain = -1;

let pauseFrameBefore = -1;
let pauseFrameMid = -1;
let pauseFrameAfterHold = -1;
let pauseFrameAfterResume = -1;

let stereoHardLeftPeakL = -1;
let stereoHardLeftPeakR = -1;
let stereoMovedRightPeakL = -1;
let stereoMovedRightPeakR = -1;
let stereoMovedFrameBefore = -1;
let stereoMovedFrameAfter = -1;
let stereoChunkRenders = 0;

let multichannelPeakL = -1;
let multichannelPeakR = -1;

let loopDisabledFinished = false;
let recycledEntityVoiceSurvived = false;
let recycledEntity = -1;
let ecsClipHandle = 0;

const SHORT_CLIP_ID = 9001;
const LONG_MONO_CLIP_ID = 9002;
const STEREO_DC_CLIP_ID = 9003;
const QUAD_CLIP_ID = 9004;

const PAUSE_VOICE_ID = 5001;
const STEREO_VOICE_ID = 5002;
const QUAD_VOICE_ID = 5003;
const LOOP_VOICE_ID = 5004;

const game = createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(AudioFeature)
  .addSystem(Update, system({ assets: AssetServer }, ({ assets }) => {
    const audio = getAudio();

    if(phase === 0) {
      // Upload test clips directly to native mixer
      const shortSamples = new Float32Array(240); // 5ms at 48kHz
      shortSamples.fill(0.5);
      for(let id = 500; id < 800; id++) {
        if(!audio.uploadClip(id, shortSamples, 48000, 1) || !audio.freeClip(id) || audio.freeClip(id)) {
          throw new Error("Clip slot recycling failed at " + id);
        }
      }
      audio.uploadClip(SHORT_CLIP_ID, shortSamples, 48000, 1);

      const longMono = new Float32Array(48000 * 2); // 2s at 48kHz
      for(let i = 0; i < longMono.length; i++) {
        longMono[i] = Math.sin((i / 48000) * 440 * Math.PI * 2) * 0.5;
      }
      audio.uploadClip(LONG_MONO_CLIP_ID, longMono, 48000, 1);

      const stereoDc = new Float32Array(48000 * 2 * 2); // 2s stereo constant 0.8
      stereoDc.fill(0.8);
      audio.uploadClip(STEREO_DC_CLIP_ID, stereoDc, 48000, 2);

      const quadFrames = 48000;
      const quadSamples = new Float32Array(quadFrames * 4);
      for(let i = 0; i < quadFrames; i++) {
        // Signal ONLY in rear channels (ch2=0.8, ch3=0.4)
        quadSamples[i * 4 + 0] = 0.0;
        quadSamples[i * 4 + 1] = 0.0;
        quadSamples[i * 4 + 2] = 0.8;
        quadSamples[i * 4 + 3] = 0.4;
      }
      audio.uploadClip(QUAD_CLIP_ID, quadSamples, 48000, 4);

      ecsClipHandle = assets.add(AudioClip, createToneClip(440, 2.0));
      phase = 1;
      phaseFrame = 0;
      return;
    }

    // Phase 1: >64 sequential one-shot plays without explicit stop()
    if(phase === 1) {
      if(seqIndex < 80) {
        // Play in small batches and let SDL dummy driver drain between batches
        if(seqIndex === 0 || (audio.getActiveVoiceCount?.() ?? 0) < 32) {
          for(let b = 0; b < 8 && seqIndex < 80; b++) {
            const ok = audio.play(1000 + seqIndex, SHORT_CLIP_ID, 0.5, 1.0, 0.0, false);
            if(ok) sequentialPlaysSucceeded++;
            seqIndex++;
          }
        }
        return;
      }
      const active = audio.getActiveVoiceCount?.() ?? -1;
      if(active === 0 || phaseFrame > 120) {
        activeVoicesAfterSequentialDrain = active;
        audio.play(PAUSE_VOICE_ID, LONG_MONO_CLIP_ID, 0.8, 1.0, 0.0, false);
        phase = 2;
        phaseFrame = 0;
      }
      phaseFrame++;
      return;
    }

    // Phase 2: Wait for voice to advance, then pause
    if(phase === 2) {
      const diag = audio.getVoiceDiagnostics?.(PAUSE_VOICE_ID);
      if(diag && diag.frameCursor > 512) {
        audio.pauseVoice?.(PAUSE_VOICE_ID);
        const afterPause = audio.getVoiceDiagnostics?.(PAUSE_VOICE_ID);
        pauseFrameBefore = afterPause ? afterPause.frameCursor : -1;
        phase = 3;
        phaseFrame = 0;
      }
      phaseFrame++;
      return;
    }

    // Phase 3: Hold paused for several frames and verify frameCursor stays frozen
    if(phase === 3) {
      phaseFrame++;
      const diag = audio.getVoiceDiagnostics?.(PAUSE_VOICE_ID);
      if(phaseFrame === 3 && diag) {
        pauseFrameMid = diag.frameCursor;
      }
      if(phaseFrame >= 8 && diag) {
        pauseFrameAfterHold = diag.frameCursor;
        audio.resumeVoice?.(PAUSE_VOICE_ID);
        phase = 4;
        phaseFrame = 0;
      }
      return;
    }

    // Phase 4: Verify resume continues advancing from paused position
    if(phase === 4) {
      phaseFrame++;
      const diag = audio.getVoiceDiagnostics?.(PAUSE_VOICE_ID);
      if(diag && diag.frameCursor > pauseFrameAfterHold + 256) {
        pauseFrameAfterResume = diag.frameCursor;
        audio.stop(PAUSE_VOICE_ID);
        audio.play(STEREO_VOICE_ID, STEREO_DC_CLIP_ID, 1.0, 1.0, -1.0, true);
        phase = 5;
        phaseFrame = 0;
      }
      return;
    }

    // Phase 5: Hard-left stereo pan (verify no +3dB boost) then move pan dynamically to hard-right
    if(phase === 5) {
      phaseFrame++;
      const diag = audio.getVoiceDiagnostics?.(STEREO_VOICE_ID);
      if(diag && diag.chunkRenders >= 2) {
        stereoHardLeftPeakL = diag.lastPeakL;
        stereoHardLeftPeakR = diag.lastPeakR;
        stereoMovedFrameBefore = diag.frameCursor;
        audio.updateVoice(STEREO_VOICE_ID, 1.0, 1.0, 1.0, true);
        phase = 6;
        phaseFrame = 0;
      }
      return;
    }

    // Phase 6: Verify live pan update took effect without restarting voice
    if(phase === 6) {
      phaseFrame++;
      const diag = audio.getVoiceDiagnostics?.(STEREO_VOICE_ID);
      if(diag && diag.frameCursor > stereoMovedFrameBefore + 1024 && diag.lastPeakR > 0.5) {
        stereoMovedRightPeakL = diag.lastPeakL;
        stereoMovedRightPeakR = diag.lastPeakR;
        stereoMovedFrameAfter = diag.frameCursor;
        stereoChunkRenders = diag.chunkRenders;
        audio.stop(STEREO_VOICE_ID);
        audio.play(QUAD_VOICE_ID, QUAD_CLIP_ID, 1.0, 1.0, 0.0, false);
        phase = 7;
        phaseFrame = 0;
      }
      return;
    }

    // Phase 7: Verify 4-channel downmix preserves rear channels without clipping
    if(phase === 7) {
      phaseFrame++;
      const diag = audio.getVoiceDiagnostics?.(QUAD_VOICE_ID);
      if(diag && diag.chunkRenders >= 1) {
        multichannelPeakL = diag.lastPeakL;
        multichannelPeakR = diag.lastPeakR;
        audio.stop(QUAD_VOICE_ID);
        audio.play(LOOP_VOICE_ID, SHORT_CLIP_ID, 0.5, 1.0, 0.0, true);
        phase = 8;
        phaseFrame = 0;
      }
      return;
    }

    // Phase 8: Toggle loop=false on active looping voice and verify it finishes
    if(phase === 8) {
      phaseFrame++;
      if(phaseFrame === 2) {
        audio.updateVoice(LOOP_VOICE_ID, 0.5, 1.0, 0.0, false);
      } else if(phaseFrame > 2 && !audio.isPlaying(LOOP_VOICE_ID)) {
        loopDisabledFinished = true;
        // Phase 9: Test ECS AudioFeature recycled entity on real NativeAudioBackend
        const first = game.world.spawn(AudioPlayer({ clip: ecsClipHandle, mode: "loop" }));
        recycledEntity = first;
        phase = 9;
        phaseFrame = 0;
      }
      return;
    }

    if(phase === 9) {
      phaseFrame++;
      if(phaseFrame === 2) {
        game.world.despawn(recycledEntity);
        recycledEntity = game.world.spawn(AudioPlayer({ clip: ecsClipHandle, mode: "loop" }));
      } else if(phaseFrame === 5) {
        recycledEntityVoiceSurvived = (audio.getActiveVoiceCount?.() ?? 0) >= 1 && game.world.alive(recycledEntity);
        phase = 10;
      }
    }
  }));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  console.log(JSON.stringify({
    sequentialPlaysSucceeded,
    activeVoicesAfterSequentialDrain,
    pauseFrameBefore,
    pauseFrameMid,
    pauseFrameAfterHold,
    pauseFrameAfterResume,
    stereoHardLeftPeakL,
    stereoHardLeftPeakR,
    stereoMovedRightPeakL,
    stereoMovedRightPeakR,
    stereoMovedFrameBefore,
    stereoMovedFrameAfter,
    stereoChunkRenders,
    multichannelPeakL,
    multichannelPeakR,
    loopDisabledFinished,
    recycledEntityVoiceSurvived
  }));
};
`,
        "utf8"
      );

      const buildRes = await Bun.build({
        entrypoints: [entryTs],
        outdir: tmp,
        naming: "audio_app.bundle.js",
        target: "browser",
        format: "iife"
      });
      expect(buildRes.success).toBe(true);

      const proc = Bun.spawnSync(
        [artifact.path, "--width", "160", "--height", "120", "--frames", "180", "--max-fps", "200", "--app", bundleJs],
        {
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...process.env,
            SDL_VIDEODRIVER: "dummy",
            SDL_AUDIODRIVER: "dummy",
            SDL_AUDIO_DUMMY_TIMESCALE: "0.05"
          }
        }
      );

      const stderr = proc.stderr.toString("utf8");
      const stdout = proc.stdout.toString("utf8").trim();
      expect(proc.exitCode, `native host failed:\n${stderr}\nstdout:\n${stdout}`).toBe(0);

      const lines = stdout.split("\n").filter(Boolean);
      const result = JSON.parse(lines[lines.length - 1]!) as NativeAudioTestResult;

      // 1. >64 sequential one-shot plays succeed and reclaim all voice slots
      expect(result.sequentialPlaysSucceeded).toBe(80);
      expect(result.activeVoicesAfterSequentialDrain).toBe(0);

      // 2. Pause preserves frameCursor and resume advances from that exact cursor
      expect(result.pauseFrameBefore).toBeGreaterThan(512);
      expect(result.pauseFrameMid).toBe(result.pauseFrameBefore);
      expect(result.pauseFrameAfterHold).toBe(result.pauseFrameBefore);
      expect(result.pauseFrameAfterResume).toBeGreaterThan(result.pauseFrameAfterHold);

      // 3. Stereo hard pan has no +3dB boost (<= 0.8, not 0.8 * sqrt(2) = 1.13)
      expect(result.stereoHardLeftPeakL).toBeCloseTo(0.8, 2);
      expect(result.stereoHardLeftPeakR).toBeCloseTo(0.0, 2);

      // 4. Moving pan dynamically shifts output L -> R while continuing playback
      expect(result.stereoMovedRightPeakL).toBeCloseTo(0.0, 2);
      expect(result.stereoMovedRightPeakR).toBeCloseTo(0.8, 2);
      expect(result.stereoMovedFrameAfter).toBeGreaterThan(result.stereoMovedFrameBefore);
      expect(result.stereoChunkRenders).toBeGreaterThan(2);

      // 5. Multichannel (4ch) downmix preserves rear channels [0, 0, 0.8, 0.4] without clipping
      expect(result.multichannelPeakL).toBeGreaterThan(0.2);
      expect(result.multichannelPeakL).toBeLessThanOrEqual(0.8);
      expect(result.multichannelPeakR).toBeGreaterThan(0.1);
      expect(result.multichannelPeakR).toBeLessThan(result.multichannelPeakL);

      // 6. Disabling loop on an active voice allows it to finish and reclaim
      expect(result.loopDisabledFinished).toBe(true);

      // 7. Recycled ECS entity keeps its new native voice alive
      expect(result.recycledEntityVoiceSurvived).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("decodes OGG/MP3/FLAC, streams music from disk via #stream, and applies hierarchical buses & DSP in SDL3_mixer", async () => {
    const artifact = resolveNativeHostArtifact();
    const coreSrc = join(import.meta.dir, "..", "src");
    const tmp = mkdtempSync(join(tmpdir(), "pp-audio-mixer-native-"));
    try {
      const assetsDir = join(tmp, "assets");
      mkdirSync(assetsDir, { recursive: true });

      const hasFfmpeg = Bun.spawnSync(["ffmpeg", "-version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
      const formats: string[] = [];
      if(hasFfmpeg) {
        for(const [ext, args] of [
          ["ogg", ["-c:a", "libvorbis", "-q:a", "4"]],
          ["mp3", ["-c:a", "libmp3lame", "-b:a", "128k"]],
          ["flac", ["-c:a", "flac"]]
        ] as const) {
          const outPath = join(assetsDir, `tone.${ext}`);
          const res = Bun.spawnSync(
            ["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4:sample_rate=48000", ...args, outPath],
            { stdout: "ignore", stderr: "ignore" }
          );
          if(res.exitCode === 0) {
            formats.push(ext);
          }
        }
      }

      const appTs = join(tmp, "app.ts");
      const appJs = join(tmp, "app.js");
      writeFileSync(
        appTs,
        `
import { createGame, mountNativeApp, Update, system } from "${join(coreSrc, "app/index.ts").replace(/\\\\/g, "/")}";
import { AssetFeature, AssetServer } from "${join(coreSrc, "assets/index.ts").replace(/\\\\/g, "/")}";
import {
  AudioBus,
  AudioBuses,
  AudioClip,
  AudioFeature,
  AudioPlayer,
  createToneClip,
  type NativeHostAudioBinding
} from "${join(coreSrc, "audio/index.ts").replace(/\\\\/g, "/")}";
import { TransformFeature } from "${join(coreSrc, "transform/index.ts").replace(/\\\\/g, "/")}";
import { getNativeHostGlobal } from "${join(coreSrc, "platform/index.ts").replace(/\\\\/g, "/")}";

const host = getNativeHostGlobal() as unknown as {
  audio: NativeHostAudioBinding,
  fs: { readAssetBytes(path: string): Uint8Array }
};

const formats = ${JSON.stringify(formats)};
const decodedInfo: Record<string, { sampleRate: number, channels: number, samples: number }> = {};
for (const ext of formats) {
  const bytes = host.fs.readAssetBytes("tone." + ext);
  const dec = host.audio.decode!(bytes);
  decodedInfo[ext] = { sampleRate: dec.sampleRate, channels: dec.channels, samples: dec.samples.length };
}

const SfxBus = new AudioBus("sfx");
const WeaponsBus = new AudioBus("weapons", SfxBus);
const MusicBus = new AudioBus("music");

const game = createGame()
  .use(AssetFeature)
  .use(TransformFeature)
  .use(AudioFeature);

let frame = 0;
let musicHandle: ReturnType<typeof assetsLoad> | null = null;
let toneHandle: ReturnType<typeof assetsAdd> | null = null;
function assetsLoad(s: InstanceType<typeof AssetServer>, p: string) { return s.load(AudioClip, p); }
function assetsAdd(s: InstanceType<typeof AssetServer>) { return s.add(AudioClip, createToneClip(440, 0.5)); }

game.addSystem(
  Update,
  system({}, () => {
    frame++;
    const assets = game.world.requireResource(AssetServer);
    const buses = game.world.requireResource(AudioBuses);
    if (frame === 1) {
      buses.setVolume(SfxBus, 0.5);
      buses.setVolume(WeaponsBus, 0.5);
      buses.setLowPass(SfxBus, { enabled: true, cutoffHz: 800, resonance: 1.0 });
      buses.setReverb(WeaponsBus, { enabled: true, roomSize: 0.7, damping: 0.4, wet: 0.35 });
      toneHandle = assetsAdd(assets);
      game.world.spawn(AudioPlayer({ clip: toneHandle, mode: "loop", volume: 0.8, bus: WeaponsBus }));
      if (formats.includes("ogg")) {
        musicHandle = assetsLoad(assets, "tone.ogg#stream");
      }
    }
    if (frame === 4 && musicHandle !== null) {
      game.world.spawn(AudioPlayer({ clip: musicHandle, mode: "loop", volume: 0.6, bus: MusicBus }));
    }
    if (frame === 12) {
      const decoders = host.audio.getDecoders ? host.audio.getDecoders() : [];
      const weaponsDiag = host.audio.getBusDiagnostics ? host.audio.getBusDiagnostics("weapons") : null;
      const sfxDiag = host.audio.getBusDiagnostics ? host.audio.getBusDiagnostics("sfx") : null;
      const musicDiag = host.audio.getBusDiagnostics ? host.audio.getBusDiagnostics("music") : null;
      console.log(JSON.stringify({
        decoders,
        decodedInfo,
        activeVoices: host.audio.getActiveVoiceCount ? host.audio.getActiveVoiceCount() : 0,
        weaponsDiag,
        sfxDiag,
        musicDiag
      }));
    }
  })
);

mountNativeApp(game);
`
      );

      const bundle = await Bun.build({
        entrypoints: [appTs],
        outdir: tmp,
        naming: "app.js",
        target: "browser",
        format: "iife"
      });
      expect(bundle.success).toBe(true);

      const proc = Bun.spawnSync(
        [artifact.path, "--app", appJs, "--assets", assetsDir, "--frames", "14", "--max-fps", "60"],
        {
          env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" },
          stdout: "pipe",
          stderr: "pipe"
        }
      );

      const stderr = proc.stderr.toString("utf8");
      const stdout = proc.stdout.toString("utf8").trim();
      expect(proc.exitCode, `native host failed:\n${stderr}\nstdout:\n${stdout}`).toBe(0);

      const lines = stdout.split("\n").filter(Boolean);
      const res = JSON.parse(lines[lines.length - 1]!) as {
        decoders: string[],
        decodedInfo: Record<string, { sampleRate: number, channels: number, samples: number }>,
        activeVoices: number,
        weaponsDiag: { parentName: string, effectiveGain: number, reverbEnabled: boolean } | null,
        sfxDiag: { parentName: string, lowpassEnabled: boolean, lowpassCutoffHz: number } | null,
        musicDiag: { name: string, parentName: string } | null
      };

      expect(res.decoders.some(d => d.includes("WAV"))).toBe(true);
      expect(res.decoders.some(d => d.includes("VORBIS") || d.includes("OGG"))).toBe(true);
      expect(res.decoders.some(d => d.includes("MP3"))).toBe(true);
      expect(res.decoders.some(d => d.includes("FLAC"))).toBe(true);

      for(const ext of formats) {
        expect(res.decodedInfo[ext]?.sampleRate).toBe(48000);
        expect(res.decodedInfo[ext]?.samples).toBeGreaterThan(10000);
      }

      expect(res.weaponsDiag?.parentName).toBe("sfx");
      expect(res.weaponsDiag?.effectiveGain).toBeCloseTo(0.25, 2);
      expect(res.weaponsDiag?.reverbEnabled).toBe(true);
      expect(res.sfxDiag?.parentName).toBe("master");
      expect(res.sfxDiag?.lowpassEnabled).toBe(true);
      expect(res.sfxDiag?.lowpassCutoffHz).toBeCloseTo(800, 1);
      if(formats.includes("ogg")) {
        expect(res.musicDiag?.name).toBe("music");
        expect(res.activeVoices).toBeGreaterThanOrEqual(2);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
