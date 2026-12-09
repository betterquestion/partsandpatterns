import { system } from "partsandpatterns/app";
import { Commands } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { DirectionalLight } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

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
