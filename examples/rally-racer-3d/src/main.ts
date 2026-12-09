import { createGame, Feature, Startup, system, Update, type Game } from "partsandpatterns/app";
import { AssetFeature, Assets, AssetServer } from "partsandpatterns/assets";
import { AudioBus, AudioClip, AudioFeature, AudioListener, AudioPlayer, SpatialAudio, type AudioClipData } from "partsandpatterns/audio";
import { DiagnosticsFeature, Gizmos } from "partsandpatterns/diagnostics";
import { bool, Commands, Component, defineResource, f32, i32, mut, query, type Handle } from "partsandpatterns/ecs";
import { axis2D, createActionResource, defineActions, digital, InputFeature, Keyboard, ScanCode } from "partsandpatterns/input";
import { Color, Quat, Vec3 } from "partsandpatterns/math";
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
  type StandardMaterialData
} from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { ChildOf, Transform, TransformFeature } from "partsandpatterns/transform";
import { BackgroundColor, Border, uiEdges, UiFeature, UiNode, UiText } from "partsandpatterns/ui";

const TILE_SIZE = 10;
const OUTER_HALF_X = 19.2;
const OUTER_HALF_Z = 14.2;
const INNER_HALF_X = 10.6;
const INNER_HALF_Z = 5.6;

// Clockwise oval racing line waypoints around the 4x3 circuit
const WAYPOINTS: ReadonlyArray<readonly [number, number]> = [
  [5, 10],
  [14.5, 10],
  [15.2, 6.5],
  [15.2, 0],
  [15.2, -6.5],
  [14.5, -10],
  [5, -10],
  [-5, -10],
  [-14.5, -10],
  [-15.2, -6.5],
  [-15.2, 0],
  [-15.2, 6.5],
  [-14.5, 10],
  [-5, 10]
];

const Controls = createActionResource("RallyControls", defineActions({
  drive: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: "LeftStick"
  }),
  boost: digital(ScanCode.Space, ScanCode.ShiftLeft)
}));

const Racer = Component.Struct("Racer", {
  id: i32(0),
  isPlayer: bool(false),
  speed: f32(0),
  yaw: f32(Math.PI * 0.5),
  steerAngle: f32(0),
  wheelSpin: f32(0),
  waypointIndex: i32(0),
  laneOffset: f32(0),
  targetSpeed: f32(15),
  lap: i32(1),
  progress: f32(0),
  passedHalfway: bool(false),
  skidCooldown: f32(0),
  impactCooldown: f32(0)
});

const WheelPart = Component.Struct("WheelPart", {
  isFront: bool(false),
  racerId: i32(0)
});

const PlayerEngineAudio = Component.Tag("PlayerEngineAudio");
const RaceHudLine1 = Component.Tag("RaceHudLine1");
const RaceHudLine2 = Component.Tag("RaceHudLine2");
const RaceHudLine3 = Component.Tag("RaceHudLine3");

interface RacerFrame {
  isPlayer: boolean,
  x: number,
  z: number,
  speed: number,
  yaw: number,
  steerAngle: number,
  wheelSpin: number,
  lap: number,
  progress: number,
  impactCooldown: number
}

interface RallyState {
  lapTime: number,
  bestLap: number,
  overheadCam: boolean,
  boostCharge: number,
  sfxImpact: Handle<AudioClipData> | null,
  sfxSkid: Handle<AudioClipData> | null
}

const RallyStateRes = defineResource<RallyState>("RallyState", () => ({
  lapTime: 0,
  bestLap: 0,
  overheadCam: false,
  boostCharge: 1.0,
  sfxImpact: null,
  sfxSkid: null
}));

interface TruckMeshSpec {
  readonly file: string,
  readonly bodyMesh: number,
  readonly undersideMesh: number,
  readonly wheels: ReadonlyArray<{ readonly mesh: number, readonly pos: readonly [number, number, number], readonly front: boolean }>
}

const TRUCK_SPECS: Record<"red" | "green" | "yellow" | "purple", TruckMeshSpec> = {
  red: {
    file: "models/vehicle-truck-red.glb",
    undersideMesh: 0,
    bodyMesh: 5,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 2, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 4, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  },
  green: {
    file: "models/vehicle-truck-green.glb",
    undersideMesh: 0,
    bodyMesh: 2,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 4, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 5, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  },
  yellow: {
    file: "models/vehicle-truck-yellow.glb",
    undersideMesh: 0,
    bodyMesh: 5,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 2, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 4, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  },
  purple: {
    file: "models/vehicle-truck-purple.glb",
    undersideMesh: 0,
    bodyMesh: 5,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 2, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 4, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  }
};

function spawnTruck(
  commands: Commands,
  assetServer: AssetServer,
  mat: Handle<StandardMaterialData>,
  colorKey: keyof typeof TRUCK_SPECS,
  startPos: readonly [number, number, number],
  isPlayer: boolean,
  racerId: number,
  laneOffset: number,
  targetSpeed: number,
  engineClip: Handle<AudioClipData>
): void {
  const spec = TRUCK_SPECS[colorKey];
  const root = commands.spawn(
    Racer({
      id: racerId,
      isPlayer,
      speed: 0,
      yaw: Math.PI * 0.5,
      steerAngle: 0,
      wheelSpin: 0,
      waypointIndex: 0,
      laneOffset,
      targetSpeed,
      lap: 1,
      progress: 0,
      passedHalfway: false
    }),
    Transform({
      position: [startPos[0], startPos[1], startPos[2]],
      rotation: Quat.fromAxisAngle([0, 1, 0], Math.PI * 0.5)
    })
  );

  // Body
  commands.spawn(
    ChildOf(root),
    Transform.fromXYZ(0, 0.4, 0),
    Mesh3D({ mesh: assetServer.load(Mesh, `${spec.file}#Mesh${spec.bodyMesh}`) }),
    MeshMaterial({ material: mat }),
    CastShadows,
    ReceiveShadows
  );

  // Underside
  commands.spawn(
    ChildOf(root),
    Transform.fromXYZ(0, 0.3, 0.1),
    Mesh3D({ mesh: assetServer.load(Mesh, `${spec.file}#Mesh${spec.undersideMesh}`) }),
    MeshMaterial({ material: mat }),
    CastShadows
  );

  // 4 animated wheels
  for(const w of spec.wheels) {
    commands.spawn(
      ChildOf(root),
      WheelPart({ isFront: w.front, racerId }),
      Transform.fromXYZ(w.pos[0], w.pos[1], w.pos[2]),
      Mesh3D({ mesh: assetServer.load(Mesh, `${spec.file}#Mesh${w.mesh}`) }),
      MeshMaterial({ material: mat }),
      CastShadows
    );
  }

  // Spatial engine audio on AI trucks, non-spatial speed-pitched engine on player
  if(isPlayer) {
    commands.spawn(
      ChildOf(root),
      PlayerEngineAudio,
      Transform.fromXYZ(0, 0.5, 0),
      AudioPlayer({ clip: engineClip, bus: AudioBus.Sfx, mode: "loop", volume: 0.22, pitch: 0.85 })
    );
  } else {
    commands.spawn(
      ChildOf(root),
      Transform.fromXYZ(0, 0.5, 0),
      AudioPlayer({ clip: engineClip, bus: AudioBus.Sfx, mode: "loop", volume: 0.26, pitch: 0.95 + racerId * 0.08 }),
      SpatialAudio({ minDistance: 3, maxDistance: 28, rolloff: 1.2 })
    );
  }
}

function wrapAngle(rad: number): number {
  let a = rad;
  while(a > Math.PI) a -= Math.PI * 2;
  while(a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clampToOvalTrack(pos: { x: number, z: number }): boolean {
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

class RallyRacerFeature extends Feature {
  static override readonly requires = [
    TransformFeature,
    AssetFeature,
    InputFeature,
    RenderFeature,
    AudioFeature,
    UiFeature,
    DiagnosticsFeature
  ];

  build(game: Game): void {
    const setupWorld = system(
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

        function placeTile(mesh: Handle<any>, gx: number, gz: number, yawTurns: number): void {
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

    const updateRace = system(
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

        // Keep per-truck values for collision pairs, since query rows are reused.
        const racersById = new Map<number, RacerFrame>();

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
            if(Math.abs(steerInput) > 0.7 && racer.speed > 11.5 && racer.skidCooldown <= 0 && state.sfxSkid) {
              racer.skidCooldown = 0.55;
              commands.spawn(AudioPlayer({ clip: state.sfxSkid, bus: AudioBus.Sfx, mode: "despawn", volume: 0.35 }));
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
            if(racer.isPlayer && racer.impactCooldown <= 0 && state.sfxImpact) {
              racer.impactCooldown = 0.35;
              commands.spawn(AudioPlayer({ clip: state.sfxImpact, bus: AudioBus.Sfx, mode: "despawn", volume: 0.55 }));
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

          racersById.set(racer.id, {
            isPlayer: racer.isPlayer,
            x: tf.position.x,
            z: tf.position.z,
            speed: racer.speed,
            yaw: racer.yaw,
            steerAngle: racer.steerAngle,
            wheelSpin: racer.wheelSpin,
            lap: racer.lap,
            progress: racer.progress,
            impactCooldown: racer.impactCooldown
          });
        }

        // Truck-to-truck soft bump collisions
        const racerList = [...racersById.values()];
        for(let i = 0; i < racerList.length; i++) {
          for(let j = i + 1; j < racerList.length; j++) {
            const a = racerList[i]!;
            const b = racerList[j]!;
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const dist = Math.hypot(dx, dz);
            const minDist = 2.05;
            if(dist > 0.001 && dist < minDist) {
              const push = (minDist - dist) * 0.5;
              const nx = dx / dist;
              const nz = dz / dist;
              a.x -= nx * push;
              a.z -= nz * push;
              b.x += nx * push;
              b.z += nz * push;
              const player = a.isPlayer ? a : b.isPlayer ? b : undefined;
              if(player && player.impactCooldown <= 0 && state.sfxImpact) {
                player.impactCooldown = 0.35;
                commands.spawn(AudioPlayer({ clip: state.sfxImpact, bus: AudioBus.Sfx, mode: "despawn", volume: 0.6 }));
              }
            }
          }
        }

        for(const [, { racer, tf }] of racers) {
          const resolved = racersById.get(racer.id);
          if(!resolved) continue;
          tf.position.x = resolved.x;
          tf.position.z = resolved.z;
          racer.impactCooldown = resolved.impactCooldown;
        }

        // Animate spinning & steering wheels on all trucks
        for(const [, { wheel, tf }] of wheels) {
          const rec = racersById.get(wheel.racerId);
          if(!rec) continue;
          const spinQ = Quat.fromAxisAngle([1, 0, 0], rec.wheelSpin);
          if(wheel.isFront) {
            const steerQ = Quat.fromAxisAngle([0, 1, 0], rec.steerAngle);
            tf.rotation.copy(steerQ.multiply(spinQ));
          } else {
            tf.rotation.copy(spinQ);
          }
        }

        // Camera follow + player engine pitch + HUD update
        const player = racerList.find(r => r.isPlayer);
        const cam = cameras.first();
        if(player && cam) {
          const [, { tf: ctf }] = cam;
          const px = player.x;
          const pz = player.z;
          const yaw = player.yaw;

          if(state.overheadCam) {
            const desiredX = px * 0.45;
            const desiredY = 30;
            const desiredZ = pz * 0.45 + 16;
            ctf.position.x += (desiredX - ctf.position.x) * Math.min(1, dt * 6);
            ctf.position.y += (desiredY - ctf.position.y) * Math.min(1, dt * 6);
            ctf.position.z += (desiredZ - ctf.position.z) * Math.min(1, dt * 6);
            Transform.lookAt(ctf, [px * 0.5, 0, pz * 0.5]);
          } else {
            const camDist = 8.4 + Math.max(0, player.speed) * 0.08;
            const desiredX = px - Math.sin(yaw) * camDist;
            const desiredY = 4.6;
            const desiredZ = pz - Math.cos(yaw) * camDist;
            ctf.position.x += (desiredX - ctf.position.x) * Math.min(1, dt * 7.5);
            ctf.position.y += (desiredY - ctf.position.y) * Math.min(1, dt * 7.5);
            ctf.position.z += (desiredZ - ctf.position.z) * Math.min(1, dt * 7.5);
            const lookX = px + Math.sin(yaw) * 3.5;
            const lookZ = pz + Math.cos(yaw) * 3.5;
            Transform.lookAt(ctf, [lookX, 1.1, lookZ]);
          }

          // Engine pitch tracks speed
          for(const [, { audio }] of playerEngines) {
            audio.pitch = 0.72 + Math.min(1.15, Math.abs(player.speed) / 17.5);
          }

          // Compute standing (1..4)
          let rank = 1;
          for(const other of racerList) {
            if(!other.isPlayer && other.progress > player.progress) rank++;
          }

          const kmh = Math.round(Math.abs(player.speed) * 6.8);
          const nitroPct = Math.round(state.boostCharge * 100);
          const bestStr = state.bestLap > 0 ? `${state.bestLap.toFixed(1)}s` : "--";

          for(const [, { text }] of hud1) text.text = `POS: ${rank}/${racerList.length}   LAP: ${player.lap}`;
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

    game
      .insertResource(RallyStateRes)
      .addSystem(Startup, setupWorld)
      .addSystem(Update, updateRace);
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
  .use(DiagnosticsFeature)
  .use(RallyRacerFeature);
