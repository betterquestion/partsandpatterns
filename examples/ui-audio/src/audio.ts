import { system } from "sdl-ts/app";
import { Assets } from "sdl-ts/assets";
import { AudioClip, createChordClip, createToneClip } from "sdl-ts/audio";
import { mut } from "sdl-ts/ecs";
import { DemoState } from "./state.ts";

export const setupAudioClips = system(
  {
    clips: Assets(AudioClip),
    state: mut(DemoState)
  },
  ({ clips, state }) => {
    // Procedural audio clips (chime chord, crisp ping, soft spatial hum)
    state.chimeClip = clips.add(createChordClip([523.25, 659.25, 783.99], 0.35, { waveform: "sine", gain: 0.35 }));
    state.pingClip = clips.add(createToneClip(880, 0.14, { waveform: "triangle", gain: 0.3 }));
  }
).named("UiAudio::setupAudioClips");
