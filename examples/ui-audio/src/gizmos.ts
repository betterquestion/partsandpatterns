import { system } from "sdl-ts/app";
import { Gizmos } from "sdl-ts/diagnostics";
import { Color } from "sdl-ts/math";

export const drawBeaconGizmo = system(
  { gizmos: Gizmos },
  ({ gizmos }) => {
    gizmos.circle([0, 0.4, 0], 3.1, Color.srgb(0.28, 0.38, 0.52, 0.6), 48);
  }
).named("UiAudio::drawBeaconGizmo");
