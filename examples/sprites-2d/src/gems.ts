import { system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { Commands, mut, query } from "partsandpatterns/ecs";
import { Color, Quat } from "partsandpatterns/math";
import { Sprite, Texture } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { Gem } from "./components.ts";
import { animateDrones } from "./drones.ts";
import { makeGemTexture } from "./textures.ts";

export const setupGems = system(
  { textures: Assets(Texture), commands: Commands },
  ({ textures, commands }) => {
    const gemTex = textures.add(makeGemTexture());

    // Collectible gems arranged around the arena (Z = 0)
    const gemCoords: Array<[number, number]> = [
      [-380, 170],
      [380, 170],
      [-380, -170],
      [380, -170],
      [0, 210],
      [0, -210],
      [-230, 0],
      [230, 0]
    ];
    for(let i = 0; i < gemCoords.length; i++) {
      const [gx, gy] = gemCoords[i]!;
      commands.spawn(
        Sprite({
          texture: gemTex,
          width: 38,
          height: 38,
          color: Color.white()
        }),
        Transform.fromXYZ(gx, gy, 0),
        Gem({ baseX: gx, baseY: gy, phase: i * 0.85 })
      );
    }
  }
).named("Sprites2D::setupGems");

export const animateGems = system(
  {
    time: Time,
    gems: query({ g: Gem, t: mut(Transform) })
  },
  ({ time, gems }) => {
    const elapsed = time.elapsed;
    for(const [, { g, t }] of gems) {
      const bob = Math.sin(elapsed * 2.6 + g.phase) * 8;
      const spin = Math.sin(elapsed * 1.4 + g.phase) * 0.28;
      t.position.set(g.baseX, g.baseY + bob, 0);
      const q = Quat.fromAxisAngle([0, 0, 1], spin);
      t.rotation.set(q.x, q.y, q.z, q.w);
    }
  }
).named("Sprites2D::animateGems").after(animateDrones);
