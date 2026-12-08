import { system } from "sdl-ts/app";
import { Commands } from "sdl-ts/ecs";
import { Color } from "sdl-ts/math";
import { camera3D } from "sdl-ts/render";
import { Transform } from "sdl-ts/transform";

export const setupCamera = system(
  { commands: Commands },
  ({ commands }) => {
    commands.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 7.5, 11.5).lookingAt(0, 0, 0),
        projection: { type: "perspective", fovY: Math.PI / 3.2, near: 0.1, far: 150 },
        clearColor: Color.hex(0x030712),
        tonemapping: "aces"
      })
    );
  }
).named("solar::setupCamera");
