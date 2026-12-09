import { system } from "partsandpatterns/app";
import { Commands, mut } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { AmbientLight, DirectionalLight, PointLight } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

export const setupLighting = system(
  { commands: Commands, ambient: mut(AmbientLight) },
  ({ commands, ambient }) => {
    ambient.color = Color.hex(0x1e293b);
    ambient.brightness = 0.25;

    // Subtle rim directional light + bright solar point light at the origin
    commands.spawn(
      DirectionalLight({ color: Color.hex(0x64748b), illuminance: 1800, shadows: false }),
      Transform.lookingAt(0.3, -1.0, -0.5)
    );
    commands.spawn(
      PointLight({ color: Color.hex(0xfde68a), intensity: 4500, range: 30 }),
      Transform.fromXYZ(0, 0, 0)
    );
  }
).named("solar::setupLighting");
