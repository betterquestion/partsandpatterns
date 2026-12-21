import { fiber, Fibers, fiberSlot, system } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetServer } from "partsandpatterns/assets";
import { Commands, Component, f32, mut, query } from "partsandpatterns/ecs";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { Color, Quat } from "partsandpatterns/math";
import {
  CastShadows,
  createCheckerboardTexture,
  createCubeMesh,
  createPlaneMesh,
  createSphereMesh,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  StandardMaterial,
  Texture
} from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { ChildOf, Transform } from "partsandpatterns/transform";

export const HeroCube = Component.Tag("HeroCube");
export const Spin = Component.Struct("Spin", { speed: f32(1.0) });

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

export const setupScene = system(
  { assets: AssetServer, commands: Commands },
  ({ assets, commands }) => {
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
    const groundTex = assets.add(Texture, createCheckerboardTexture(256, 8, [66, 82, 110, 255], [38, 49, 70, 255]));
    const groundMat = assets.add(Material, StandardMaterial({
      baseColor: Color.white(),
      baseColorTexture: groundTex,
      roughness: 0.85,
      metallic: 0.0
    }));

    // Ground plane (textured + receives shadows)
    commands.spawn(
      ReceiveShadows,
      Mesh3D({ mesh: groundMesh }),
      MeshMaterial({ material: groundMat }),
      Transform.fromXYZ(0, -0.8, 0)
    );

    // Spinning hero cube + orbiting child satellite (cast & receive shadows)
    const hero = commands.spawn(
      HeroCube,
      CastShadows,
      ReceiveShadows,
      Spin({ speed: 1.0 }),
      Mesh3D({ mesh: cubeMesh }),
      MeshMaterial({ material: heroMat }),
      Transform.fromXYZ(0, 0.6, 0)
    );

    commands.spawn(
      ChildOf(hero),
      CastShadows,
      ReceiveShadows,
      Spin({ speed: -2.2 }),
      Mesh3D({ mesh: miniCubeMesh }),
      MeshMaterial({ material: satelliteMat }),
      Transform.fromXYZ(2.0, 0.3, 0)
    );

    // Metallic sphere off to the side
    commands.spawn(
      CastShadows,
      ReceiveShadows,
      Mesh3D({ mesh: sphereMesh }),
      MeshMaterial({ material: sphereMat }),
      Transform.fromXYZ(-2.2, -0.25, -1.2)
    );
  }
).named("basic::setupScene");

export const handleSpinBoost = system(
  {
    kb: Keyboard,
    fibers: Fibers,
    heroes: query({ t: Transform }).where(HeroCube)
  },
  ({ kb, fibers, heroes }) => {
    // Space triggers a Fiber spin-boost pulse on the hero cube
    if(kb.justPressed(ScanCode.Space)) {
      for(const { $entity: heroEntity } of heroes) {
        fibers.spawn(spinBoost(), { entity: heroEntity, slot: boostSlot, schedule: Schedule.Update });
      }
    }
  }
).named("basic::spinBoost");

export const rotateSpinners = system(
  {
    time: Time,
    spinners: query({ t: mut(Transform), s: Spin })
  },
  ({ time, spinners }) => {
    // Rotate spinners
    for(const { t, s } of spinners) {
      t.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], time.delta * s.speed));
    }
  }
).named("basic::rotateSpinners").after(handleSpinBoost);
