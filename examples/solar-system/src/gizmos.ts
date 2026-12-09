import { system } from "partsandpatterns/app";
import { Gizmos } from "partsandpatterns/diagnostics";
import { query } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { GlobalTransform } from "partsandpatterns/transform";
import { PlanetMarker } from "./components.ts";

export const drawOrbitalGizmos = system(
  {
    gizmos: Gizmos,
    planets: query({ gt: GlobalTransform }).where(PlanetMarker)
  },
  ({ gizmos, planets }) => {
    // Draw orbital rings
    gizmos.circle([0, 0, 0], 2.4, Color.hex(0x334155), 48);
    gizmos.circle([0, 0, 0], 4.4, Color.hex(0x334155), 64);
    gizmos.circle([0, 0, 0], 6.8, Color.hex(0x334155), 72);

    // Draw subtle vertical marker rays above each planet
    for(const [, { gt }] of planets) {
      const m = gt.matrix.data;
      gizmos.ray([m[12]!, m[13]!, m[14]!], [0, 1, 0], 1.1, Color.hex(0x475569));
    }
  }
).named("solar::gizmos");
