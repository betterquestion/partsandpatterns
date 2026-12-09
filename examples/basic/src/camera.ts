import { system } from "partsandpatterns/app";
import { Commands, Component, f32, mut, query } from "partsandpatterns/ecs";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { Color } from "partsandpatterns/math";
import { camera3D } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { rotateSpinners } from "./scene.ts";

export const OrbitCamera = Component.Struct("OrbitCamera", {
  yaw: f32(0),
  distance: f32(6.5),
  height: f32(3.0)
});

export const setupCamera = system(
  { commands: Commands },
  ({ commands }) => {
    // Perspective camera with orbit controller
    commands.spawn(
      camera3D({
        transform: Transform.fromXYZ(0, 3.0, 6.5).lookingAt(0, 0.5, 0),
        projection: { type: "perspective", fovY: Math.PI / 3, near: 0.1, far: 100 },
        clearColor: Color.hex(0x0f172a),
        tonemapping: "aces"
      }),
      OrbitCamera({ yaw: 0, distance: 6.5, height: 3.0 })
    );
  }
).named("basic::setupCamera");

export const updateOrbitCamera = system(
  {
    time: Time,
    kb: Keyboard,
    cameras: query({ t: mut(Transform), orb: mut(OrbitCamera) })
  },
  ({ time, kb, cameras }) => {
    // Orbit camera with WASD / Arrow keys
    for(const [, { t, orb }] of cameras) {
      if(kb.down(ScanCode.KeyA) || kb.down(ScanCode.ArrowLeft)) orb.yaw -= time.delta * 1.4;
      if(kb.down(ScanCode.KeyD) || kb.down(ScanCode.ArrowRight)) orb.yaw += time.delta * 1.4;
      if(kb.down(ScanCode.KeyW) || kb.down(ScanCode.ArrowUp)) orb.distance = Math.max(2.5, orb.distance - time.delta * 4.0);
      if(kb.down(ScanCode.KeyS) || kb.down(ScanCode.ArrowDown)) orb.distance = Math.min(14.0, orb.distance + time.delta * 4.0);

      const cx = Math.sin(orb.yaw) * orb.distance;
      const cz = Math.cos(orb.yaw) * orb.distance;
      t.position.set(cx, orb.height, cz);
      Transform.lookAt(t, [0, 0.5, 0]);
    }
  }
).named("basic::updateOrbitCamera").after(rotateSpinners);
