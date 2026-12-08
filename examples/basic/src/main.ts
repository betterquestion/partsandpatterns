import {
  createGame,
  fiber,
  Fibers,
  fiberSlot,
  mountNativeApp,
  Startup,
  system,
  Update
} from "sdl-ts/app";
import { AssetPlugin, AssetServer } from "sdl-ts/assets";
import { Diagnostics, DiagnosticsPlugin, Gizmos } from "sdl-ts/diagnostics";
import { Commands, Component, defineResource, f32, mut, query } from "sdl-ts/ecs";
import { InputPlugin, Keyboard, ScanCode } from "sdl-ts/input";
import { Color, Quat } from "sdl-ts/math";
import { PlatformResource } from "sdl-ts/platform";
import {
  AmbientLight,
  camera3D,
  createCubeMesh,
  createPlaneMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  PointLight,
  RenderBackendResource,
  RenderPlugin,
  StandardMaterial
} from "sdl-ts/render";
import { Time } from "sdl-ts/time";
import { ChildOf, Transform, TransformPlugin } from "sdl-ts/transform";

const HeroCube = Component.Tag("HeroCube");
const Spin = Component.Struct("Spin", { speed: f32(1.0) });
const OrbitCamera = Component.Struct("OrbitCamera", {
  yaw: f32(0),
  distance: f32(6.5),
  height: f32(3.0)
});

interface DemoState {
  frameCount: number
}

const Demo = defineResource<DemoState>("Demo", () => ({ frameCount: 0 }));
const boostSlot = fiberSlot({ onConflict: "replace" });

function spinBoost() {
  return fiber(function* (ctx) {
    const spin = ctx.require(Spin);
    const original = spin.speed;
    spin.speed = original * 4.0;
    ctx.onExit(() => {
      spin.speed = original;
    });
    yield* ctx.wait(0.6);
  }, "spinBoost");
}

const setup = system(
  { assets: AssetServer, commands: Commands, ambient: mut(AmbientLight) },
  ({ assets, commands, ambient }) => {
    ambient.color = Color.hex(0x334155);
    ambient.brightness = 0.45;

    // Perspective camera with orbit controller
    commands.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 3.0, 6.5).lookingAt(0, 0.5, 0),
        projection: { type: "perspective", fovY: Math.PI / 3, near: 0.1, far: 100 },
        clearColor: Color.hex(0x0f172a),
        tonemapping: "aces"
      }),
      OrbitCamera({ yaw: 0, distance: 6.5, height: 3.0 })
    );

    // Warm key directional light + cool point light
    commands.spawn(
      DirectionalLight({ color: Color.srgb(1.0, 0.96, 0.9), illuminance: 14000, shadows: true }),
      Transform.lookingAt(-0.5, -1.0, -0.4)
    );
    commands.spawn(
      PointLight({ color: Color.hex(0x38bdf8), intensity: 1200, range: 14 }),
      Transform.fromXYZ(2.5, 2.5, 2.5)
    );

    // Procedural meshes & materials
    const cubeMesh = assets.add(Mesh, createCubeMesh(1.4));
    const miniCubeMesh = assets.add(Mesh, createCubeMesh(0.45));
    const sphereMesh = assets.add(Mesh, createSphereMesh(0.55, 24, 16));
    const groundMesh = assets.add(Mesh, createPlaneMesh(12, 12));

    const heroMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x3b82f6),
      roughness: 0.35,
      metallic: 0.15
    }));
    const satelliteMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xf59e0b),
      roughness: 0.25,
      metallic: 0.4
    }));
    const sphereMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x10b981),
      roughness: 0.2,
      metallic: 0.7
    }));
    const groundMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x1e293b),
      roughness: 0.85,
      metallic: 0.0
    }));

    // Ground plane
    commands.spawn(
      Mesh3D({ mesh: groundMesh }),
      MeshMaterial({ material: groundMat }),
      Transform.fromXYZ(0, -0.8, 0)
    );

    // Spinning hero cube + orbiting child satellite
    const hero = commands.spawn(
      HeroCube,
      Spin({ speed: 1.0 }),
      Mesh3D({ mesh: cubeMesh }),
      MeshMaterial({ material: heroMat }),
      Transform.fromXYZ(0, 0.6, 0)
    );

    commands.spawn(
      ChildOf(hero),
      Spin({ speed: -2.2 }),
      Mesh3D({ mesh: miniCubeMesh }),
      MeshMaterial({ material: satelliteMat }),
      Transform.fromXYZ(2.0, 0.3, 0)
    );

    // Metallic sphere off to the side
    commands.spawn(
      Mesh3D({ mesh: sphereMesh }),
      MeshMaterial({ material: sphereMat }),
      Transform.fromXYZ(-2.2, -0.25, -1.2)
    );
  }
).named("basic::setup");

const updateScene = system(
  {
    time: Time,
    kb: Keyboard,
    fibers: Fibers,
    platform: PlatformResource,
    gizmos: Gizmos,
    demo: mut(Demo),
    spinners: query({ t: mut(Transform), s: Spin }),
    heroes: query({ t: Transform }).where(HeroCube),
    cameras: query({ t: mut(Transform), orb: mut(OrbitCamera) })
  },
  ({ time, kb, fibers, platform, gizmos, demo, spinners, heroes, cameras }) => {
    demo.frameCount++;

    if(kb.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
      return;
    }

    // Space triggers a Fiber spin-boost pulse on the hero cube
    if(kb.justPressed(ScanCode.Space)) {
      for(const [heroEntity] of heroes) {
        fibers.spawn(spinBoost(), { entity: heroEntity, slot: boostSlot, schedule: "update" });
      }
    }

    // Rotate spinners
    for(const [, { t, s }] of spinners) {
      t.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], time.delta * s.speed));
    }

    // Orbit camera with WASD / Arrow keys
    for(const [, { t, orb }] of cameras) {
      if(kb.down(ScanCode.KeyA) || kb.down(ScanCode.ArrowLeft)) orb.yaw -= time.delta * 1.4;
      if(kb.down(ScanCode.KeyD) || kb.down(ScanCode.ArrowRight)) orb.yaw += time.delta * 1.4;
      if(kb.down(ScanCode.KeyW) || kb.down(ScanCode.ArrowUp)) orb.distance = Math.max(2.5, orb.distance - time.delta * 4.0);
      if(kb.down(ScanCode.KeyS) || kb.down(ScanCode.ArrowDown)) orb.distance = Math.min(14.0, orb.distance + time.delta * 4.0);

      const cx = Math.sin(orb.yaw) * orb.distance;
      const cz = Math.cos(orb.yaw) * orb.distance;
      t.position.set(cx, orb.height, cz);
      t.lookAt([0, 0.5, 0]);
    }

    // Draw immediate-mode Gizmos overlay
    gizmos.axes([0, -0.78, 0], 2.5);
    gizmos.circle([0, -0.78, 0], 2.0, Color.hex(0x475569), 36);
    gizmos.box([0, 0.6, 0], [0.85, 0.85, 0.85], Color.hex(0x22c55e));
  }
).named("basic::update");

const game = createGame({ mode: "release" })
  .insertResource(Demo, { frameCount: 0 })
  .use(AssetPlugin)
  .use(TransformPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .addSystem(Startup, setup)
  .addSystem(Update, updateScene);

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  const diag = game.world.requireResource(Diagnostics);
  const demo = game.world.requireResource(Demo);
  const backend = game.world.requireResource(RenderBackendResource);
  origShutdown();
  console.log(JSON.stringify({
    example: "basic",
    backend: backend.name,
    frames: demo.frameCount,
    entities: diag.entityCount,
    drawCalls: diag.drawCalls,
    triangles: diag.triangles
  }));
};
