import { system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { AudioBus, AudioClip, AudioPlayer, createToneClip, SpatialAudio } from "partsandpatterns/audio";
const MusicBus = new AudioBus("music");
import { Commands, Component, mut, query } from "partsandpatterns/ecs";
import { Color, Quat } from "partsandpatterns/math";
import {
  CastShadows,
  createCubeMesh,
  createPlaneMesh,
  createSphereMesh,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  StandardMaterial
} from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";

const SpinCube = Component.Tag("SpinCube");
const SoundBeacon = Component.Tag("SoundBeacon");

export const setupFloor = system(
  {
    meshes: Assets(Mesh),
    materials: Assets(Material),
    commands: Commands
  },
  ({ meshes, materials, commands }) => {
    const floorMesh = meshes.add(createPlaneMesh(16, 16));
    const floorMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.18, 0.22, 0.28), roughness: 0.8 }));

    commands.spawn(
      Mesh3D({ mesh: floorMesh }),
      MeshMaterial({ material: floorMat }),
      ReceiveShadows(),
      Transform.fromXYZ(0, -1.1, 0)
    );
  }
).named("UiAudio::setupFloor");

export const setupCube = system(
  {
    meshes: Assets(Mesh),
    materials: Assets(Material),
    commands: Commands
  },
  ({ meshes, materials, commands }) => {
    const cubeMesh = meshes.add(createCubeMesh(1.5));
    const cubeMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.22, 0.72, 0.96), metallic: 0.35, roughness: 0.28 }));

    commands.spawn(
      SpinCube(),
      Mesh3D({ mesh: cubeMesh }),
      MeshMaterial({ material: cubeMat }),
      CastShadows(),
      ReceiveShadows(),
      Transform.fromXYZ(0, 0.25, 0)
    );
  }
).named("UiAudio::setupCube");

export const setupBeacon = system(
  {
    meshes: Assets(Mesh),
    materials: Assets(Material),
    clips: Assets(AudioClip),
    commands: Commands
  },
  ({ meshes, materials, clips, commands }) => {
    const beaconClip = clips.add(createToneClip(220, 0.5, { waveform: "sine", gain: 0.12 }));
    const sphereMesh = meshes.add(createSphereMesh(0.32, 24, 16));
    const beaconMat = materials.add(StandardMaterial({
      baseColor: Color.srgb(0.98, 0.8, 0.2),
      emissive: Color.linear(0.75, 0.55, 0.1),
      roughness: 0.2
    }));

    commands.spawn(
      SoundBeacon(),
      Mesh3D({ mesh: sphereMesh }),
      MeshMaterial({ material: beaconMat }),
      CastShadows(),
      SpatialAudio({ minDistance: 1.5, maxDistance: 16, rolloff: 1.0 }),
      AudioPlayer({ clip: beaconClip, mode: "loop", volume: 0.35, bus: MusicBus }),
      Transform.fromXYZ(3.0, 0.4, 0)
    );
  }
).named("UiAudio::setupBeacon");

export const rotateCubes = system(
  {
    time: Time,
    cubes: query({ t: mut(Transform) }).where(SpinCube)
  },
  ({ time, cubes }) => {
    const elapsed = time.elapsed;
    for(const [, { t }] of cubes) {
      const q = Quat.fromAxisAngle([0.35, 1, 0.2], elapsed * 0.85);
      t.rotation.set(q.x, q.y, q.z, q.w);
    }
  }
).named("UiAudio::rotateCubes");

export const updateBeacons = system(
  {
    time: Time,
    beacons: query({ t: mut(Transform) }).where(SoundBeacon)
  },
  ({ time, beacons }) => {
    const elapsed = time.elapsed;
    const bx = Math.cos(elapsed * 1.1) * 3.1;
    const bz = Math.sin(elapsed * 1.1) * 2.4;
    for(const [, { t }] of beacons) {
      t.position.set(bx, 0.4 + Math.sin(elapsed * 2.4) * 0.25, bz);
    }
  }
).named("UiAudio::updateBeacons").after(rotateCubes);
