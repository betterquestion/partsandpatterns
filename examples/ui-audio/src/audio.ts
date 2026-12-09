import { system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { AudioClip, createChordClip, createToneClip } from "partsandpatterns/audio";
import { mut } from "partsandpatterns/ecs";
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
