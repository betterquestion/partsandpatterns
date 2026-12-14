import { createGame, system, Update } from "../../../../src/app/index.ts";
import { AssetFeature, Assets } from "../../../../src/assets/index.ts";
import { InputFeature, Keyboard, ScanCode } from "../../../../src/input/index.ts";
import { Color } from "../../../../src/math/index.ts";
import { PlatformResource } from "../../../../src/platform/index.ts";
import {
  Camera2D,
  Camera3D,
  createCubeMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  RenderFeature,
  RenderGraphResource,
  RenderLayers,
  RenderTexture,
  Sprite,
  StandardMaterial,
  Texture
} from "../../../../src/render/index.ts";
import { Transform, TransformFeature } from "../../../../src/transform/index.ts";

const game = createGame().use(AssetFeature).use(TransformFeature).use(InputFeature).use(RenderFeature);
const world = game.world;
const textures = world.requireResource(Assets(Texture));
const meshes = world.requireResource(Assets(Mesh));
const materials = world.requireResource(Assets(Material));
const pattern = textures.add(RenderTexture(256, 256));
const scene = textures.add(RenderTexture(560, 400));
const white = textures.add({ width: 1, height: 1, pixels: new Uint8Array([255, 255, 255, 255]) });
const screen = world.spawn(Camera2D({ clearColor: Color.linear(0.06, 0.08, 0.15) }), RenderLayers({ mask: 1 }));
const preview = world.spawn(
  Camera3D({ target: scene, order: 1, clearColor: Color.linear(0.055, 0.09, 0.18) }),
  Transform.fromXYZ(3.4, 2.7, 5.4).lookingAt(0, 0, 0),
  RenderLayers({ mask: 2 })
);
const paint = world.spawn(
  Camera2D({ target: pattern, order: 2, clearColor: Color.linear(0.025, 0.31, 0.44) }),
  RenderLayers({ mask: 4 })
);
world.requireResource(RenderGraphResource).setCameraDependencies([[paint, preview], [preview, screen]]);

const cube = meshes.add(createCubeMesh(2.65));
const globe = meshes.add(createSphereMesh(1.75, 64, 48));
const model = world.spawn(
  Mesh3D({ mesh: cube }),
  MeshMaterial({ material: materials.add(StandardMaterial({ baseColorTexture: pattern, roughness: 0.48 })) }),
  RenderLayers({ mask: 2 })
);
world.spawn(DirectionalLight({ illuminance: 24000 }), Transform.fromXYZ(4, 6, 2).lookingAt(0, 0, 0));
for(let i = -2; i <= 2; i++) {
  world.spawn(
    Sprite({ texture: white, width: 32, height: 110 + 44 * (2 - Math.abs(i)), color: Color.linear(1, 0.48, 0.06) }),
    Transform.fromXYZ(46 * i, 0, 0),
    RenderLayers({ mask: 4 })
  );
}
world.spawn(Sprite({ texture: scene, width: 560, height: 400 }));
world.spawn(Sprite({ texture: pattern, width: 104, height: 104 }), Transform.fromXYZ(254, -172, 1));

game.addSystem(Update, system({ keys: Keyboard, platform: PlatformResource }, ({ keys, platform }) => {
  if(keys.justPressed(ScanCode.Space)) {
    const shape = world.get(model, Mesh3D)!;
    shape.mesh = shape.mesh === cube ? globe : cube;
  }
  if(keys.justPressed(ScanCode.Escape)) platform.application.requestQuit();
}));
export default game;
