import { createGame, system, Update } from "partsandpatterns/app";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import { Mat4 } from "partsandpatterns/math";
import {
  camera3D,
  createCubeMesh,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  RenderFeature,
  Skin,
  StandardMaterial,
  TemporalSampling
} from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";

const game = createGame().use(AssetFeature).use(TransformFeature).use(RenderFeature);
const world = game.world;
const camera = world.spawn(
  ...camera3D({ renderScale: 0.75, projection: { type: "orthographic", scale: 2 } }),
  TemporalSampling({ debugView: "motion", jitterScale: 1, sequenceLength: 2 })
);
const cube = createCubeMesh(1);
const joints = new Uint16Array(cube.vertexCount * 4);
const weights = new Float32Array(joints.length);
for(let i = 0; i < cube.vertexCount; i++) {
  const top = cube.positions[i * 3 + 1]! > 0;
  joints[i * 4 + 1] = 1;
  weights.set(top ? [0.25, 0.75] : [1, 0], i * 4);
}
const actor = world.spawn(
  Skin(),
  Mesh3D({ mesh: world.requireResource(Assets(Mesh)).add({ ...cube, joints, weights }) }),
  MeshMaterial({ material: world.requireResource(Assets(Material)).add(StandardMaterial()) }),
  Transform.fromXYZ(0, 0, -5)
);

const pose = new Float32Array(32);
pose.set(Mat4.identity().data);
pose.set(Mat4.identity().data, 16);
let frame = 0;
game.addSystem(Update, system({}, () => {
  // Even frames share a final pose and jitter phase. The preceding frame
  // determines whether the camera, root, or individual joints moved.
  frame++;
  world.get(actor, Transform)!.position.x = frame === 3 ? -0.25 : frame === 7 ? 0.25 : 0;
  world.get(camera, Transform)!.position.x = frame === 5 ? 0.25 : 0;
  if(frame === 9) world.get(camera, TemporalSampling)!.reset++;
  if(frame === 11) world.get(actor, Skin)!.matrices = pose;
  pose[12] = frame === 11 ? -0.25 : 0;
  pose[28] = frame === 11 || frame === 13 ? -0.25 : 0;
}));

export default game;
