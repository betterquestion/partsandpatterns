import { createGame, system, Update } from "partsandpatterns/app";
import { AssetFeature, Assets } from "partsandpatterns/assets";
import { camera3D, createSphereMesh, Material, Mesh, Mesh3D, MeshMaterial, RenderFeature, StandardMaterial, TAA } from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";

const game = createGame().use(AssetFeature).use(TransformFeature).use(RenderFeature);
const world = game.world;
const camera = world.spawn(...camera3D(), TAA({ sequenceLength: 2 }));
world.spawn(
  Mesh3D({ mesh: world.requireResource(Assets(Mesh)).add(createSphereMesh(1, 24, 16)) }),
  MeshMaterial({ material: world.requireResource(Assets(Material)).add(StandardMaterial({ unlit: true })) }),
  Transform.fromXYZ(0, 0, -3)
);
let frame = 0;
game.addSystem(Update, system({}, () => {
  frame++;
  if(frame === 7) world.get(camera, TAA)!.reset++;
  if(frame === 9) world.remove(camera, TAA);
  if(frame === 10) world.add(camera, TAA({ sequenceLength: 2 }));
}));
export default game;
