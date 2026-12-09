import { system } from "partsandpatterns/app";
import { Gizmos } from "partsandpatterns/diagnostics";
import { Color } from "partsandpatterns/math";

export const drawBeaconGizmo = system(
  { gizmos: Gizmos },
  ({ gizmos }) => {
    gizmos.circle([0, 0.4, 0], 3.1, Color.srgb(0.28, 0.38, 0.52, 0.6), 48);
  }
).named("UiAudio::drawBeaconGizmo");
