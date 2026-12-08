import { system } from "sdl-ts/app";
import { Commands, mut } from "sdl-ts/ecs";
import { Color } from "sdl-ts/math";
import { AmbientLight, DirectionalLight, PointLight } from "sdl-ts/render";
import { Transform } from "sdl-ts/transform";

export const setupLighting = system(
  { commands: Commands, ambient: mut(AmbientLight) },
  ({ commands, ambient }) => {
    ambient.color = Color.hex(0x334155);
    ambient.brightness = 0.45;

    // Warm key directional light + cool point light
    commands.spawn(
      DirectionalLight({ color: Color.srgb(1.0, 0.96, 0.9), illuminance: 14000, shadows: true }),
      Transform.lookingAt(-0.5, -1.0, -0.4)
    );
    commands.spawn(
      PointLight({ color: Color.hex(0x38bdf8), intensity: 1200, range: 14 }),
      Transform.fromXYZ(2.5, 2.5, 2.5)
    );
  }
).named("basic::setupLighting");
