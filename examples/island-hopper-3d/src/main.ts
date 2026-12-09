import { AnimationFeature, Ease, tween } from "partsandpatterns/animation";
import { createGame, Feature, fiber, Fibers, read, Startup, system, Update, type Game } from "partsandpatterns/app";
import { AssetFeature, Assets, AssetServer } from "partsandpatterns/assets";
import { AudioBus, AudioClip, AudioFeature, AudioListener, AudioPlayer, type AudioClipData } from "partsandpatterns/audio";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { Commands, Component, defineResource, f32, managed, mut, query, type Entity, type Handle } from "partsandpatterns/ecs";
import { axis2D, createActionResource, defineActions, digital, InputFeature, Keyboard, ScanCode } from "partsandpatterns/input";
import { Color, Quat } from "partsandpatterns/math";
import { PlatformResource } from "partsandpatterns/platform";
import {
  AmbientLight,
  camera3D,
  Camera3D,
  CastShadows,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  RenderFeature,
  StandardMaterial,
  Texture,
  type MeshData,
  type StandardMaterialData
} from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { ChildOf, Transform, TransformFeature } from "partsandpatterns/transform";
import { BackgroundColor, Border, uiEdges, UiFeature, UiNode, UiText } from "partsandpatterns/ui";
import {
  AngularVelocity3D,
  Collider3D,
  Friction3D,
  LinearVelocity3D,
  Physics3DFeature,
  RigidBody3D,
  Sensor3D,
  SensorEntered3D,
  SpatialQuery3D
} from "@partsandpatterns/physics-3d";

const Controls = createActionResource("IslandControls", defineActions({
  move: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: "LeftStick"
  }),
  jump: digital(ScanCode.Space)
}));

const Player = Component.Tag("Player");
const CharacterVisual = Component.Tag("CharacterVisual");
const Coin = Component.Tag("Coin");
const GoalFlag = Component.Tag("GoalFlag");

const Limb = Component.Struct("Limb", {
  part: managed<"legL" | "legR" | "armL" | "armR" | "antenna">(() => "legL")
});

const Cloud = Component.Struct("Cloud", {
  baseX: f32(0),
  baseY: f32(0),
  baseZ: f32(0),
  speed: f32(0.4),
  phase: f32(0)
});

const HudCoins = Component.Tag("HudCoins");
const HudStatus = Component.Tag("HudStatus");

const PLAYER_SPAWN = [0, 1.6, 0.5] as const;
const COIN_SPOTS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1.1, -1.6],
  [0, 1.9, -4.6],
  [3.2, 2.7, -6.4],
  [5.4, 3.5, -9.8],
  [1.8, 4.1, -12.6],
  [1.7, 5.1, -14.8],
  [-2.2, 4.9, -14.2],
  [-5.2, 5.8, -17.2],
  [-2.5, 6.7, -20.4],
  [0, 7.5, -23.2]
];

interface CoinAssets {
  mesh: Handle<MeshData>,
  material: Handle<StandardMaterialData>
}

interface IslandState {
  collectedCoins: Set<Entity>,
  coinAssets: CoinAssets | null,
  won: boolean,
  elapsed: number,
  facingYaw: number,
  cameraYaw: number,
  walkPhase: number,
  wasGrounded: boolean,
  jumpsLeft: number,
  sfxJump: Handle<AudioClipData> | null,
  sfxCoin: Handle<AudioClipData> | null,
  sfxLand: Handle<AudioClipData> | null,
  sfxFall: Handle<AudioClipData> | null,
  sfxWin: Handle<AudioClipData> | null
}

const IslandStateRes = defineResource<IslandState>("IslandState", () => ({
  collectedCoins: new Set(),
  coinAssets: null,
  won: false,
  elapsed: 0,
  facingYaw: Math.PI,
  cameraYaw: 0,
  walkPhase: 0,
  wasGrounded: true,
  jumpsLeft: 2,
  sfxJump: null,
  sfxCoin: null,
  sfxLand: null,
  sfxFall: null,
  sfxWin: null
}));

function spawnCoins(commands: Commands, { mesh, material }: CoinAssets) {
  for(const [x, y, z] of COIN_SPOTS) {
    commands.spawn(
      Coin,
      Transform({ position: [x, y, z], scale: [1.25, 1.25, 1.25] }),
      Mesh3D({ mesh }),
      MeshMaterial({ material }),
      CastShadows,
      RigidBody3D({ type: "static" }),
      Collider3D({ shape: "sphere", p0: 0.65 }),
      Sensor3D
    );
  }
}

const popCoinFiber = fiber(function* (ctx) {
  yield* tween(ctx, 0.22, Ease.outBack, t => {
    const tf = ctx.get(Transform);
    if(tf) {
      const s = Math.max(0.01, 1 - t);
      tf.scale.set(s, s, s);
      tf.position.y += 0.04;
    }
  });
  if(ctx.entity !== undefined) {
    ctx.commands.despawn(ctx.entity);
  }
});

class IslandHopperFeature extends Feature {
  static override readonly requires = [
    TransformFeature,
    AssetFeature,
    InputFeature,
    RenderFeature,
    AudioFeature,
    UiFeature,
    AnimationFeature,
    DiagnosticsFeature,
    Physics3DFeature
  ];

  build(game: Game): void {
    const setupWorld = system(
      {
        commands: Commands,
        assetServer: AssetServer,
        materials: mut(Assets(Material)),
        ambient: mut(AmbientLight),
        state: mut(IslandStateRes)
      },
      ({ commands, assetServer, materials, ambient, state }) => {
        ambient.color = Color.srgb(0.68, 0.8, 0.96);
        ambient.brightness = 0.58;

        const colormap = assetServer.load(Texture, "textures/colormap.png");
        const kitMat = materials.add(StandardMaterial({
          baseColor: Color.white(),
          baseColorTexture: colormap,
          roughness: 0.55,
          metallic: 0.05
        }));
        const coinMat = materials.add(StandardMaterial({
          baseColor: Color.white(),
          baseColorTexture: colormap,
          roughness: 0.22,
          metallic: 0.5
        }));

        // Real Kenney WAV SFX
        state.sfxJump = assetServer.load(AudioClip, "audio/jump.wav");
        state.sfxCoin = assetServer.load(AudioClip, "audio/coin.wav");
        state.sfxLand = assetServer.load(AudioClip, "audio/land.wav");
        state.sfxFall = assetServer.load(AudioClip, "audio/fall.wav");
        state.sfxWin = assetServer.load(AudioClip, "audio/break.wav");

        // Meshes from Kenney Starter-Kit-3D-Platformer
        const mRoundGrass = assetServer.load(Mesh, "models/platform-grass-large-round.glb#Mesh0");
        const mLargePlat = assetServer.load(Mesh, "models/platform-large.glb#Mesh0");
        const mMedPlat = assetServer.load(Mesh, "models/platform-medium.glb#Mesh0");
        const mFallingPlat = assetServer.load(Mesh, "models/platform-falling.glb#Mesh0");
        const mBrick = assetServer.load(Mesh, "models/brick.glb#Mesh0");
        const mBlockCoin = assetServer.load(Mesh, "models/block-coin.glb#Mesh0");
        const mCoin = assetServer.load(Mesh, "models/coin.glb#Mesh0");
        const mFlag = assetServer.load(Mesh, "models/flag.glb#Mesh0");
        const mCloud = assetServer.load(Mesh, "models/cloud.glb#Mesh0");
        const mGrass = assetServer.load(Mesh, "models/grass.glb#Mesh0");

        // 3rd-person camera + AudioListener
        commands.spawn(
          camera3D({
            transform: Transform.fromXYZ(0, 5.5, 9).lookingAt(0, 1.2, 0),
            projection: { type: "perspective", fovY: 0.8, near: 0.15, far: 220 },
            clearColor: Color.srgb(0.42, 0.74, 0.98)
          }),
          AudioListener()
        );

        // Bright sun light with shadows
        commands.spawn(
          DirectionalLight({ color: Color.srgb(1.0, 0.97, 0.9), illuminance: 13000, shadows: true }),
          Transform.fromXYZ(12, 22, 10).lookingAt(0, 2, -10)
        );

        // Helper to spawn a static platform with matching Box3D collider
        function spawnPlatform(
          mesh: Handle<any>,
          x: number,
          y: number,
          z: number,
          hx: number,
          hy: number,
          hz: number
        ): void {
          // Kenney platform meshes sit with base at y=0, top at y=hy*2
          const root = commands.spawn(
            Transform.fromXYZ(x, y, z),
            RigidBody3D({ type: "static" }),
            Collider3D({ shape: "box", p0: hx, p1: hy, p2: hz })
          );
          commands.spawn(
            ChildOf(root),
            Transform.fromXYZ(0, -hy, 0),
            Mesh3D({ mesh }),
            MeshMaterial({ material: kitMat }),
            CastShadows,
            ReceiveShadows
          );
        }

        // Island Course — ascending sky islands to the summit flag!
        // 1. Start Island
        spawnPlatform(mRoundGrass, 0, 0, 0, 2.3, 0.25, 2.3);
        commands.spawn(
          Transform.fromXYZ(-1.4, 0.25, -1.1),
          Mesh3D({ mesh: mGrass }),
          MeshMaterial({ material: kitMat })
        );
        commands.spawn(
          Transform.fromXYZ(1.3, 0.25, 0.9),
          Mesh3D({ mesh: mGrass }),
          MeshMaterial({ material: kitMat })
        );

        // 2. Stepping stones forward (-Z)
        spawnPlatform(mMedPlat, 0, 0.8, -4.6, 1.4, 0.27, 1.4);
        spawnPlatform(mFallingPlat, 3.2, 1.6, -6.4, 1.05, 0.25, 1.05);
        spawnPlatform(mMedPlat, 5.4, 2.4, -9.8, 1.4, 0.27, 1.4);

        // 3. Mid-island with decorative coin blocks & bricks
        spawnPlatform(mLargePlat, 1.8, 3.0, -13.5, 2.3, 0.27, 2.3);
        commands.spawn(
          Transform.fromXYZ(0.6, 3.27, -14.8),
          Mesh3D({ mesh: mBrick }),
          MeshMaterial({ material: kitMat }),
          CastShadows,
          ReceiveShadows
        );
        commands.spawn(
          Transform.fromXYZ(1.7, 3.27, -14.8),
          Mesh3D({ mesh: mBlockCoin }),
          MeshMaterial({ material: kitMat }),
          CastShadows,
          ReceiveShadows
        );
        commands.spawn(
          Transform.fromXYZ(2.8, 3.27, -14.8),
          Mesh3D({ mesh: mBrick }),
          MeshMaterial({ material: kitMat }),
          CastShadows,
          ReceiveShadows
        );

        // 4. Upper stepping stones curving left
        spawnPlatform(mFallingPlat, -2.2, 3.8, -14.2, 1.05, 0.25, 1.05);
        spawnPlatform(mMedPlat, -5.2, 4.7, -17.2, 1.4, 0.27, 1.4);
        spawnPlatform(mFallingPlat, -2.5, 5.6, -20.4, 1.05, 0.25, 1.05);

        // 5. Summit Victory Island!
        spawnPlatform(mRoundGrass, 0, 6.4, -24.5, 2.3, 0.25, 2.3);
        commands.spawn(
          Transform.fromXYZ(-1.2, 6.65, -25.4),
          Mesh3D({ mesh: mGrass }),
          MeshMaterial({ material: kitMat })
        );

        // Summit Goal Flag (Sensor3D)
        commands.spawn(
          GoalFlag,
          Transform({ position: [0, 6.65, -24.8], scale: [1.3, 1.3, 1.3] }),
          Mesh3D({ mesh: mFlag }),
          MeshMaterial({ material: kitMat }),
          CastShadows,
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "sphere", p0: 0.95 }),
          Sensor3D
        );

        state.coinAssets = { mesh: mCoin, material: coinMat };
        spawnCoins(commands, state.coinAssets);

        // Drifting background clouds
        const cloudSpots: ReadonlyArray<readonly [number, number, number, number]> = [
          [-11, 2.5, -6, 2.6],
          [12, 4.0, -10, 3.0],
          [-13, 6.5, -18, 2.8],
          [11, 7.5, -22, 3.2],
          [0, 9.5, -33, 3.6],
          [9, 1.5, 2, 2.2]
        ];
        for(let i = 0; i < cloudSpots.length; i++) {
          const [cx, cy, cz, sc] = cloudSpots[i]!;
          commands.spawn(
            Cloud({ baseX: cx, baseY: cy, baseZ: cz, speed: 0.35 + (i % 3) * 0.15, phase: i * 1.1 }),
            Transform({ position: [cx, cy, cz], scale: [sc, sc * 0.7, sc] }),
            Mesh3D({ mesh: mCloud }),
            MeshMaterial({ material: kitMat })
          );
        }

        // Player Physics Body (Box3D dynamic sphere + articulated Kenney character rig)
        const player = commands.spawn(
          Player,
          Transform.fromXYZ(...PLAYER_SPAWN),
          RigidBody3D({ type: "dynamic", linearDamping: 0.15, angularDamping: 10.0 }),
          Collider3D({ shape: "sphere", p0: 0.45 }),
          Friction3D({ value: 0.0 })
        );

        // Articulated visual rig attached to player (rotates cleanly to face movement direction)
        const visual = commands.spawn(
          ChildOf(player),
          CharacterVisual,
          Transform({ position: [0, -0.42, 0], scale: [1.35, 1.35, 1.35] })
        );

        // Leg left (Mesh0)
        commands.spawn(
          ChildOf(visual),
          Limb({ part: "legL" }),
          Transform.fromXYZ(0.125, 0.2, -0.024),
          Mesh3D({ mesh: assetServer.load(Mesh, "models/character.glb#Mesh0") }),
          MeshMaterial({ material: kitMat }),
          CastShadows
        );
        // Leg right (Mesh1)
        commands.spawn(
          ChildOf(visual),
          Limb({ part: "legR" }),
          Transform.fromXYZ(-0.125, 0.2, -0.024),
          Mesh3D({ mesh: assetServer.load(Mesh, "models/character.glb#Mesh1") }),
          MeshMaterial({ material: kitMat }),
          CastShadows
        );
        // Torso (Mesh2)
        const torso = commands.spawn(
          ChildOf(visual),
          Transform.fromXYZ(0, 0.2, -0.024),
          Mesh3D({ mesh: assetServer.load(Mesh, "models/character.glb#Mesh2") }),
          MeshMaterial({ material: kitMat }),
          CastShadows
        );
        // Arm left (Mesh3)
        commands.spawn(
          ChildOf(torso),
          Limb({ part: "armL" }),
          Transform.fromXYZ(0.3, 0.175, 0),
          Mesh3D({ mesh: assetServer.load(Mesh, "models/character.glb#Mesh3") }),
          MeshMaterial({ material: kitMat }),
          CastShadows
        );
        // Arm right (Mesh4)
        commands.spawn(
          ChildOf(torso),
          Limb({ part: "armR" }),
          Transform.fromXYZ(-0.3, 0.12, 0),
          Mesh3D({ mesh: assetServer.load(Mesh, "models/character.glb#Mesh4") }),
          MeshMaterial({ material: kitMat }),
          CastShadows
        );
        // Antenna (Mesh5)
        commands.spawn(
          ChildOf(torso),
          Limb({ part: "antenna" }),
          Transform.fromXYZ(0, 0.6, 0),
          Mesh3D({ mesh: assetServer.load(Mesh, "models/character.glb#Mesh5") }),
          MeshMaterial({ material: kitMat }),
          CastShadows
        );

        // Top-left HUD
        const panel = commands.spawn(
          UiNode({
            direction: "column",
            width: 310,
            left: 24,
            top: 24,
            padding: uiEdges(16),
            gap: 8
          }),
          BackgroundColor({ color: Color.srgb(0.06, 0.1, 0.18, 0.85) }),
          Border({ color: Color.hex(0x34d399), width: 2 })
        );
        commands.spawn(
          ChildOf(panel),
          UiNode({ height: 24 }),
          UiText({ text: "KENNEY ISLAND HOPPER 3D", fontSize: 16, color: Color.hex(0x34d399) })
        );
        commands.spawn(
          ChildOf(panel),
          HudCoins,
          UiNode({ height: 22 }),
          UiText({ text: `COINS: 0 / ${COIN_SPOTS.length}   TIME: 0.0s`, fontSize: 14, color: Color.hex(0xfacc15) })
        );
        commands.spawn(
          ChildOf(panel),
          HudStatus,
          UiNode({ height: 20 }),
          UiText({ text: "REACH THE SUMMIT FLAG!", fontSize: 13, color: Color.white() })
        );

        // Controls hint bar
        commands.spawn(
          UiNode({
            width: 700,
            height: 34,
            right: 24,
            bottom: 24,
            padding: uiEdges(8, 14),
            justify: "center"
          }),
          BackgroundColor({ color: Color.srgb(0.06, 0.1, 0.18, 0.8) }),
          Border({ color: Color.srgb(0.3, 0.45, 0.6, 0.7), width: 1 }),
          UiText({
            text: "WASD/ARROWS MOVE  |  SPACE DOUBLE-JUMP  |  Q/E ORBIT CAM  |  R RESPAWN",
            fontSize: 12,
            align: "center",
            color: Color.srgb(0.84, 0.9, 0.96)
          })
        );
      }
    ).named("IslandHopper::setupWorld");

    const updatePlayer = system(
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
          if(tf.position.y < -8 && state.sfxFall) {
            commands.spawn(AudioPlayer({ clip: state.sfxFall, bus: AudioBus.Sfx, mode: "despawn", volume: 0.75 }));
          }
          physics.teleport(player, ...PLAYER_SPAWN);
          tf.position.set(...PLAYER_SPAWN);
          vel.value.set(0, 0, 0);
          angular.value.set(0, 0, 0);
          state.jumpsLeft = 2;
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

        if(grounded && !state.wasGrounded && vel.value.y <= 0.5 && state.sfxLand) {
          commands.spawn(AudioPlayer({ clip: state.sfxLand, bus: AudioBus.Sfx, mode: "despawn", volume: 0.5 }));
        }
        if(grounded) {
          state.jumpsLeft = 2;
        }
        state.wasGrounded = grounded;

        // Jump + Double-jump
        if(wantJump && state.jumpsLeft > 0) {
          vel.value.y = state.jumpsLeft === 2 ? 9.2 : 8.4;
          state.jumpsLeft--;
          if(state.sfxJump) {
            const pitch = state.jumpsLeft === 0 ? 1.2 : 1.0;
            commands.spawn(AudioPlayer({ clip: state.sfxJump, bus: AudioBus.Sfx, mode: "despawn", volume: 0.75, pitch }));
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

        // Smooth 3rd-person orbit camera
        const cam = cameras.first();
        if(cam) {
          const [, { tf: ctf }] = cam;
          const dist = 8.5;
          const targetX = tf.position.x + Math.sin(state.cameraYaw) * dist;
          const targetY = tf.position.y + 4.4;
          const targetZ = tf.position.z + Math.cos(state.cameraYaw) * dist;
          ctf.position.x += (targetX - ctf.position.x) * Math.min(1, dt * 7);
          ctf.position.y += (targetY - ctf.position.y) * Math.min(1, dt * 7);
          ctf.position.z += (targetZ - ctf.position.z) * Math.min(1, dt * 7);
          Transform.lookAt(ctf, [tf.position.x, tf.position.y + 0.8, tf.position.z]);
        }
      }
    ).named("IslandHopper::updatePlayer");

    const updateCollectiblesAndWorld = system(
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
          for(const [ent] of coins) commands.despawn(ent);
          if(state.coinAssets) spawnCoins(commands, state.coinAssets);
        }

        // Spin coins & gently drift clouds
        const coinSet = new Set<Entity>();
        for(const [ent, { tf }] of coins) {
          coinSet.add(ent);
          tf.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], dt * 2.6));
        }

        for(const [, { cloud, tf }] of clouds) {
          tf.position.x = cloud.baseX + Math.sin(time.elapsed * cloud.speed + cloud.phase) * 2.2;
          tf.position.y = cloud.baseY + Math.cos(time.elapsed * cloud.speed * 0.7 + cloud.phase) * 0.4;
        }

        // Handle coin & goal flag pickups
        const player = players.first()?.[0];
        const flag = flags.first()?.[0];
        for(const ev of sensors.read()) {
          if(replay || ev.visitor !== player) continue;
          if(coinSet.has(ev.sensor) && !state.collectedCoins.has(ev.sensor)) {
            state.collectedCoins.add(ev.sensor);
            if(state.sfxCoin) {
              commands.spawn(AudioPlayer({ clip: state.sfxCoin, bus: AudioBus.Sfx, mode: "despawn", volume: 0.85 }));
            }
            fibers.spawn(popCoinFiber, { entity: ev.sensor, schedule: Update });
          } else if(ev.sensor === flag && !state.won) {
            state.won = true;
            if(state.sfxWin) {
              commands.spawn(AudioPlayer({ clip: state.sfxWin, bus: AudioBus.Sfx, mode: "despawn", volume: 0.9 }));
            }
          }
        }

        // Update HUD
        for(const [, { text }] of hudCoins) {
          text.text = `COINS: ${state.collectedCoins.size} / ${COIN_SPOTS.length}   TIME: ${state.elapsed.toFixed(1)}s`;
        }
        for(const [, { text }] of hudStatus) {
          text.text = state.won
            ? "SUMMIT REACHED! R TO REPLAY"
            : "REACH THE SUMMIT FLAG!";
        }
      }
    ).named("IslandHopper::updateCollectiblesAndWorld").after(updatePlayer);

    game
      .insertResource(IslandStateRes)
      .addSystem(Startup, setupWorld)
      .addSystem(Update, updatePlayer)
      .addSystem(Update, updateCollectiblesAndWorld);
  }
}

export default createGame()
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(Controls)
  .use(RenderFeature)
  .use(AudioFeature)
  .use(UiFeature)
  .use(AnimationFeature)
  .use(DiagnosticsFeature)
  .use(new Physics3DFeature({ gravity: [0, -22, 0] }))
  .use(IslandHopperFeature);
