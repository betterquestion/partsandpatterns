import { system } from "partsandpatterns/app";
import { AudioListener } from "partsandpatterns/audio";
import { Commands } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { camera3D } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

export const setupCamera = system(
  { commands: Commands },
  ({ commands }) => {
    // 3D Camera with AudioListener
    commands.spawn(
      AudioListener(),
      camera3D({
        transform: Transform.fromXYZ(0, 3.6, 7.2).lookingAt(0, 0.3, 0),
        clearColor: Color.srgb(0.06, 0.08, 0.13)
      })
    );
  }
).named("UiAudio::setupCamera");
