import { system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { Commands, mut, query } from "partsandpatterns/ecs";
import { Color, Quat } from "partsandpatterns/math";
import { Sprite, Texture } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { Orbiter2D } from "./components.ts";
import { playerControl } from "./player.ts";
import { makeDroneTexture } from "./textures.ts";

export const setupDrones = system(
  { textures: Assets(Texture), commands: Commands },
  ({ textures, commands }) => {
    const droneTex = textures.add(makeDroneTexture());

    // Orbiting patrol drones (Z = 4)
    const drones: Array<{ cx: number, cy: number, rx: number, ry: number, speed: number, phase: number }> = [
      { cx: 0, cy: 0, rx: 280, ry: 150, speed: 1.1, phase: 0 },
      { cx: 0, cy: 0, rx: 280, ry: 150, speed: 1.1, phase: Math.PI },
      { cx: -280, cy: 0, rx: 110, ry: 110, speed: -1.65, phase: 0.5 },
      { cx: 280, cy: 0, rx: 110, ry: 110, speed: 1.65, phase: 2.1 }
    ];
    for(const d of drones) {
      commands.spawn(
        Sprite({
          texture: droneTex,
          width: 44,
          height: 44,
          color: Color.white()
        }),
        Transform.fromXYZ(d.cx + Math.cos(d.phase) * d.rx, d.cy + Math.sin(d.phase) * d.ry, 4),
        Orbiter2D({
          centerX: d.cx,
          centerY: d.cy,
          radiusX: d.rx,
          radiusY: d.ry,
          speed: d.speed,
          phase: d.phase
        })
      );
    }
  }
).named("Sprites2D::setupDrones");

export const animateDrones = system(
  {
    time: Time,
    orbiters: query({ o: Orbiter2D, t: mut(Transform) })
  },
  ({ time, orbiters }) => {
    const elapsed = time.elapsed;
    for(const [, { o, t }] of orbiters) {
      const angle = o.phase + elapsed * o.speed;
      t.position.set(
        o.centerX + Math.cos(angle) * o.radiusX,
        o.centerY + Math.sin(angle) * o.radiusY,
        4
      );
      const q = Quat.fromAxisAngle([0, 0, 1], angle * 1.5);
      t.rotation.set(q.x, q.y, q.z, q.w);
    }
  }
).named("Sprites2D::animateDrones").after(playerControl);
