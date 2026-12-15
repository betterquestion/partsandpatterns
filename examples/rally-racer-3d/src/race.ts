import { system } from "partsandpatterns/app";
import { AudioBus, AudioPlayer } from "partsandpatterns/audio";
const SfxBus = new AudioBus("sfx");
import { Gizmos } from "partsandpatterns/diagnostics";
import { Commands, mut, query } from "partsandpatterns/ecs";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { Color, Quat, Vec3 } from "partsandpatterns/math";
import { PlatformResource } from "partsandpatterns/platform";
import { Camera3D } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { UiText } from "partsandpatterns/ui";
import {
  Controls,
  PlayerEngineAudio,
  RaceHudLine1,
  RaceHudLine2,
  RaceHudLine3,
  Racer,
  RallyStateRes,
  WAYPOINTS,
  WheelPart
} from "./state.ts";
import { clampToOvalTrack, wrapAngle } from "./track.ts";

export const updateRace = system(
  {
    time: Time,
    controls: Controls,
    keyboard: Keyboard,
    platform: PlatformResource,
    state: mut(RallyStateRes),
    commands: Commands,
    gizmos: mut(Gizmos),
    racers: query({ racer: mut(Racer), tf: mut(Transform) }),
    wheels: query({ wheel: WheelPart, tf: mut(Transform) }),
    cameras: query({ tf: mut(Transform) }).where(Camera3D),
    playerEngines: query({ audio: mut(AudioPlayer) }).where(PlayerEngineAudio),
    hud1: query({ text: mut(UiText) }).where(RaceHudLine1),
    hud2: query({ text: mut(UiText) }).where(RaceHudLine2),
    hud3: query({ text: mut(UiText) }).where(RaceHudLine3)
  },
  ({ time, controls, keyboard, platform, state, commands, gizmos, racers, wheels, cameras, playerEngines, hud1, hud2, hud3 }) => {
    if(keyboard.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
      return;
    }
    if(keyboard.justPressed(ScanCode.KeyC)) {
      state.overheadCam = !state.overheadCam;
    }

    const dt = Math.min(time.delta, 0.05);
    state.lapTime += dt;

    const drive = controls.vec2("drive");
    const boosting = controls.down("boost") && state.boostCharge > 0.05;
    if(boosting) {
      state.boostCharge = Math.max(0, state.boostCharge - dt * 0.45);
    } else {
      state.boostCharge = Math.min(1, state.boostCharge + dt * 0.22);
    }

    const wheelMotion = new Map<number, { wheelSpin: number, steerAngle: number }>();

    for(const [, { racer, tf }] of racers) {
      if(racer.skidCooldown > 0) racer.skidCooldown -= dt;
      if(racer.impactCooldown > 0) racer.impactCooldown -= dt;

      if(racer.isPlayer) {
        if(keyboard.justPressed(ScanCode.KeyR)) {
          tf.position.set(0.5, 0.1, 11.4);
          racer.yaw = Math.PI * 0.5;
          racer.speed = 0;
          racer.passedHalfway = false;
          state.lapTime = 0;
        }

        const maxSpeed = boosting ? 25.0 : 18.5;
        const accel = boosting ? 26.0 : 16.0;
        const throttle = drive.y;
        const steerInput = -drive.x;

        if(throttle > 0.05) {
          racer.speed = Math.min(maxSpeed, racer.speed + throttle * accel * dt);
        } else if(throttle < -0.05) {
          racer.speed = Math.max(-8.0, racer.speed + throttle * 20.0 * dt);
        } else {
          // Natural rolling drag
          racer.speed *= Math.pow(0.28, dt);
          if(Math.abs(racer.speed) < 0.08) racer.speed = 0;
        }

        const speedFactor = Math.min(1, Math.abs(racer.speed) / 6.0);
        const reverseSign = racer.speed >= 0 ? 1 : -1;
        racer.yaw = wrapAngle(racer.yaw + steerInput * 2.45 * speedFactor * reverseSign * dt);
        racer.steerAngle = steerInput * 0.42;

        // Skid SFX when cornering hard at speed
        if(Math.abs(steerInput) > 0.7 && racer.speed > 11.5 && racer.skidCooldown <= 0 && state.sfxSkid !== null) {
          racer.skidCooldown = 0.55;
          commands.spawn(AudioPlayer({ clip: state.sfxSkid, bus: SfxBus, mode: "despawn", volume: 0.35 }));
        }
      } else {
        // AI rival steering toward next circuit waypoint
        const wp = WAYPOINTS[racer.waypointIndex % WAYPOINTS.length]!;
        const tx = wp[0] + (Math.abs(wp[0]) > 10 ? Math.sign(wp[0]) * racer.laneOffset * 0.6 : 0);
        const tz = wp[1] + (Math.abs(wp[1]) > 7 ? Math.sign(wp[1]) * racer.laneOffset * 0.6 : 0);
        const dx = tx - tf.position.x;
        const dz = tz - tf.position.z;
        const dist = Math.hypot(dx, dz);
        if(dist < 3.6) {
          racer.waypointIndex = (racer.waypointIndex + 1) % WAYPOINTS.length;
        }
        const desiredYaw = Math.atan2(dx, dz);
        const diff = wrapAngle(desiredYaw - racer.yaw);
        const turn = Math.max(-1, Math.min(1, diff * 2.2));
        racer.yaw = wrapAngle(racer.yaw + turn * 2.8 * dt);
        racer.steerAngle = turn * 0.35;

        const cornerSlowdown = Math.max(0.68, 1 - Math.abs(diff) * 0.45);
        const desiredSpeed = racer.targetSpeed * cornerSlowdown;
        racer.speed += (desiredSpeed - racer.speed) * Math.min(1, dt * 3.5);
      }

      // Advance truck forward along +Z local axis
      const prevX = tf.position.x;
      tf.position.x += Math.sin(racer.yaw) * racer.speed * dt;
      tf.position.z += Math.cos(racer.yaw) * racer.speed * dt;
      racer.wheelSpin += racer.speed * dt * 2.8;

      const bumpedWall = clampToOvalTrack(tf.position);
      if(bumpedWall) {
        racer.speed *= 0.62;
        if(racer.isPlayer && racer.impactCooldown <= 0 && state.sfxImpact !== null) {
          racer.impactCooldown = 0.35;
          commands.spawn(AudioPlayer({ clip: state.sfxImpact, bus: SfxBus, mode: "despawn", volume: 0.55 }));
        }
      }

      tf.rotation.copy(Quat.fromAxisAngle([0, 1, 0], racer.yaw));

      // Lap & progress tracking (halfway check on top straight z < -4)
      if(tf.position.z < -4) {
        racer.passedHalfway = true;
      }
      if(racer.passedHalfway && tf.position.z > 5 && prevX < 5 && tf.position.x >= 5) {
        racer.lap++;
        racer.passedHalfway = false;
        if(racer.isPlayer) {
          if(state.bestLap === 0 || state.lapTime < state.bestLap) {
            state.bestLap = state.lapTime;
          }
          state.lapTime = 0;
        }
      }

      // Continuous angular progress around oval for live race standings
      const angle = Math.atan2(-tf.position.z, tf.position.x);
      const normAngle = (angle + Math.PI * 2) % (Math.PI * 2);
      racer.progress = racer.lap * 10 + normAngle;

      wheelMotion.set(racer.id, {
        wheelSpin: racer.wheelSpin,
        steerAngle: racer.steerAngle
      });
    }

    // Truck-to-truck soft bump collisions via idiomatic Query.pairs()
    for(const [[, a], [, b]] of racers.pairs()) {
      const dx = b.tf.position.x - a.tf.position.x;
      const dz = b.tf.position.z - a.tf.position.z;
      const dist = Math.hypot(dx, dz);
      const minDist = 2.05;
      if(dist > 0.001 && dist < minDist) {
        const push = (minDist - dist) * 0.5;
        const nx = dx / dist;
        const nz = dz / dist;
        a.tf.position.x -= nx * push;
        a.tf.position.z -= nz * push;
        b.tf.position.x += nx * push;
        b.tf.position.z += nz * push;
        const player = a.racer.isPlayer ? a.racer : b.racer.isPlayer ? b.racer : undefined;
        if(player && player.impactCooldown <= 0 && state.sfxImpact !== null) {
          player.impactCooldown = 0.35;
          commands.spawn(AudioPlayer({ clip: state.sfxImpact, bus: SfxBus, mode: "despawn", volume: 0.6 }));
        }
      }
    }

    // Animate spinning & steering wheels on all trucks
    for(const [, { wheel, tf }] of wheels) {
      const rec = wheelMotion.get(wheel.racerId);
      if(!rec) continue;
      const spinQ = Quat.fromAxisAngle([1, 0, 0], rec.wheelSpin);
      if(wheel.isFront) {
        const steerQ = Quat.fromAxisAngle([0, 1, 0], rec.steerAngle);
        tf.rotation.copy(steerQ.multiply(spinQ));
      } else {
        tf.rotation.copy(spinQ);
      }
    }

    // Read post-collision player state and compute standings
    let playerState: { x: number, z: number, yaw: number, speed: number, lap: number, progress: number } | null = null;
    let totalRacers = 0;
    for(const [, { racer, tf }] of racers) {
      totalRacers++;
      if(racer.isPlayer) {
        playerState = {
          x: tf.position.x,
          z: tf.position.z,
          yaw: racer.yaw,
          speed: racer.speed,
          lap: racer.lap,
          progress: racer.progress
        };
      }
    }

    const cam = cameras.first();
    if(playerState && cam) {
      const [, { tf: ctf }] = cam;
      const { x: px, z: pz, yaw } = playerState;

      if(state.overheadCam) {
        const alpha = 1 - Math.exp(-6.5 * dt);
        const desiredX = px * 0.45;
        const desiredY = 30;
        const desiredZ = pz * 0.45 + 16;
        ctf.position.x += (desiredX - ctf.position.x) * alpha;
        ctf.position.y += (desiredY - ctf.position.y) * alpha;
        ctf.position.z += (desiredZ - ctf.position.z) * alpha;
        Transform.lookAt(ctf, [px * 0.5, 0, pz * 0.5]);
      } else {
        const alpha = 1 - Math.exp(-7.5 * dt);
        const camDist = 8.4 + Math.max(0, playerState.speed) * 0.08;
        const desiredX = px - Math.sin(yaw) * camDist;
        const desiredY = 4.6;
        const desiredZ = pz - Math.cos(yaw) * camDist;
        ctf.position.x += (desiredX - ctf.position.x) * alpha;
        ctf.position.y += (desiredY - ctf.position.y) * alpha;
        ctf.position.z += (desiredZ - ctf.position.z) * alpha;
        const lookX = px + Math.sin(yaw) * 3.5;
        const lookZ = pz + Math.cos(yaw) * 3.5;
        Transform.lookAt(ctf, [lookX, 1.1, lookZ]);
      }

      // Engine pitch tracks speed
      for(const [, { audio }] of playerEngines) {
        audio.pitch = 0.72 + Math.min(1.15, Math.abs(playerState.speed) / 17.5);
      }

      // Compute standing (1..4)
      let rank = 1;
      for(const [, { racer }] of racers) {
        if(!racer.isPlayer && racer.progress > playerState.progress) rank++;
      }

      const kmh = Math.round(Math.abs(playerState.speed) * 6.8);
      const nitroPct = Math.round(state.boostCharge * 100);
      const bestStr = state.bestLap > 0 ? `${state.bestLap.toFixed(1)}s` : "--";

      for(const [, { text }] of hud1) text.text = `POS: ${rank}/${totalRacers}   LAP: ${playerState.lap}`;
      for(const [, { text }] of hud2) text.text = `SPEED: ${kmh} KM/H   NITRO: ${nitroPct}%`;
      for(const [, { text }] of hud3) text.text = `LAP TIME: ${state.lapTime.toFixed(1)}s   BEST: ${bestStr}`;

      // Subtle boost flame ring gizmo when nitro active
      if(boosting) {
        gizmos.circle(
          new Vec3(px - Math.sin(yaw) * 1.4, 0.55, pz - Math.cos(yaw) * 1.4),
          0.42,
          Color.hex(0x38bdf8)
        );
      }
    }
  }
).named("RallyRacer::updateRace");
