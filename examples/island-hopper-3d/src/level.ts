import { system } from "partsandpatterns/app";
import { Assets, AssetServer } from "partsandpatterns/assets";
import { AudioClip, AudioListener } from "partsandpatterns/audio";
import { Commands, mut, type Handle } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import {
  AmbientLight,
  camera3D,
  CastShadows,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  StandardMaterial,
  Texture,
  type MeshData
} from "partsandpatterns/render";
import { ChildOf, Transform } from "partsandpatterns/transform";
import { BackgroundColor, Border, uiEdges, UiNode, UiText } from "partsandpatterns/ui";
import { Collider3D, Friction3D, RigidBody3D, Sensor3D } from "@partsandpatterns/physics-3d";
import {
  CharacterVisual,
  Cloud,
  Coin,
  COIN_SPOTS,
  GoalFlag,
  HudCoins,
  HudStatus,
  IslandStateRes,
  Limb,
  Player,
  PLAYER_SPAWN,
  type CoinAssets
} from "./state.ts";

export function spawnCoins(commands: Commands, { mesh, material }: CoinAssets): void {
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

export const setupWorld = system(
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
      mesh: Handle<MeshData>,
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
        width: 350,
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
