import { system } from "partsandpatterns/app";
import { AudioBus, AudioPlayer } from "partsandpatterns/audio";
const SfxBus = new AudioBus("sfx");
import { Commands, mut, query } from "partsandpatterns/ecs";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { Quat } from "partsandpatterns/math";
import { PlatformResource } from "partsandpatterns/platform";
import { Camera3D } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { AngularVelocity3D, LinearVelocity3D, SpatialQuery3D } from "@partsandpatterns/physics-3d";
import {
  CharacterVisual,
  Controls,
  IslandStateRes,
  Limb,
  Player,
  PLAYER_SPAWN
} from "./state.ts";

export const updatePlayer = system(
  {
    time: Time,
    controls: Controls,
    keyboard: Keyboard,
    platform: PlatformResource,
    physics: mut(SpatialQuery3D),
    state: mut(IslandStateRes),
    commands: Commands,
    players: query({ tf: mut(Transform), vel: mut(LinearVelocity3D), angular: mut(AngularVelocity3D) }).where(Player),
    visuals: query({ tf: mut(Transform) }).where(CharacterVisual),
    limbs: query({ limb: Limb, tf: mut(Transform) }),
    cameras: query({ tf: mut(Transform) }).where(Camera3D)
  },
  ({ time, controls, keyboard, platform, physics, state, commands, players, visuals, limbs, cameras }) => {
    if(keyboard.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
      return;
    }

    const dt = Math.min(time.delta, 0.05);
    if(!state.won) state.elapsed += dt;
    if(state.jumpCooldown > 0) state.jumpCooldown = Math.max(0, state.jumpCooldown - dt);

    // Orbit camera with Q / E
    if(keyboard.down(ScanCode.KeyQ)) state.cameraYaw += 1.8 * dt;
    if(keyboard.down(ScanCode.KeyE)) state.cameraYaw -= 1.8 * dt;

    const move = controls.vec2("move");
    const wantJump = controls.pressed("jump");
    const p = players.first();
    if(!p) return;
    const [player, { tf, vel, angular }] = p;

    // Respawn if fallen off the islands or R pressed
    const respawn = keyboard.justPressed(ScanCode.KeyR);
    if(tf.position.y < -8 || respawn) {
      if(tf.position.y < -8 && state.sfxFall !== null) {
        commands.spawn(AudioPlayer({ clip: state.sfxFall, bus: SfxBus, mode: "despawn", volume: 0.75 }));
      }
      physics.teleport(player, ...PLAYER_SPAWN);
      tf.position.set(...PLAYER_SPAWN);
      vel.value.set(0, 0, 0);
      angular.value.set(0, 0, 0);
      state.jumpsLeft = 2;
      state.jumpCooldown = 0;
      if(respawn && state.won) {
        state.cameraYaw = 0;
        state.facingYaw = Math.PI;
        state.walkPhase = 0;
      }
    }

    // Keep physics body upright so child visual rig doesn't tumble with sphere spin
    tf.rotation.copy(Quat.identity());

    // Camera-relative horizontal movement
    const sinC = Math.sin(state.cameraYaw);
    const cosC = Math.cos(state.cameraYaw);
    const moveX = move.x * cosC - move.y * sinC;
    const moveZ = -move.x * sinC - move.y * cosC;
    const mag = Math.hypot(moveX, moveZ);
    const moveSpeed = 6.4;

    if(mag > 0.05) {
      const nx = moveX / Math.max(1, mag);
      const nz = moveZ / Math.max(1, mag);
      vel.value.x = nx * moveSpeed;
      vel.value.z = nz * moveSpeed;
      state.facingYaw = Math.atan2(nx, nz);
      state.walkPhase += dt * 11.0;
    } else {
      vel.value.x *= Math.pow(0.02, dt);
      vel.value.z *= Math.pow(0.02, dt);
    }

    // Ground detection via 3D raycast
    const grounded =
      physics.raycast([tf.position.x, tf.position.y - 0.35, tf.position.z], [0, -1, 0], 0.3) !== null;

    if(grounded && !state.wasGrounded && vel.value.y <= 0.5 && state.sfxLand !== null) {
      commands.spawn(AudioPlayer({ clip: state.sfxLand, bus: SfxBus, mode: "despawn", volume: 0.5 }));
    }
    if(grounded && vel.value.y <= 0.1 && state.jumpCooldown <= 0) {
      state.jumpsLeft = 2;
    }
    state.wasGrounded = grounded;

    // Jump + Double-jump
    if(wantJump && state.jumpsLeft > 0) {
      vel.value.y = state.jumpsLeft === 2 ? 9.2 : 8.4;
      state.jumpsLeft--;
      state.jumpCooldown = 0.12;
      if(state.sfxJump !== null) {
        const pitch = state.jumpsLeft === 0 ? 1.2 : 1.0;
        commands.spawn(AudioPlayer({ clip: state.sfxJump, bus: SfxBus, mode: "despawn", volume: 0.75, pitch }));
      }
    }

    // Rotate character visual rig to face movement direction
    const vis = visuals.first();
    if(vis) {
      const [, { tf: vtf }] = vis;
      vtf.rotation.copy(Quat.fromAxisAngle([0, 1, 0], state.facingYaw));
    }

    // Procedural limb animation (swing legs & arms while running, bob antenna)
    const swing = mag > 0.05 && grounded ? Math.sin(state.walkPhase) * 0.65 : 0;
    const airRaise = grounded ? 0 : 0.7;
    for(const [, { limb, tf: ltf }] of limbs) {
      if(limb.part === "legL") {
        ltf.rotation.copy(Quat.fromAxisAngle([1, 0, 0], swing));
      } else if(limb.part === "legR") {
        ltf.rotation.copy(Quat.fromAxisAngle([1, 0, 0], -swing));
      } else if(limb.part === "armL") {
        ltf.rotation.copy(Quat.fromAxisAngle([1, 0, 0], -swing * 0.8 - airRaise));
      } else if(limb.part === "armR") {
        ltf.rotation.copy(Quat.fromAxisAngle([1, 0, 0], swing * 0.8 - airRaise));
      } else if(limb.part === "antenna") {
        ltf.rotation.copy(Quat.fromAxisAngle([0, 0, 1], Math.sin(time.elapsed * 5.0) * 0.18));
      }
    }

    // Smooth 3rd-person orbit camera (dt-scaled exponential smoothing)
    const cam = cameras.first();
    if(cam) {
      const [, { tf: ctf }] = cam;
      const dist = 8.5;
      const alpha = 1 - Math.exp(-7 * dt);
      const targetX = tf.position.x + Math.sin(state.cameraYaw) * dist;
      const targetY = tf.position.y + 4.4;
      const targetZ = tf.position.z + Math.cos(state.cameraYaw) * dist;
      ctf.position.x += (targetX - ctf.position.x) * alpha;
      ctf.position.y += (targetY - ctf.position.y) * alpha;
      ctf.position.z += (targetZ - ctf.position.z) * alpha;
      Transform.lookAt(ctf, [tf.position.x, tf.position.y + 0.8, tf.position.z]);
    }
  }
).named("IslandHopper::updatePlayer");
