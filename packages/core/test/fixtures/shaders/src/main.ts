import { createGame, system, Update } from "partsandpatterns/app";
import { AssetFeature, AssetServer } from "partsandpatterns/assets";
import { InputFeature, Keyboard, ScanCode } from "partsandpatterns/input";
import { PlatformResource } from "partsandpatterns/platform";
import {
  Camera2D,
  ComputePass,
  createQuadMesh,
  CustomMaterial,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  RenderFeature,
  RenderGraphResource,
  RenderLayers,
  RenderTexture,
  Shader,
  StorageBuffer,
  Texture
} from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import pixelate from "./pixelate.wgsl";
import landscape from "./sunset.wgsl";
import ridges from "./ridges.compute.wgsl";

const game = createGame().use(AssetFeature).use(TransformFeature).use(InputFeature).use(RenderFeature);
const world = game.world;
const assets = world.requireResource(AssetServer);
const phase = assets.add(StorageBuffer, new Uint8Array(new Float32Array([0.3, 1.2, 3, 4]).buffer));
const height = assets.add(StorageBuffer, new Uint8Array(512 * 16));
const params = new Float32Array([0, 0.082, 0, 0]);
world.requireResource(RenderGraphResource).addNode(ComputePass({
  name: "Ridges",
  shader: assets.add(Shader, ridges),
  inputs: [phase],
  outputs: [height],
  uniforms: params,
  groups: [16, 1, 1]
}));
const sky = assets.add(Texture, {
  width: 1,
  height: 4,
  pixels: new Uint8Array([79, 58, 136, 255, 237, 99, 116, 255, 255, 180, 105, 255, 254, 225, 131, 255])
});
const material = assets.add(Material, CustomMaterial({
  shader: assets.add(Shader, landscape),
  uniforms: new Float32Array([1, 1, 1, 1]),
  inputs: [height],
  textures: [{ texture: sky, sampler: "clamp" }],
  cull: "none",
  depthWrite: false
}));
const quad = assets.add(Mesh, createQuadMesh(720, 450));
world.spawn(Mesh3D({ mesh: quad }), MeshMaterial({ material }));

// The optional second pass samples the output of the landscape camera.
const target = assets.add(Texture, RenderTexture(720, 450));
const filtered = assets.add(Material, CustomMaterial({
  shader: assets.add(Shader, pixelate),
  textures: [{ texture: target, sampler: "clamp" }],
  cull: "none"
}));
world.spawn(Mesh3D({ mesh: quad }), MeshMaterial({ material: filtered }), RenderLayers({ mask: 2 }));
const screen = world.spawn(Camera2D(), Transform.fromXYZ(0, 0, 2), RenderLayers({ mask: 1 }));
const source = world.spawn(Camera2D({ target, active: false }), Transform.fromXYZ(0, 0, 2));
world.requireResource(RenderGraphResource).setCameraDependencies([[source, screen]]);

game.addSystem(Update, system({ keys: Keyboard, platform: PlatformResource }, ({ keys, platform }) => {
  if(keys.justPressed(ScanCode.Space)) params[0] = params[0] ? 0 : 3.6;
  if(keys.justPressed(ScanCode.KeyP)) {
    const camera = world.get(source, Camera2D)!;
    camera.active = !camera.active;
    world.get(screen, RenderLayers)!.mask = camera.active ? 2 : 1;
  }
  if(keys.justPressed(ScanCode.Escape)) platform.application.requestQuit();
}));
export default game;
