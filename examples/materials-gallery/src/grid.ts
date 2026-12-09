import { system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { Commands } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import {
  CastShadows,
  createSphereMesh,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  StandardMaterial
} from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

export const setupSphereGrid = system(
  {
    meshes: Assets(Mesh),
    materials: Assets(Material),
    commands: Commands
  },
  ({ meshes, materials, commands }) => {
    const sphereMesh = meshes.add(createSphereMesh(0.58, 32, 20));

    // 5x3 PBR matrix:
    // Columns (X): roughness 0.08 -> 0.95
    // Rows (Z): metallic 0.0 (crimson ceramic), 0.45 (emerald alloy), 0.85 (gold metal)
    const roughnessSteps = [0.08, 0.28, 0.5, 0.72, 0.95];
    const rowConfigs: Array<{ z: number, metallic: number, color: Color }> = [
      { z: -2.2, metallic: 0.0, color: Color.srgb(0.86, 0.24, 0.28) },
      { z: 0.0, metallic: 0.45, color: Color.srgb(0.22, 0.74, 0.58) },
      { z: 2.2, metallic: 0.85, color: Color.srgb(0.95, 0.78, 0.32) }
    ];

    for(let r = 0; r < rowConfigs.length; r++) {
      const row = rowConfigs[r]!;
      for(let c = 0; c < roughnessSteps.length; c++) {
        const x = (c - 2) * 1.65;
        const roughness = roughnessSteps[c]!;
        const mat = materials.add(
          StandardMaterial({
            baseColor: row.color,
            metallic: row.metallic,
            roughness
          })
        );
        commands.spawn(
          Mesh3D({ mesh: sphereMesh }),
          MeshMaterial({ material: mat }),
          CastShadows(),
          ReceiveShadows(),
          Transform.fromXYZ(x, 0.05, row.z)
        );
      }
    }
  }
).named("MaterialsGallery::setupSphereGrid");
