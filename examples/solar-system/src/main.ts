import { createGame, Startup, system, Update } from "sdl-ts/app";
import { AssetPlugin, AssetServer } from "sdl-ts/assets";
import { DiagnosticsPlugin, Gizmos } from "sdl-ts/diagnostics";
import { Commands, Component, f32, mut, query } from "sdl-ts/ecs";
import { InputPlugin, Keyboard, ScanCode } from "sdl-ts/input";
import { Color, Quat } from "sdl-ts/math";
import { PlatformResource } from "sdl-ts/platform";
import {
  AmbientLight,
  camera3D,
  createCubeMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  PointLight,
  RenderPlugin,
  StandardMaterial
} from "sdl-ts/render";
import { Time } from "sdl-ts/time";
import { ChildOf, GlobalTransform, Transform, TransformPlugin } from "sdl-ts/transform";

const OrbitSpin = Component.Struct("OrbitSpin", {
  speed: f32(1.0),
  tiltX: f32(0.0)
});

const PlanetMarker = Component.Tag("PlanetMarker");

const setup = system(
  { assets: AssetServer, commands: Commands, ambient: mut(AmbientLight) },
  ({ assets, commands, ambient }) => {
    ambient.color = Color.hex(0x1e293b);
    ambient.brightness = 0.25;

    commands.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 7.5, 11.5).lookingAt(0, 0, 0),
        projection: { type: "perspective", fovY: Math.PI / 3.2, near: 0.1, far: 150 },
        clearColor: Color.hex(0x030712),
        tonemapping: "aces"
      })
    );

    // Subtle rim directional light + bright solar point light at the origin
    commands.spawn(
      DirectionalLight({ color: Color.hex(0x64748b), illuminance: 1800, shadows: false }),
      Transform.lookingAt(0.3, -1.0, -0.5)
    );
    commands.spawn(
      PointLight({ color: Color.hex(0xfde68a), intensity: 4500, range: 30 }),
      Transform.fromXYZ(0, 0, 0)
    );

    const sunMesh = assets.add(Mesh, createSphereMesh(1.15, 28, 18));
    const planetMesh = assets.add(Mesh, createSphereMesh(0.45, 24, 16));
    const gasGiantMesh = assets.add(Mesh, createSphereMesh(0.75, 28, 18));
    const moonMesh = assets.add(Mesh, createSphereMesh(0.18, 16, 12));
    const stationMesh = assets.add(Mesh, createCubeMesh(0.14));

    const sunMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xfbbf24),
      emissive: Color.linear(1.8, 0.9, 0.15, 1),
      unlit: true
    }));
    const rockyMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xef4444),
      roughness: 0.85
    }));
    const oceanMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x38bdf8),
      roughness: 0.35,
      metallic: 0.1
    }));
    const giantMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xf59e0b),
      roughness: 0.55
    }));
    const moonMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xcbd5e1),
      roughness: 0.9
    }));
    const stationMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x22c55e),
      emissive: Color.linear(0.1, 0.6, 0.2, 1),
      metallic: 0.8,
      roughness: 0.2
    }));

    // Sun at origin
    const sun = commands.spawn(
      OrbitSpin({ speed: 0.25 }),
      Mesh3D({ mesh: sunMesh }),
      MeshMaterial({ material: sunMat }),
      Transform.fromXYZ(0, 0, 0)
    );

    // Inner rocky planet pivot -> planet
    const innerPivot = commands.spawn(ChildOf(sun), OrbitSpin({ speed: 1.3 }), Transform());
    commands.spawn(
      ChildOf(innerPivot),
      PlanetMarker,
      OrbitSpin({ speed: 2.0 }),
      Mesh3D({ mesh: planetMesh }),
      MeshMaterial({ material: rockyMat }),
      Transform({ position: [2.4, 0, 0], scale: [0.7, 0.7, 0.7] })
    );

    // Ocean world pivot -> ocean world -> moon pivot -> moon -> orbital station (4-level ChildOf chain!)
    const oceanPivot = commands.spawn(ChildOf(sun), OrbitSpin({ speed: 0.75 }), Transform());
    const oceanWorld = commands.spawn(
      ChildOf(oceanPivot),
      PlanetMarker,
      OrbitSpin({ speed: 1.5 }),
      Mesh3D({ mesh: planetMesh }),
      MeshMaterial({ material: oceanMat }),
      Transform.fromXYZ(4.4, 0, 0)
    );
    const moonPivot = commands.spawn(ChildOf(oceanWorld), OrbitSpin({ speed: 2.6 }), Transform());
    const moon = commands.spawn(
      ChildOf(moonPivot),
      Mesh3D({ mesh: moonMesh }),
      MeshMaterial({ material: moonMat }),
      Transform.fromXYZ(1.05, 0.12, 0)
    );
    commands.spawn(
      ChildOf(moon),
      OrbitSpin({ speed: 5.0 }),
      Mesh3D({ mesh: stationMesh }),
      MeshMaterial({ material: stationMat }),
      Transform.fromXYZ(0.38, 0.05, 0)
    );

    // Outer gas giant pivot -> gas giant -> two moons
    const giantPivot = commands.spawn(ChildOf(sun), OrbitSpin({ speed: 0.4 }), Transform());
    const giant = commands.spawn(
      ChildOf(giantPivot),
      PlanetMarker,
      OrbitSpin({ speed: 0.9 }),
      Mesh3D({ mesh: gasGiantMesh }),
      MeshMaterial({ material: giantMat }),
      Transform.fromXYZ(-6.8, 0, 0)
    );
    const gMoon1Pivot = commands.spawn(ChildOf(giant), OrbitSpin({ speed: -2.0 }), Transform());
    commands.spawn(
      ChildOf(gMoon1Pivot),
      Mesh3D({ mesh: moonMesh }),
      MeshMaterial({ material: moonMat }),
      Transform.fromXYZ(1.3, 0.2, 0)
    );
    const gMoon2Pivot = commands.spawn(ChildOf(giant), OrbitSpin({ speed: 1.4 }), Transform());
    commands.spawn(
      ChildOf(gMoon2Pivot),
      Mesh3D({ mesh: moonMesh }),
      MeshMaterial({ material: rockyMat }),
      Transform({ position: [-1.85, -0.15, 0], scale: [0.85, 0.85, 0.85] })
    );
  }
).named("solar::setup");

const updateOrbits = system(
  {
    time: mut(Time),
    kb: Keyboard,
    platform: PlatformResource,
    gizmos: Gizmos,
    spinners: query({ t: mut(Transform), spin: OrbitSpin }),
    planets: query({ gt: GlobalTransform }).where(PlanetMarker)
  },
  ({ time, kb, platform, gizmos, spinners, planets }) => {
    if(kb.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
      return;
    }

    // Time-scale controls via VirtualClock
    if(kb.justPressed(ScanCode.Digit1)) time.scale = 0.25;
    if(kb.justPressed(ScanCode.Digit2)) time.scale = 1.0;
    if(kb.justPressed(ScanCode.Digit3)) time.scale = 3.0;
    if(kb.justPressed(ScanCode.KeyP)) {
      if(time.paused) time.unpause();
      else time.pause();
    }

    for(const [, { t, spin }] of spinners) {
      t.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], time.delta * spin.speed));
    }

    // Draw orbital rings
    gizmos.circle([0, 0, 0], 2.4, Color.hex(0x334155), 48);
    gizmos.circle([0, 0, 0], 4.4, Color.hex(0x334155), 64);
    gizmos.circle([0, 0, 0], 6.8, Color.hex(0x334155), 72);

    // Draw subtle vertical marker rays above each planet
    for(const [, { gt }] of planets) {
      const m = gt.matrix.data;
      gizmos.ray([m[12]!, m[13]!, m[14]!], [0, 1, 0], 1.1, Color.hex(0x475569));
    }
  }
).named("solar::update");

export default createGame({ mode: "release" })
  .use(AssetPlugin)
  .use(TransformPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .addSystem(Startup, setup)
  .addSystem(Update, updateOrbits);
