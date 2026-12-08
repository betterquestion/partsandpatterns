import { system } from "sdl-ts/app";
import { Commands } from "sdl-ts/ecs";
import { Color } from "sdl-ts/math";
import { Camera2D } from "sdl-ts/render";
import { Transform } from "sdl-ts/transform";

export const setupCamera = system(
  { commands: Commands },
  ({ commands }) => {
    // Orthographic 2D camera (1 world unit = 1 pixel at zoom 1)
    commands.spawn(
      Camera2D({
        zoom: 1,
        clearColor: Color.srgb(0.05, 0.07, 0.12)
      }),
      Transform.fromXYZ(0, 0, 0)
    );
  }
).named("Sprites2D::setupCamera");
