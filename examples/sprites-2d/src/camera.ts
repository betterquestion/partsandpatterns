import { system } from "partsandpatterns/app";
import { Commands } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { Camera2D } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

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
