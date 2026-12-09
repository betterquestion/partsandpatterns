import {
  AnimationFeature,
  AnimationPlayer3D,
  type AnimationClip3D
} from "partsandpatterns/animation";
import {
  createGame,
  defineSystemSet,
  Feature,
  inState,
  read,
  Startup,
  state,
  system,
  Update,
  type Game
} from "partsandpatterns/app";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import { AudioBus, AudioClip, AudioFeature, AudioListener, AudioPlayer, createChordClip, SpatialAudio } from "partsandpatterns/audio";
import { DiagnosticsFeature, Gizmos } from "partsandpatterns/diagnostics";
import { Commands, Component, defineResource, mut, query } from "partsandpatterns/ecs";
import { axis2D, createActionResource, defineActions, digital, InputFeature, ScanCode } from "partsandpatterns/input";
import { Color, Vec3 } from "partsandpatterns/math";
import {
  camera3D,
  Camera3D,
  CastShadows,
  createCubeMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  RenderFeature,
  StandardMaterial
} from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { BackgroundColor, UiFeature, UiNode } from "partsandpatterns/ui";
import {
  Collider3D,
  CollisionStarted3D,
  Physics3DFeature,
  Restitution3D,
  RigidBody3D,
  Sensor3D,
  SensorEntered3D,
  SpatialQuery3D
} from "@partsandpatterns/physics-3d";

const GameState = state<"playing" | "paused">("GameState", "playing");
const InputSet = defineSystemSet("Input3D");
const GameplaySet = defineSystemSet("Gameplay3D");
const CameraSet = defineSystemSet("Camera3D");

const Marble = Component.Tag("Marble");
const Checkpoint = Component.Tag("Checkpoint");

const ArenaStats = defineResource("ArenaStats", () => ({ hits: 0, checkpoints: 0 }));

const Controls = createActionResource("MarbleControls", defineActions({
  steer: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: "LeftStick"
  }),
  hop: digital(ScanCode.Space)
}));

class MarbleArenaFeature extends Feature {
  static override readonly requires = [TransformFeature, AssetFeature, RenderFeature, Physics3DFeature, AnimationFeature, AudioFeature];

  build(game: Game): void {
    const setupArena = system(
      {
        commands: Commands,
        meshes: mut(Assets(Mesh)),
        materials: mut(Assets(Material)),
        clips: mut(Assets(AudioClip))
      },
      ({ commands, meshes, materials, clips }) => {
        const boxMesh = meshes.add(createCubeMesh(1));
        const sphereMesh = meshes.add(createSphereMesh(0.5, 24, 16));

        const floorMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.16, 0.2, 0.28), roughness: 0.7 }));
        const wallMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.32, 0.36, 0.48), roughness: 0.5 }));
        const marbleMat = materials.add(StandardMaterial({ baseColor: Color.srgb(1.0, 0.38, 0.22), metallic: 0.25, roughness: 0.25 }));
        const bumperMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.2, 0.85, 0.6), roughness: 0.3 }));
        const crateMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.95, 0.62, 0.18), roughness: 0.45 }));
        const beaconMat = materials.add(StandardMaterial({ baseColor: Color.srgb(1.0, 0.88, 0.2), roughness: 0.2 }));

        const ambientChime = clips.add(createChordClip([261.6, 329.6, 392.0], 0.4, { gain: 0.15 }));

        // Camera + Listener
        commands.spawn(
          camera3D({
            transform: Transform.fromXYZ(0, 7, 10).lookingAt(0, 0.5, 0),
            projection: { type: "perspective", fovY: 0.8 },
            clearColor: Color.srgb(0.06, 0.08, 0.13)
          }),
          AudioListener()
        );

        // Sun light with shadows
        commands.spawn(
          DirectionalLight({ color: Color.srgb(1, 0.97, 0.92), illuminance: 12000, shadows: true }),
          Transform.fromXYZ(6, 12, 6).lookingAt(0, 0, 0)
        );

        // Arena floor (Box3D static hull)
        commands.spawn(
          Transform({ position: [0, -0.5, 0], scale: [16, 1, 16] }),
          Mesh3D({ mesh: boxMesh }),
          MeshMaterial({ material: floorMat }),
          ReceiveShadows,
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "box", p0: 8, p1: 0.5, p2: 8 })
        );

        // 4 Arena walls
        const walls: Array<[number, number, number, number, number, number]> = [
          [0, 0.5, -8, 16, 1, 0.6],
          [0, 0.5, 8, 16, 1, 0.6],
          [-8, 0.5, 0, 0.6, 1, 16],
          [8, 0.5, 0, 0.6, 1, 16]
        ];
        for(const [x, y, z, sx, sy, sz] of walls) {
          commands.spawn(
            Transform({ position: [x, y, z], scale: [sx, sy, sz] }),
            Mesh3D({ mesh: boxMesh }),
            MeshMaterial({ material: wallMat }),
            CastShadows,
            ReceiveShadows,
            RigidBody3D({ type: "static" }),
            Collider3D({ shape: "box", p0: sx * 0.5, p1: sy * 0.5, p2: sz * 0.5 }),
            Restitution3D({ value: 0.6 })
          );
        }

        // Player Marble (Box3D dynamic sphere)
        commands.spawn(
          Marble,
          Transform.fromXYZ(0, 2.2, 3.5),
          Mesh3D({ mesh: sphereMesh }),
          MeshMaterial({ material: marbleMat }),
          CastShadows,
          RigidBody3D({ type: "dynamic", linearDamping: 0.25 }),
          Collider3D({ shape: "sphere", p0: 0.5 }),
          Restitution3D({ value: 0.45 })
        );

        // Bouncy obstacle pillars
        const bumpers: Array<[number, number]> = [[-2.5, 0], [2.5, 0], [0, -2.5]];
        for(const [bx, bz] of bumpers) {
          commands.spawn(
            Transform({ position: [bx, 0.6, bz], scale: [1.1, 1.2, 1.1] }),
            Mesh3D({ mesh: boxMesh }),
            MeshMaterial({ material: bumperMat }),
            CastShadows,
            RigidBody3D({ type: "static" }),
            Collider3D({ shape: "box", p0: 0.55, p1: 0.6, p2: 0.55 }),
            Restitution3D({ value: 0.9 })
          );
        }

        // Dynamic physics crates to knock over
        const crates: Array<[number, number, number]> = [
          [-0.55, 0.45, 0.8],
          [0.55, 0.45, 0.8],
          [0.0, 1.35, 0.8],
          [0.0, 0.45, -0.3]
        ];
        for(const [cx, cy, cz] of crates) {
          commands.spawn(
            Transform({ position: [cx, cy, cz], scale: [0.85, 0.85, 0.85] }),
            Mesh3D({ mesh: boxMesh }),
            MeshMaterial({ material: crateMat }),
            CastShadows,
            ReceiveShadows,
            RigidBody3D({ type: "dynamic", linearDamping: 0.15 }),
            Collider3D({ shape: "box", p0: 0.425, p1: 0.425, p2: 0.425, density: 0.4 }),
            Restitution3D({ value: 0.35 })
          );
        }

        // Animated 3D keyframe checkpoint beacon with spatial audio + sensor
        const hoverClip: AnimationClip3D = {
          name: "beacon-hover",
          duration: 2.0,
          channels: [
            {
              targetJoint: -1,
              path: "translation",
              interpolation: "linear",
              times: new Float32Array([0, 1.0, 2.0]),
              values: new Float32Array([0, 1.0, -5.0, 0, 1.6, -5.0, 0, 1.0, -5.0])
            }
          ]
        };
        commands.spawn(
          Checkpoint,
          Transform({ position: [0, 1.0, -5.0], scale: [0.9, 0.9, 0.9] }),
          Mesh3D({ mesh: sphereMesh }),
          MeshMaterial({ material: beaconMat }),
          AnimationPlayer3D({ clip: hoverClip, loop: true }),
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "sphere", p0: 0.7 }),
          Sensor3D,
          AudioPlayer({ clip: ambientChime, bus: AudioBus.Music, mode: "loop" }),
          SpatialAudio({ minDistance: 2, maxDistance: 20 })
        );

        // HUD container
        commands.spawn(
          UiNode({ width: 240, height: 42 }),
          BackgroundColor({ color: Color.srgb(0.05, 0.07, 0.12, 0.8) })
        );
      }
    ).named("MarbleArenaFeature::setupArena");

    const steerMarble = system(
      {
        controls: Controls,
        physics: mut(SpatialQuery3D),
        marbles: query({ tf: Transform }).where(Marble)
      },
      ({ controls, physics, marbles }) => {
        const steer = controls.vec2("steer");
        const hop = controls.pressed("hop");
        for(const [entity, { tf }] of marbles) {
          if(Math.abs(steer.x) > 0.01 || Math.abs(steer.y) > 0.01) {
            physics.applyImpulse(entity, steer.x * 0.65, 0, -steer.y * 0.65);
          }
          if(hop) {
            const ground = physics.raycast([tf.position.x, tf.position.y - 0.4, tf.position.z], [0, -1, 0], 0.3);
            if(ground) {
              physics.applyImpulse(entity, 0, 6.0, 0);
            }
          }
        }
      }
    ).inSet(InputSet).named("MarbleArenaFeature::steerMarble");

    const trackEvents = system(
      {
        contacts: read(CollisionStarted3D),
        sensors: read(SensorEntered3D),
        stats: mut(ArenaStats)
      },
      ({ contacts, sensors, stats }) => {
        for(const _c of contacts) stats.hits++;
        for(const _s of sensors) stats.checkpoints++;
      }
    ).inSet(GameplaySet).named("MarbleArenaFeature::trackEvents");

    const followCamera = system(
      {
        marbles: query({ tf: Transform }).where(Marble),
        cameras: query({ tf: mut(Transform) }).where(Camera3D),
        gizmos: mut(Gizmos)
      },
      ({ marbles, cameras, gizmos }) => {
        const m = marbles.first();
        const cam = cameras.first();
        if(m && cam) {
          const [, { tf: mtf }] = m;
          const [, { tf: ctf }] = cam;
          ctf.position.x += (mtf.position.x - ctf.position.x) * 0.08;
          ctf.position.z += (mtf.position.z + 9.0 - ctf.position.z) * 0.08;
          gizmos.axes(new Vec3(mtf.position.x, mtf.position.y + 0.8, mtf.position.z), 0.4);
        }
      }
    ).inSet(CameraSet).named("MarbleArenaFeature::followCamera");

    game
      .insertResource(ArenaStats)
      .configureSetChain(Update, InputSet, GameplaySet, CameraSet)
      .configureSet(Update, GameplaySet, { runIf: inState(GameState, "playing") })
      .addSystem(Startup, setupArena)
      .addSystem(Update, steerMarble)
      .addSystem(Update, trackEvents)
      .addSystem(Update, followCamera);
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
  .use(AnimationFeature)
  .use(DiagnosticsFeature)
  .use(new Physics3DFeature({ gravity: [0, -14, 0] }))
  .use(MarbleArenaFeature);
