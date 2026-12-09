import { system } from "partsandpatterns/app";
import { Gizmos } from "partsandpatterns/diagnostics";
import { Commands, mut, query } from "partsandpatterns/ecs";
import { DirectionalLight, PointLight } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { AccentLight, MOOD_PRESETS, SunLight } from "./mood.ts";

export const setupLighting = system(
  { commands: Commands },
  ({ commands }) => {
    // Shadow-casting directional light
    const [sx, sy, sz] = MOOD_PRESETS.day.sunDir;
    commands.spawn(
      SunLight(),
      DirectionalLight({
        color: MOOD_PRESETS.day.sunColor,
        illuminance: MOOD_PRESETS.day.sunIlluminance,
        shadows: true
      }),
      Transform.fromXYZ(sx, sy, sz).lookingAt(0, 0, 0)
    );

    // Orbiting accent point light
    commands.spawn(
      AccentLight(),
      PointLight({
        color: MOOD_PRESETS.day.pointColor,
        intensity: MOOD_PRESETS.day.pointIntensity,
        range: 14
      }),
      Transform.fromXYZ(0, 2.4, 2.5)
    );
  }
).named("MaterialsGallery::setupLighting");

export const animateAccentLight = system(
  {
    time: Time,
    gizmos: Gizmos,
    points: query({ t: mut(Transform), l: PointLight }).where(AccentLight)
  },
  ({ time, gizmos, points }) => {
    const elapsed = time.elapsed;

    // Sweep accent point light across the grid
    const lx = Math.cos(elapsed * 0.9) * 4.4;
    const ly = 2.1 + Math.sin(elapsed * 1.8) * 0.55;
    const lz = Math.sin(elapsed * 0.9) * 2.8;
    for(const [, { t, l }] of points) {
      t.position.set(lx, ly, lz);
      gizmos.sphere([lx, ly, lz], 0.2, l.color.toColor(), 14);
    }
  }
).named("MaterialsGallery::animateAccentLight");
