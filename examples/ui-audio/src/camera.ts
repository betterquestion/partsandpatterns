import { system } from "sdl-ts/app";
import { AudioListener } from "sdl-ts/audio";
import { Commands } from "sdl-ts/ecs";
import { Color } from "sdl-ts/math";
import { camera3D } from "sdl-ts/render";
import { Transform } from "sdl-ts/transform";

export const setupCamera = system(
  { commands: Commands },
  ({ commands }) => {
    // 3D Camera with AudioListener
    commands.spawn(
      AudioListener(),
      ...camera3D({
        transform: Transform.fromXYZ(0, 3.6, 7.2).lookingAt(0, 0.3, 0),
        clearColor: Color.srgb(0.06, 0.08, 0.13)
      })
    );
  }
).named("UiAudio::setupCamera");
