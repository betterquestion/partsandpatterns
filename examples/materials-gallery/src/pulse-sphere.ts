import { system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { Commands, Component, mut, query, type Handle } from "partsandpatterns/ecs";
import { Color, Quat } from "partsandpatterns/math";
import {
  CastShadows,
  createSphereMesh,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  StandardMaterial,
  type StandardMaterialData
} from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { animateAccentLight } from "./lighting.ts";

const PulseSphere = Component.Tag("PulseSphere");

// Track the live-mutated hero material handle
let pulseMaterialHandle: Handle<StandardMaterialData> | null = null;

export const setupPulseSphere = system(
  {
    meshes: Assets(Mesh),
    materials: Assets(Material),
    commands: Commands
  },
  ({ meshes, materials, commands }) => {
    const heroSphereMesh = meshes.add(createSphereMesh(0.72, 36, 24));

    // Elevated pulsing hero sphere demonstrating live Assets(Material).getMut()
    pulseMaterialHandle = materials.add(
      StandardMaterial({
        baseColor: Color.srgb(0.55, 0.78, 1.0),
        emissive: Color.linear(0.15, 0.35, 0.75),
        metallic: 0.85,
        roughness: 0.18
      })
    );
    commands.spawn(
      PulseSphere(),
      Mesh3D({ mesh: heroSphereMesh }),
      MeshMaterial({ material: pulseMaterialHandle }),
      CastShadows(),
      ReceiveShadows(),
      Transform.fromXYZ(0, 2.05, -2.2)
    );
  }
).named("MaterialsGallery::setupPulseSphere");

export const animatePulseSphere = system(
  {
    time: Time,
    materials: Assets(Material),
    hero: query({ t: mut(Transform) }).where(PulseSphere)
  },
  ({ time, materials, hero }) => {
    const elapsed = time.elapsed;

    // Bob hero sphere and animate its roughness + emissive glow live
    for(const [, { t }] of hero) {
      t.position.set(0, 2.05 + Math.sin(elapsed * 2.1) * 0.25, -2.2);
      const q = Quat.fromAxisAngle([0, 1, 0], elapsed * 0.7);
      t.rotation.set(q.x, q.y, q.z, q.w);
    }

    if(pulseMaterialHandle !== null) {
      const mat = materials.getMut(pulseMaterialHandle);
      if(mat) {
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 2.5);
        mat.roughness = 0.1 + pulse * 0.55;
        mat.emissive = Color.linear(0.12 + pulse * 0.35, 0.25 + pulse * 0.5, 0.75);
      }
    }
  }
).named("MaterialsGallery::animatePulseSphere").after(animateAccentLight);
