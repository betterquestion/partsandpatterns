import { system } from "sdl-ts/app";
import { Commands } from "sdl-ts/ecs";
import { Color } from "sdl-ts/math";
import { DirectionalLight } from "sdl-ts/render";
import { Transform } from "sdl-ts/transform";

export const setupLighting = system(
  { commands: Commands },
  ({ commands }) => {
    // Shadow-casting directional light
    commands.spawn(
      DirectionalLight({
        color: Color.linear(1.0, 0.96, 0.9),
        illuminance: 14500,
        shadows: true
      }),
      Transform.fromXYZ(5, 8, 5).lookingAt(0, 0, 0)
    );
  }
).named("UiAudio::setupLighting");
