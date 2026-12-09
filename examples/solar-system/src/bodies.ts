import { system } from "partsandpatterns/app";
import { AssetServer } from "partsandpatterns/assets";
import { Commands, type Entity, type Handle } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import {
  createCubeMesh,
  createSphereMesh,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  StandardMaterial,
  type MeshData,
  type StandardMaterialData
} from "partsandpatterns/render";
import { ChildOf, Transform } from "partsandpatterns/transform";
import { OrbitSpin, PlanetMarker } from "./components.ts";

interface SolarAssets {
  sunMesh: Handle<MeshData>,
  planetMesh: Handle<MeshData>,
  gasGiantMesh: Handle<MeshData>,
  moonMesh: Handle<MeshData>,
  stationMesh: Handle<MeshData>,
  sunMat: Handle<StandardMaterialData>,
  rockyMat: Handle<StandardMaterialData>,
  oceanMat: Handle<StandardMaterialData>,
  giantMat: Handle<StandardMaterialData>,
  moonMat: Handle<StandardMaterialData>,
  stationMat: Handle<StandardMaterialData>
}

function createSolarAssets(assets: AssetServer): SolarAssets {
  return {
    sunMesh: assets.add(Mesh, createSphereMesh(1.15, 28, 18)),
    planetMesh: assets.add(Mesh, createSphereMesh(0.45, 24, 16)),
    gasGiantMesh: assets.add(Mesh, createSphereMesh(0.75, 28, 18)),
    moonMesh: assets.add(Mesh, createSphereMesh(0.18, 16, 12)),
    stationMesh: assets.add(Mesh, createCubeMesh(0.14)),
    sunMat: assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xfbbf24),
      emissive: Color.linear(1.8, 0.9, 0.15, 1),
      unlit: true
    })),
    rockyMat: assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xef4444),
      roughness: 0.85
    })),
    oceanMat: assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x38bdf8),
      roughness: 0.35,
      metallic: 0.1
    })),
    giantMat: assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xf59e0b),
      roughness: 0.55
    })),
    moonMat: assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0xcbd5e1),
      roughness: 0.9
    })),
    stationMat: assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x22c55e),
      emissive: Color.linear(0.1, 0.6, 0.2, 1),
      metallic: 0.8,
      roughness: 0.2
    }))
  };
}

function spawnInnerPlanet(commands: Commands, sun: Entity, a: SolarAssets): void {
  // Inner rocky planet pivot -> planet
  const innerPivot = commands.spawn(ChildOf(sun), OrbitSpin({ speed: 1.3 }), Transform());
  commands.spawn(
    ChildOf(innerPivot),
    PlanetMarker,
    OrbitSpin({ speed: 2.0 }),
    Mesh3D({ mesh: a.planetMesh }),
    MeshMaterial({ material: a.rockyMat }),
    Transform({ position: [2.4, 0, 0], scale: [0.7, 0.7, 0.7] })
  );
}

function spawnOceanWorld(commands: Commands, sun: Entity, a: SolarAssets): void {
  // Ocean world pivot -> ocean world -> moon pivot -> moon -> orbital station (4-level ChildOf chain!)
  const oceanPivot = commands.spawn(ChildOf(sun), OrbitSpin({ speed: 0.75 }), Transform());
  const oceanWorld = commands.spawn(
    ChildOf(oceanPivot),
    PlanetMarker,
    OrbitSpin({ speed: 1.5 }),
    Mesh3D({ mesh: a.planetMesh }),
    MeshMaterial({ material: a.oceanMat }),
    Transform.fromXYZ(4.4, 0, 0)
  );
  const moonPivot = commands.spawn(ChildOf(oceanWorld), OrbitSpin({ speed: 2.6 }), Transform());
  const moon = commands.spawn(
    ChildOf(moonPivot),
    Mesh3D({ mesh: a.moonMesh }),
    MeshMaterial({ material: a.moonMat }),
    Transform.fromXYZ(1.05, 0.12, 0)
  );
  commands.spawn(
    ChildOf(moon),
    OrbitSpin({ speed: 5.0 }),
    Mesh3D({ mesh: a.stationMesh }),
    MeshMaterial({ material: a.stationMat }),
    Transform.fromXYZ(0.38, 0.05, 0)
  );
}

function spawnGasGiant(commands: Commands, sun: Entity, a: SolarAssets): void {
  // Outer gas giant pivot -> gas giant -> two moons
  const giantPivot = commands.spawn(ChildOf(sun), OrbitSpin({ speed: 0.4 }), Transform());
  const giant = commands.spawn(
    ChildOf(giantPivot),
    PlanetMarker,
    OrbitSpin({ speed: 0.9 }),
    Mesh3D({ mesh: a.gasGiantMesh }),
    MeshMaterial({ material: a.giantMat }),
    Transform.fromXYZ(-6.8, 0, 0)
  );
  const gMoon1Pivot = commands.spawn(ChildOf(giant), OrbitSpin({ speed: -2.0 }), Transform());
  commands.spawn(
    ChildOf(gMoon1Pivot),
    Mesh3D({ mesh: a.moonMesh }),
    MeshMaterial({ material: a.moonMat }),
    Transform.fromXYZ(1.3, 0.2, 0)
  );
  const gMoon2Pivot = commands.spawn(ChildOf(giant), OrbitSpin({ speed: 1.4 }), Transform());
  commands.spawn(
    ChildOf(gMoon2Pivot),
    Mesh3D({ mesh: a.moonMesh }),
    MeshMaterial({ material: a.rockyMat }),
    Transform({ position: [-1.85, -0.15, 0], scale: [0.85, 0.85, 0.85] })
  );
}

export const setupSolarSystem = system(
  { assets: AssetServer, commands: Commands },
  ({ assets, commands }) => {
    const solarAssets = createSolarAssets(assets);

    // Sun at origin
    const sun = commands.spawn(
      OrbitSpin({ speed: 0.25 }),
      Mesh3D({ mesh: solarAssets.sunMesh }),
      MeshMaterial({ material: solarAssets.sunMat }),
      Transform.fromXYZ(0, 0, 0)
    );

    spawnInnerPlanet(commands, sun, solarAssets);
    spawnOceanWorld(commands, sun, solarAssets);
    spawnGasGiant(commands, sun, solarAssets);
  }
).named("solar::setupBodies");
