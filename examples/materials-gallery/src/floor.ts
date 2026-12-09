import { system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { Commands } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import {
  createPlaneMesh,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  StandardMaterial,
  Texture,
  type TextureData
} from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

function makeFloorChecker(size = 256, cells = 12): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const cellPx = size / cells;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const even = (Math.floor(x / cellPx) + Math.floor(y / cellPx)) % 2 === 0;
      const shade = even ? 185 : 108;
      pixels[idx] = shade;
      pixels[idx + 1] = shade + 6;
      pixels[idx + 2] = shade + 14;
      pixels[idx + 3] = 255;
    }
  }
  return { width: size, height: size, pixels };
}

export const setupFloor = system(
  {
    meshes: Assets(Mesh),
    materials: Assets(Material),
    textures: Assets(Texture),
    commands: Commands
  },
  ({ meshes, materials, textures, commands }) => {
    const floorMesh = meshes.add(createPlaneMesh(20, 14));
    const floorTex = textures.add(makeFloorChecker());

    // Checkerboard ground plane receiving shadows
    const floorMat = materials.add(
      StandardMaterial({
        baseColor: Color.white(),
        baseColorTexture: floorTex,
        roughness: 0.72,
        metallic: 0.08
      })
    );
    commands.spawn(
      Mesh3D({ mesh: floorMesh }),
      MeshMaterial({ material: floorMat }),
      ReceiveShadows(),
      Transform.fromXYZ(0, -0.65, 0)
    );
  }
).named("MaterialsGallery::setupFloor");
