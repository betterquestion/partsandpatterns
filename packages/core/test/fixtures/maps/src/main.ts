import { createGame, system, Update } from "../../../../src/app/index.ts";
import { AssetFeature, Assets } from "../../../../src/assets/index.ts";
import { InputFeature, Keyboard, ScanCode } from "../../../../src/input/index.ts";
import { Color } from "../../../../src/math/index.ts";
import { PlatformResource } from "../../../../src/platform/index.ts";
import {
  AmbientLight,
  Camera3D,
  CastShadows,
  createPlaneMesh,
  createQuadMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  RenderFeature,
  StandardMaterial,
  Texture
} from "../../../../src/render/index.ts";
import { Transform, TransformFeature } from "../../../../src/transform/index.ts";

const game = createGame().use(AssetFeature).use(TransformFeature).use(InputFeature).use(RenderFeature);
const world = game.world;
const textures = world.requireResource(Assets(Texture));
const meshes = world.requireResource(Assets(Mesh));
const materials = world.requireResource(Assets(Material));

function paint(pixel: (u: number, v: number, tile: boolean) => number[]) {
  const width = 256;
  const pixels = new Uint8Array(width * width * 4);
  for(let y = 0; y < width; y++) {
    for(let x = 0; x < width; x++) {
      const u = x / width;
      const v = y / width;
      pixels.set(pixel(u, v, (Math.floor(u * 12) + Math.floor(v * 6)) % 2 === 1), 4 * (y * width + x));
    }
  }
  return textures.add({ width, height: width, pixels });
}

const normal = paint((u, v) => [128 + 94 * Math.sin(u * 75.4), 128 + 60 * Math.cos(v * 37.7), 219, 255]);
const mr = paint((u, v, tile) => tile ? [0, 70, 255, 255] : [0, 238, 0, 255]);
const ao = paint((u, v, tile) => [tile ? 0 : 255, 0, 0, 255]);
const glow = paint((u, v) => Math.abs(Math.sin(u * 37.7) * Math.sin(v * 18.85)) > 0.48 ? [255, 142, 26, 255] : [0, 0, 0, 255]);
const cutout = paint((u, v) => {
  const r = Math.hypot(u - 0.5, v - 0.5);
  return [255, 110, 55, r < 0.46 && (r > 0.39 || r < 0.12 || Math.cos(6 * Math.atan2(u - 0.5, v - 0.5)) > 0.55) ? 255 : 0];
});
world.requireResource(AmbientLight).brightness = 0.6;
world.spawn(Camera3D({ projectionType: "orthographic", orthoScale: 3.25 }), Transform.fromXYZ(0, 5, 8).lookingAt(0, 0.6, 0));
world.spawn(DirectionalLight({ shadows: true, illuminance: 23500 }), Transform.fromXYZ(-4, 7, -5).lookingAt(0, 0, 0));
const floor = meshes.add(createPlaneMesh(16, 14));
const mat = materials.add(StandardMaterial({ baseColor: Color.linear(0.12, 0.15, 0.22) }));
world.spawn(Mesh3D({ mesh: floor }), MeshMaterial({ material: mat }), ReceiveShadows());
const sphere = meshes.add(createSphereMesh(0.96, 64, 40));
const balls = Array.from({ length: 4 }, (_, i) => {
  const material = materials.add(StandardMaterial({ baseColor: Color.linear(0.13, 0.55, 0.84), roughness: 0.85 }));
  world.spawn(Mesh3D({ mesh: sphere }), MeshMaterial({ material }), Transform.fromXYZ(2.22 * (i - 1.5), 1, -1.7), CastShadows());
  return material;
});
const card = materials.add(StandardMaterial({ baseColorTexture: cutout, doubleSided: true, emissive: Color.linear(0.64, 0.09, 0.01) }));
world.spawn(Mesh3D({ mesh: meshes.add(createQuadMesh(2.3, 2.3)) }), MeshMaterial({ material: card }), Transform.fromXYZ(-0.7, 1.34, 2.7), CastShadows());

let enabled = false;
game.addSystem(Update, system({ keys: Keyboard, platform: PlatformResource }, ({ keys, platform }) => {
  if(keys.justPressed(ScanCode.Space)) {
    enabled = !enabled;
    materials.getMut(balls[0]!)!.normalTexture = enabled ? normal : undefined;
    const metal = materials.getMut(balls[1]!)!;
    metal.metallic = enabled ? 1 : 0;
    metal.metallicRoughnessTexture = enabled ? mr : undefined;
    materials.getMut(balls[2]!)!.occlusionTexture = enabled ? ao : undefined;
    const light = materials.getMut(balls[3]!)!;
    light.emissive = enabled ? Color.linear(2, 2, 2) : Color.black();
    light.emissiveTexture = enabled ? glow : undefined;
    materials.getMut(card)!.alphaMode = enabled ? "mask" : "opaque";
  }
  if(keys.justPressed(ScanCode.Escape)) platform.application.requestQuit();
}));
export default game;
