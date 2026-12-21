import { Ease, tween } from "partsandpatterns/animation";
import { fiber, Fibers, read, system } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AudioBus, AudioPlayer } from "partsandpatterns/audio";
const SfxBus = new AudioBus("sfx");
import { Commands, mut, query, type Entity } from "partsandpatterns/ecs";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { Quat } from "partsandpatterns/math";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { UiText } from "partsandpatterns/ui";
import { SensorEntered3D } from "@partsandpatterns/physics-3d";
import { spawnCoins } from "./level.ts";
import { updatePlayer } from "./player.ts";
import {
  Cloud,
  Coin,
  COIN_SPOTS,
  GoalFlag,
  HudCoins,
  HudStatus,
  IslandStateRes,
  Player
} from "./state.ts";

const popCoinFiber = fiber(function* (ctx) {
  const startY = ctx.get(Transform)?.position.y ?? 0;
  yield* tween(ctx, 0.22, Ease.outBack, t => {
    const tf = ctx.get(Transform);
    if(tf) {
      const s = Math.max(0.01, 1 - t);
      tf.scale.set(s, s, s);
      tf.position.y = startY + t * 0.55;
    }
  });
  if(ctx.entity !== undefined) {
    ctx.commands.despawn(ctx.entity);
  }
});

export const updateCollectiblesAndWorld = system(
  {
    time: Time,
    keyboard: Keyboard,
    sensors: read(SensorEntered3D),
    state: mut(IslandStateRes),
    fibers: mut(Fibers),
    commands: Commands,
    players: query().where(Player),
    coins: query({ tf: mut(Transform) }).where(Coin),
    flags: query({}).where(GoalFlag),
    clouds: query({ cloud: Cloud, tf: mut(Transform) }),
    hudCoins: query({ text: mut(UiText) }).where(HudCoins),
    hudStatus: query({ text: mut(UiText) }).where(HudStatus)
  },
  ({ time, keyboard, sensors, state, fibers, commands, players, coins, flags, clouds, hudCoins, hudStatus }) => {
    const dt = Math.min(time.delta, 0.05);
    const replay = state.won && keyboard.justPressed(ScanCode.KeyR);
    if(replay) {
      state.won = false;
      state.elapsed = 0;
      state.collectedCoins.clear();
      for(const { $entity: ent } of coins) commands.despawn(ent);
      if(state.coinAssets) spawnCoins(commands, state.coinAssets);
    }

    // Spin coins & gently drift clouds
    const coinSet = new Set<Entity>();
    for(const { $entity: ent, tf } of coins) {
      coinSet.add(ent);
      tf.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], dt * 2.6));
    }

    for(const { cloud, tf } of clouds) {
      tf.position.x = cloud.baseX + Math.sin(time.elapsed * cloud.speed + cloud.phase) * 2.2;
      tf.position.y = cloud.baseY + Math.cos(time.elapsed * cloud.speed * 0.7 + cloud.phase) * 0.4;
    }

    // Handle coin & goal flag pickups
    const player = players.first()?.$entity;
    const flag = flags.first()?.$entity;
    for(const ev of sensors.read()) {
      if(replay || ev.visitor !== player) continue;
      if(coinSet.has(ev.sensor) && !state.collectedCoins.has(ev.sensor)) {
        state.collectedCoins.add(ev.sensor);
        if(state.sfxCoin !== null) {
          commands.spawn(AudioPlayer({ clip: state.sfxCoin, bus: SfxBus, mode: "despawn", volume: 0.85 }));
        }
        fibers.spawn(popCoinFiber, { entity: ev.sensor, schedule: Schedule.Update });
      } else if(ev.sensor === flag && !state.won) {
        state.won = true;
        if(state.sfxWin !== null) {
          commands.spawn(AudioPlayer({ clip: state.sfxWin, bus: SfxBus, mode: "despawn", volume: 0.9 }));
        }
      }
    }

    // Update HUD
    for(const { text } of hudCoins) {
      text.text = `COINS: ${state.collectedCoins.size} / ${COIN_SPOTS.length}   TIME: ${state.elapsed.toFixed(1)}s`;
    }
    for(const { text } of hudStatus) {
      text.text = state.won
        ? "SUMMIT REACHED! R TO REPLAY"
        : "REACH THE SUMMIT FLAG!";
    }
  }
).named("IslandHopper::updateCollectiblesAndWorld").after(updatePlayer);
