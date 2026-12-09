import { system } from "partsandpatterns/app";
import { Gizmos } from "partsandpatterns/diagnostics";
import { query } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { Time } from "partsandpatterns/time";
import { GlobalTransform } from "partsandpatterns/transform";
import { ARENA_HALF_H, ARENA_HALF_W, Orbiter2D, Player, Velocity2D } from "./components.ts";
import { animateGems } from "./gems.ts";

function drawCircleXY(
  gizmos: { line(a: [number, number, number], b: [number, number, number], c: Color): unknown },
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  color: Color,
  segments = 24
): void {
  const step = (Math.PI * 2) / segments;
  for(let i = 0; i < segments; i++) {
    const a0 = i * step;
    const a1 = (i + 1) * step;
    gizmos.line(
      [cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, cz],
      [cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, cz],
      color
    );
  }
}

export const drawGizmos = system(
  {
    time: Time,
    gizmos: Gizmos,
    players: query({ gt: GlobalTransform, v: Velocity2D }).where(Player),
    orbiters: query({ o: Orbiter2D })
  },
  ({ time, gizmos, players, orbiters }) => {
    // Arena frame
    gizmos.rect([0, 0, 20], ARENA_HALF_W * 2, ARENA_HALF_H * 2, Color.hex(0x38bdf8));

    // Orbit paths for drones
    const orbitColor = Color.linear(0.85, 0.25, 0.3, 0.55);
    for(const [, { o }] of orbiters) {
      const segments = 48;
      const step = (Math.PI * 2) / segments;
      for(let i = 0; i < segments; i++) {
        const a0 = i * step;
        const a1 = (i + 1) * step;
        gizmos.line(
          [o.centerX + Math.cos(a0) * o.radiusX, o.centerY + Math.sin(a0) * o.radiusY, 2],
          [o.centerX + Math.cos(a1) * o.radiusX, o.centerY + Math.sin(a1) * o.radiusY, 2],
          orbitColor
        );
      }
    }

    // Player pulse ring & facing ray
    const pulse = 42 + Math.sin(time.elapsed * 4) * 5;
    for(const [, { gt, v }] of players) {
      const m = gt.matrix.data;
      const px = m[12]!;
      const py = m[13]!;
      drawCircleXY(gizmos, px, py, 20, pulse, Color.hex(0x38bdf8), 28);
      gizmos.line(
        [px, py, 20],
        [px + v.facingX * 68, py + v.facingY * 68, 20],
        Color.hex(0xfacc15)
      );
    }
  }
).named("Sprites2D::gizmos").after(animateGems);
