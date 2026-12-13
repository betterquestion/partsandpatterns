import { system } from "partsandpatterns/app";
import { Assets, AssetServer } from "partsandpatterns/assets";
import { AudioClip, AudioListener } from "partsandpatterns/audio";
import { Commands, mut, type Handle } from "partsandpatterns/ecs";
import { Color, Quat } from "partsandpatterns/math";
import {
  AmbientLight,
  camera3D,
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
import {
  INNER_HALF_X,
  INNER_HALF_Z,
  OUTER_HALF_X,
  OUTER_HALF_Z,
  RaceHudLine1,
  RaceHudLine2,
  RaceHudLine3,
  RallyStateRes,
  TILE_SIZE
} from "./state.ts";
import { spawnTruck } from "./trucks.ts";

export function wrapAngle(rad: number): number {
  let a = rad;
  while(a > Math.PI) a -= Math.PI * 2;
  while(a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function clampToOvalTrack(pos: { x: number, z: number }): boolean {
  let bumped = false;

  if(pos.x > OUTER_HALF_X) {
    pos.x = OUTER_HALF_X;
    bumped = true;
  } else if(pos.x < -OUTER_HALF_X) {
    pos.x = -OUTER_HALF_X;
    bumped = true;
  }
  if(pos.z > OUTER_HALF_Z) {
    pos.z = OUTER_HALF_Z;
    bumped = true;
  } else if(pos.z < -OUTER_HALF_Z) {
    pos.z = -OUTER_HALF_Z;
    bumped = true;
  }

  // Keep out of inner infield rectangle
  if(Math.abs(pos.x) < INNER_HALF_X && Math.abs(pos.z) < INNER_HALF_Z) {
    const dx = INNER_HALF_X - Math.abs(pos.x);
    const dz = INNER_HALF_Z - Math.abs(pos.z);
    if(dx < dz) {
      pos.x = pos.x >= 0 ? INNER_HALF_X : -INNER_HALF_X;
    } else {
      pos.z = pos.z >= 0 ? INNER_HALF_Z : -INNER_HALF_Z;
    }
    bumped = true;
  }

  return bumped;
}

export const setupWorld = system(
  {
    commands: Commands,
    assetServer: AssetServer,
    materials: mut(Assets(Material)),
    ambient: mut(AmbientLight),
    state: mut(RallyStateRes)
  },
  ({ commands, assetServer, materials, ambient, state }) => {
    ambient.color = Color.srgb(0.62, 0.72, 0.88);
    ambient.brightness = 0.55;

    const colormap = assetServer.load(Texture, "textures/colormap.png");
    const kitMat = materials.add(StandardMaterial({
      baseColor: Color.white(),
      baseColorTexture: colormap,
      roughness: 0.62,
      metallic: 0.05
    }));
    const truckMat = materials.add(StandardMaterial({
      baseColor: Color.white(),
      baseColorTexture: colormap,
      roughness: 0.35,
      metallic: 0.2
    }));

    const engineClip = assetServer.load(AudioClip, "audio/engine.wav");
    state.sfxImpact = assetServer.load(AudioClip, "audio/impact.wav");
    state.sfxSkid = assetServer.load(AudioClip, "audio/skid.wav");

    // Chase Camera + AudioListener
    commands.spawn(
      camera3D({
        transform: Transform.fromXYZ(-10, 8, 18).lookingAt(0, 0.5, 10),
        projection: { type: "perspective", fovY: 0.82, near: 0.2, far: 250 },
        clearColor: Color.srgb(0.45, 0.72, 0.94)
      }),
      AudioListener()
    );

    // Warm afternoon sunlight with shadows
    commands.spawn(
      DirectionalLight({ color: Color.srgb(1.0, 0.96, 0.86), illuminance: 13500, shadows: true }),
      Transform.fromXYZ(16, 28, 18).lookingAt(0, 0, 0)
    );

    // Load track meshes
    const mStraight = assetServer.load(Mesh, "models/track-straight.glb#Mesh0");
    const mFinish = assetServer.load(Mesh, "models/track-finish.glb#Mesh0");
    const mCorner = assetServer.load(Mesh, "models/track-corner.glb#Mesh0");
    const mTentsTrack = assetServer.load(Mesh, "models/track-tents.glb#Mesh0");
    const mForest = assetServer.load(Mesh, "models/decoration-forest.glb#Mesh0");
    const mDecoTents = assetServer.load(Mesh, "models/decoration-tents.glb#Mesh0");
    const mDecoEmpty = assetServer.load(Mesh, "models/decoration-empty.glb#Mesh0");

    function placeTile(mesh: Handle<MeshData>, gx: number, gz: number, yawTurns: number): void {
      commands.spawn(
        Transform({
          position: [(gx - 1.5) * TILE_SIZE, 0, (gz - 1) * TILE_SIZE],
          rotation: Quat.fromAxisAngle([0, 1, 0], yawTurns * Math.PI * 0.5)
        }),
        Mesh3D({ mesh }),
        MeshMaterial({ material: kitMat }),
        ReceiveShadows
      );
    }

    // 4x3 Oval Track (gx: 0..3, gz: 0..2)
    // Bottom straight (gz = 2, z = +10)
    placeTile(mCorner, 0, 2, 2);
    placeTile(mStraight, 1, 2, 1);
    placeTile(mFinish, 2, 2, 1);
    placeTile(mCorner, 3, 2, 3);

    // Side straights (gz = 1, z = 0)
    placeTile(mTentsTrack, 0, 1, 0);
    placeTile(mDecoTents, 1, 1, 0);
    placeTile(mForest, 2, 1, 1);
    placeTile(mStraight, 3, 1, 0);

    // Top straight (gz = 0, z = -10)
    placeTile(mCorner, 0, 0, 1);
    placeTile(mStraight, 1, 0, 1);
    placeTile(mTentsTrack, 2, 0, 1);
    placeTile(mCorner, 3, 0, 0);

    // Outer scenic forest & tents ring
    for(let gx = -1; gx <= 4; gx++) {
      placeTile((gx & 1) === 0 ? mForest : mDecoEmpty, gx, -1, gx % 4);
      placeTile((gx & 1) === 1 ? mForest : mDecoTents, gx, 3, (gx + 2) % 4);
    }
    for(let gz = 0; gz <= 2; gz++) {
      placeTile(mForest, -1, gz, gz);
      placeTile(mForest, 4, gz, gz + 1);
    }

    // Spawn Player (Red) + 3 AI Rival Monster Trucks (Green, Yellow, Purple)
    spawnTruck(commands, assetServer, truckMat, "red", [0.5, 0.1, 11.4], true, 0, 0, 18, engineClip);
    spawnTruck(commands, assetServer, truckMat, "green", [-2.2, 0.1, 8.6], false, 1, -1.3, 14.8, engineClip);
    spawnTruck(commands, assetServer, truckMat, "yellow", [-4.8, 0.1, 11.4], false, 2, 1.3, 15.8, engineClip);
    spawnTruck(commands, assetServer, truckMat, "purple", [-7.4, 0.1, 8.6], false, 3, 0.0, 16.5, engineClip);

    // Top-left Telemetry HUD
    const panel = commands.spawn(
      UiNode({
        direction: "column",
        width: 340,
        left: 24,
        top: 24,
        padding: uiEdges(16),
        gap: 8
      }),
      BackgroundColor({ color: Color.srgb(0.06, 0.09, 0.15, 0.86) }),
      Border({ color: Color.hex(0xf97316), width: 2 })
    );

    commands.spawn(
      ChildOf(panel),
      UiNode({ height: 24 }),
      UiText({ text: "KENNEY RALLY RACER 3D", fontSize: 17, color: Color.hex(0xfb923c) })
    );
    commands.spawn(
      ChildOf(panel),
      RaceHudLine1,
      UiNode({ height: 22 }),
      UiText({ text: "POS: 1/4   LAP: 1", fontSize: 15, color: Color.white() })
    );
    commands.spawn(
      ChildOf(panel),
      RaceHudLine2,
      UiNode({ height: 20 }),
      UiText({ text: "SPEED: 0 KM/H   NITRO: 100%", fontSize: 13, color: Color.hex(0x38bdf8) })
    );
    commands.spawn(
      ChildOf(panel),
      RaceHudLine3,
      UiNode({ height: 20 }),
      UiText({ text: "LAP TIME: 0.0s   BEST: --", fontSize: 13, color: Color.hex(0xfacc15) })
    );

    // Controls hint bar
    commands.spawn(
      UiNode({
        width: 668,
        height: 34,
        right: 24,
        bottom: 24,
        padding: uiEdges(8, 14),
        justify: "center"
      }),
      BackgroundColor({ color: Color.srgb(0.06, 0.09, 0.15, 0.82) }),
      Border({ color: Color.srgb(0.3, 0.4, 0.55, 0.7), width: 1 }),
      UiText({
        text: "WASD/ARROWS DRIVE  |  SPACE NITRO  |  C CAMERA  |  R RESET  |  ESC QUIT",
        fontSize: 12,
        align: "center",
        color: Color.srgb(0.82, 0.88, 0.96)
      })
    );
  }
).named("RallyRacer::setupWorld");
