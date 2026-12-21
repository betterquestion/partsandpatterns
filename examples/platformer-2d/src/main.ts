import { Ease, tween } from "partsandpatterns/animation";
import {
  createGame,
  currentState,
  defineSystemSet,
  Feature,
  fiber,
  Fibers,
  inState,
  nextState,
  read,
  state,
  system,
  type Game
} from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import {
  AudioBus,
  AudioClip,
  AudioFeature,
  AudioPlayer,
  createChordClip,
  createToneClip,
  type AudioClipData
} from "partsandpatterns/audio";
import { DiagnosticsFeature, Gizmos } from "partsandpatterns/diagnostics";
import { Commands, Component, defineResource, mut, query, type Entity, type Handle } from "partsandpatterns/ecs";
import {
  axis2D,
  createActionResource,
  defineActions,
  digital,
  InputFeature,
  Keyboard,
  ScanCode
} from "partsandpatterns/input";
import { Color, Vec3 } from "partsandpatterns/math";
import { PlatformResource } from "partsandpatterns/platform";
import { Camera2D, RenderFeature, Sprite, Texture } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { ChildOf, Transform, TransformFeature } from "partsandpatterns/transform";
import { BackgroundColor, Border, uiEdges, UiFeature, UiNode, UiText } from "partsandpatterns/ui";
import {
  Collider2D,
  Friction2D,
  LinearVelocity2D,
  Physics2DFeature,
  RigidBody2D,
  Sensor2D,
  SensorEntered2D,
  SpatialQuery2D
} from "@partsandpatterns/physics-2d";

const GameState = state<"playing" | "victory">("GameState", "playing");
const InputSet = defineSystemSet("Input");
const GameplaySet = defineSystemSet("Gameplay");
const CameraSet = defineSystemSet("Camera");

const Player = Component.Tag("Player");
const Coin = Component.Tag("Coin");
const HudScore = Component.Tag("HudScore");
const HudStatus = Component.Tag("HudStatus");

interface ScoreState {
  coins: number,
  totalCoins: number,
  collected: Set<Entity>
}

const Score = defineResource<ScoreState>("Score", () => ({
  coins: 0,
  totalCoins: 4,
  collected: new Set()
}));

const SfxClips = defineResource<{ jump: Handle<AudioClipData> | null, coin: Handle<AudioClipData> | null }>(
  "SfxClips",
  () => ({ jump: null, coin: null })
);

const Controls = createActionResource("PlatformerControls", defineActions({
  move: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: "LeftStick"
  }),
  jump: digital(ScanCode.Space, ScanCode.KeyW, ScanCode.ArrowUp)
}));

const popCollectFiber = fiber(function* (ctx) {
  yield* tween(ctx, 0.2, Ease.outBack, t => {
    const tf = ctx.get(Transform);
    if(tf) {
      const s = Math.max(0.01, 1 - t);
      tf.scale.set(s, s, 1);
    }
  });
  if(ctx.entity !== undefined) {
    ctx.commands.despawn(ctx.entity);
  }
});

class LevelFeature extends Feature {
  static override readonly requires = [
    TransformFeature,
    AssetFeature,
    RenderFeature,
    Physics2DFeature,
    AudioFeature,
    UiFeature
  ];

  build(game: Game): void {
    const spawnWorld = system(
      {
        commands: Commands,
        textures: mut(Assets(Texture)),
        audioClips: mut(Assets(AudioClip)),
        sfx: mut(SfxClips),
        score: Score
      },
      ({ commands, textures, audioClips, sfx, score }) => {
        const whiteTex = textures.add({
          width: 1,
          height: 1,
          pixels: new Uint8Array([255, 255, 255, 255])
        });

        sfx.jump = audioClips.add(createToneClip(440, 0.12, { waveform: "triangle", gain: 0.25 }));
        sfx.coin = audioClips.add(createChordClip([587.3, 880], 0.18, { gain: 0.25 }));

        // 2D Camera (64 pixels per physics meter -> 20m x 11.25m view at 1280x720)
        commands.spawn(
          Transform.fromXYZ(0, 1, 10),
          Camera2D({ zoom: 64, clearColor: Color.srgb(0.08, 0.11, 0.18) })
        );

        // Static platforms (cleanly spaced stair-step layout with no overhangs)
        const platforms: Array<[number, number, number, number]> = [
          [0, -2.5, 16, 0.6],
          [-5.0, -0.4, 2.0, 0.3],
          [-0.3, 1.0, 2.0, 0.3],
          [4.4, 2.4, 2.2, 0.3]
        ];
        for(const [x, y, hx, hy] of platforms) {
          commands.spawn(
            Transform.fromXYZ(x, y, 0),
            Sprite({ texture: whiteTex, width: hx * 2, height: hy * 2, color: Color.srgb(0.24, 0.34, 0.48) }),
            RigidBody2D({ type: "static" }),
            Collider2D({ shape: "box", p0: hx, p1: hy })
          );
        }

        // Player with Box2D dynamic body (zero friction prevents wall-sticking when pushing into ledges)
        commands.spawn(
          Player,
          Transform.fromXYZ(-5.8, 0.6, 1),
          Sprite({ texture: whiteTex, width: 0.9, height: 1.2, color: Color.srgb(0.3, 0.85, 0.95) }),
          RigidBody2D({ type: "dynamic", fixedRotation: true, linearDamping: 0.2 }),
          Collider2D({ shape: "box", p0: 0.45, p1: 0.6 }),
          Friction2D({ value: 0 })
        );

        // Collectible sensor coins
        const coinSpots: Array<[number, number]> = [
          [-4.2, 0.7],
          [-0.3, 2.1],
          [4.4, 3.5],
          [2.0, -1.2]
        ];
        for(const [cx, cy] of coinSpots) {
          commands.spawn(
            Coin,
            Transform.fromXYZ(cx, cy, 0.5),
            Sprite({ texture: whiteTex, width: 0.55, height: 0.55, color: Color.srgb(1.0, 0.84, 0.2) }),
            RigidBody2D({ type: "static" }),
            Collider2D({ shape: "circle", p0: 0.35 }),
            Sensor2D
          );
        }

        // Top-left HUD panel with score & status text
        const hudPanel = commands.spawn(
          UiNode({
            direction: "column",
            width: 400,
            left: 24,
            top: 24,
            padding: uiEdges(14),
            gap: 6
          }),
          BackgroundColor({ color: Color.srgb(0.05, 0.08, 0.14, 0.88) }),
          Border({ color: Color.srgb(0.3, 0.85, 0.95, 0.85), width: 2 })
        );
        commands.spawn(
          ChildOf(hudPanel),
          UiNode({ height: 22 }),
          UiText({ text: "PLATFORMER 2D", fontSize: 16, color: Color.hex(0x38bdf8) })
        );
        commands.spawn(
          ChildOf(hudPanel),
          HudScore,
          UiNode({ height: 20 }),
          UiText({ text: `COINS: 0 / ${score.totalCoins}`, fontSize: 14, color: Color.hex(0xfacc15) })
        );
        commands.spawn(
          ChildOf(hudPanel),
          HudStatus,
          UiNode({ height: 18 }),
          UiText({
            text: "ARROWS/WASD MOVE | SPACE JUMP | ESC QUIT",
            fontSize: 12,
            color: Color.srgb(0.84, 0.9, 0.96)
          })
        );
      }
    ).named("LevelFeature::spawnWorld");

    const handleQuit = system(
      {
        keyboard: Keyboard,
        platform: PlatformResource
      },
      ({ keyboard, platform }) => {
        if(keyboard.justPressed(ScanCode.Escape)) {
          platform.application.requestQuit();
        }
      }
    ).inSet(InputSet).named("LevelFeature::handleQuit");

    const controlPlayer = system(
      {
        controls: Controls,
        physics: mut(SpatialQuery2D),
        sfx: SfxClips,
        commands: Commands,
        players: query({ tf: Transform, vel: mut(LinearVelocity2D) }).where(Player)
      },
      ({ controls, physics, sfx, commands, players }) => {
        const move = controls.vec2("move");
        const wantJump = controls.pressed("jump");
        for(const { $entity: entity, tf, vel } of players) {
          vel.value.x = move.x * 6.5;
          if(wantJump) {
            const grounded =
              physics.raycast([tf.position.x, tf.position.y - 0.5], [0, -1], 0.25) !== null ||
              physics.raycast([tf.position.x - 0.4, tf.position.y - 0.5], [0, -1], 0.25) !== null ||
              physics.raycast([tf.position.x + 0.4, tf.position.y - 0.5], [0, -1], 0.25) !== null;
            if(grounded) {
              physics.applyImpulse(entity, 0, 12.5);
              if(sfx.jump !== null) {
                commands.spawn(AudioPlayer({ clip: sfx.jump, bus: new AudioBus("sfx"), mode: "despawn" }));
              }
            }
          }
        }
      }
    ).inSet(GameplaySet).named("LevelFeature::controlPlayer");

    const handleCoins = system(
      {
        entered: read(SensorEntered2D),
        score: mut(Score),
        nextGameState: mut(nextState(GameState)),
        sfx: SfxClips,
        fibers: mut(Fibers),
        commands: Commands,
        coins: query({}).where(Coin)
      },
      ({ entered, score, nextGameState, sfx, fibers, commands, coins }) => {
        const coinSet = new Set<Entity>();
        for(const { $entity: e } of coins) coinSet.add(e);
        for(const ev of entered) {
          if(coinSet.has(ev.sensor) && !score.collected.has(ev.sensor)) {
            score.collected.add(ev.sensor);
            score.coins = score.collected.size;
            commands.remove(ev.sensor, Coin);
            commands.remove(ev.sensor, Sensor2D);
            if(sfx.coin !== null) {
              commands.spawn(AudioPlayer({ clip: sfx.coin, bus: new AudioBus("sfx"), mode: "despawn" }));
            }
            fibers.spawn(popCollectFiber, { entity: ev.sensor, schedule: Schedule.Update });
            if(score.coins >= score.totalCoins) {
              nextGameState.set("victory");
            }
          }
        }
      }
    ).inSet(GameplaySet).after(controlPlayer).named("LevelFeature::handleCoins");

    const updateHud = system(
      {
        score: Score,
        gameState: currentState(GameState),
        hudScore: query({ text: mut(UiText) }).where(HudScore),
        hudStatus: query({ text: mut(UiText) }).where(HudStatus)
      },
      ({ score, gameState, hudScore, hudStatus }) => {
        for(const { text } of hudScore) {
          text.text = `COINS: ${score.coins} / ${score.totalCoins}`;
        }
        const status =
          gameState.current === "victory"
            ? "VICTORY! ALL COINS COLLECTED! ESC QUIT"
            : "ARROWS/WASD MOVE | SPACE JUMP | ESC QUIT";
        for(const { text } of hudStatus) {
          text.text = status;
        }
      }
    ).inSet(CameraSet).named("LevelFeature::updateHud");

    const followCamera = system(
      {
        time: Time,
        players: query({ tf: Transform }).where(Player),
        cameras: query({ tf: mut(Transform) }).where(Camera2D),
        gizmos: mut(Gizmos)
      },
      ({ time, players, cameras, gizmos }) => {
        const p = players.first();
        const cam = cameras.first();
        if(p && cam) {
          const dt = Math.min(time.delta, 0.05);
          const alpha = 1 - Math.exp(-6.5 * dt);
          const { tf: ptf } = p;
          const { tf: ctf } = cam;
          ctf.position.x += (ptf.position.x - ctf.position.x) * alpha;
          ctf.position.y += (ptf.position.y + 1.0 - ctf.position.y) * alpha;
          gizmos.circle(new Vec3(ptf.position.x, ptf.position.y, 1.5), 0.7, Color.srgb(0.3, 0.9, 1.0));
        }
      }
    ).inSet(CameraSet).after(updateHud).named("LevelFeature::followCamera");

    game
      .insertResource(Score)
      .insertResource(SfxClips)
      .configureSetChain(Schedule.Update, InputSet, GameplaySet, CameraSet)
      .configureSet(Schedule.Update, GameplaySet, { runIf: inState(GameState, "playing") })
      .addSystem(Schedule.Startup, spawnWorld)
      .addSystem(Schedule.Update, handleQuit)
      .addSystem(Schedule.Update, controlPlayer)
      .addSystem(Schedule.Update, handleCoins)
      .addSystem(Schedule.Update, updateHud)
      .addSystem(Schedule.Update, followCamera);
  }
}

export default createGame()
  .use(GameState)
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(Controls)
  .use(RenderFeature)
  .use(AudioFeature)
  .use(UiFeature)
  .use(DiagnosticsFeature)
  .use(new Physics2DFeature({ gravity: [0, -18] }))
  .use(LevelFeature);
