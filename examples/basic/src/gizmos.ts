import { system } from "partsandpatterns/app";
import { Gizmos } from "partsandpatterns/diagnostics";
import { Color } from "partsandpatterns/math";

export const drawGizmos = system(
  { gizmos: Gizmos },
  ({ gizmos }) => {
    // Draw immediate-mode Gizmos overlay
    gizmos.axes([0, -0.78, 0], 2.5);
    gizmos.circle([0, -0.78, 0], 2.0, Color.hex(0x475569), 36);
    gizmos.box([0, 0.6, 0], [0.85, 0.85, 0.85], Color.hex(0x22c55e));
  }
).named("basic::drawGizmos");
