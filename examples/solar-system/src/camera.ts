import { system } from "partsandpatterns/app";
import { Commands } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { camera3D } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

export const setupCamera = system(
  { commands: Commands },
  ({ commands }) => {
    commands.spawn(
      camera3D({
        transform: Transform.fromXYZ(0, 7.5, 11.5).lookingAt(0, 0, 0),
        projection: { type: "perspective", fovY: Math.PI / 3.2, near: 0.1, far: 150 },
        clearColor: Color.hex(0x030712),
        tonemapping: "aces"
      })
    );
  }
).named("solar::setupCamera");
