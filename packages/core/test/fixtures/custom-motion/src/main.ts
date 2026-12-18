import { createGame, system, Update } from "partsandpatterns/app";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import { Color } from "partsandpatterns/math";
import {
  camera3D,
  createQuadMesh,
  CustomMaterial,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  RenderFeature,
  Shader,
  StandardMaterial,
  TemporalSampling
} from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import surface from "./surface.wgsl";
import velocity from "./velocity.wgsl";

const game = createGame().use(AssetFeature).use(TransformFeature).use(RenderFeature);
const world = game.world;
const camera = world.spawn(
  ...camera3D({ renderScale: 0.75, projection: { type: "orthographic", scale: 2 } }),
  TemporalSampling({ debugView: "motion", jitterScale: 1, sequenceLength: 2 })
);
const materials = world.requireResource(Assets(Material));
const shaders = world.requireResource(Assets(Shader));
const mesh = world.requireResource(Assets(Mesh)).add(createQuadMesh(2, 2));
const shader = shaders.add(surface);
const uniforms = new Float32Array([0, 1, 0, 0]);
const rigid = materials.add(CustomMaterial({ shader, uniforms, motion: "rigid" }));
const deform = materials.add(CustomMaterial({ shader, uniforms, motion: { shader: shaders.add(velocity) } }));
const off = materials.add(CustomMaterial({ shader, uniforms, motion: "off" }));
const marked = materials.add(CustomMaterial({ shader, uniforms, reactive: true }));
const standard = materials.add(StandardMaterial({ reactive: true }));
const glass = materials.add(CustomMaterial({ shader, uniforms: new Float32Array([0, 0.5, 0, 0]), blend: "alpha" }));
const half = Color.linear(1, 1, 1, 0.5);
const blend = materials.add(StandardMaterial({ alphaMode: "blend", baseColor: half }));
const add = materials.add(StandardMaterial({ alphaMode: "additive", baseColor: half }));
const actor = world.spawn(Mesh3D({ mesh }), MeshMaterial({ material: rigid }), Transform.fromXYZ(0, 0, -5));
const layer = world.spawn(Mesh3D({ mesh }), MeshMaterial({ material: blend }), Transform.fromXYZ(0, 0, -6));
let frame = 0;
game.addSystem(Update, system({}, () => {
  frame++;
  const material = world.get(actor, MeshMaterial)!;
  if(frame === 5) material.material = deform;
  if(frame === 9) material.material = off;
  world.get(actor, Transform)!.position.x = frame === 3 ? -0.25 : 0;
  uniforms[0] = frame === 7 ? -0.25 : 0;
  if(frame === 10) world.get(camera, TemporalSampling)!.debugView = "reactive";
  if(frame === 12) world.get(layer, Transform)!.position.z = -4;
  if(frame === 14) world.get(layer, MeshMaterial)!.material = add;
  if(frame === 16) world.get(layer, MeshMaterial)!.material = glass;
  if(frame === 18) material.material = blend;
  if(frame === 20) material.material = marked;
  if(frame === 22) material.material = standard;
  if(frame === 24) world.get(layer, Transform)!.position.x = 1;
  if(frame === 26) {
    material.material = rigid;
    world.get(camera, TemporalSampling)!.debugView = "motion";
  }
}));
export default game;
