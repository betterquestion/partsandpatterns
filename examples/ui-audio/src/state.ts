import type { AudioClipData } from "partsandpatterns/audio";
import { defineResource, type Handle } from "partsandpatterns/ecs";

export interface AudioDemoState {
  clicks: number,
  chimeClip: Handle<AudioClipData> | null,
  pingClip: Handle<AudioClipData> | null
}

export const DemoState = defineResource<AudioDemoState>("AudioDemoState", () => ({
  clicks: 0,
  chimeClip: null,
  pingClip: null
}));
