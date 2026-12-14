import { createGame, system, Update } from "partsandpatterns/app";
import { Assets, AssetFeature } from "partsandpatterns/assets";
import { InputFeature, Keyboard, ScanCode } from "partsandpatterns/input";
import { Color } from "partsandpatterns/math";
import { PlatformResource } from "partsandpatterns/platform";
import {
  AmbientLight,
  bakeEnvironment,
  Camera3D,
  CastShadows,
  createCubeMesh,
  createPlaneMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  PointLight,
  ReceiveShadows,
  RenderFeature,
  SpotLight,
  StandardMaterial,
  Texture
} from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";

const game = createGame().use(AssetFeature).use(TransformFeature).use(InputFeature).use(RenderFeature);
const world = game.world;
const meshes = world.requireResource(Assets(Mesh));
const materials = world.requireResource(Assets(Material));
const environment = world.requireResource(Assets(Texture)).add(bakeEnvironment((x, y, z) => {
  const sun = Math.exp(-180 * ((x + 0.39) ** 2 + (y - 0.11) ** 2 + (z + 0.916) ** 2));
  const horizon = Math.exp(-Math.abs(y) * 5);
  if(y < -0.05) return [0.13, 0.12, 0.16];
  return [0.018 + horizon * 0.9 + 5 * sun, 0.038 + horizon * 0.27 + 3 * sun, 0.25 + 0.12 * y + sun];
}, 48));

world.requireResource(AmbientLight).brightness = 0.24;
const camera = world.spawn(Camera3D({ shadowDistance: 42, fovY: 0.84 }), Transform.fromXYZ(0, 3.4, 10).lookingAt(0, 1.6, 0));
const sun = world.spawn(DirectionalLight({ illuminance: 0 }), Transform.fromXYZ(-6, 9, -5).lookingAt(0, 0, 0));
const point = world.spawn(PointLight({ intensity: 0, range: 16 }), Transform.fromXYZ(-3, 4, -2));
const spot = world.spawn(SpotLight({ intensity: 0, range: 18, innerAngle: 0.54, outerAngle: 0.82 }),
  Transform.fromXYZ(4, 6, -1).lookingAt(0, 0, 1));
const ground = materials.add(StandardMaterial({ baseColor: Color.linear(0.4, 0.43, 0.52), roughness: 0.8 }));
world.spawn(Mesh3D({ mesh: meshes.add(createPlaneMesh(40, 42)) }), MeshMaterial({ material: ground }),
  Transform.fromXYZ(0, 0, -13), ReceiveShadows());
const ball = meshes.add(createSphereMesh(1.05, 48, 32));
for(let i = 0; i < 5; i++) {
  const material = materials.add(StandardMaterial({
    baseColor: i % 2 ? Color.linear(0.96, 0.54, 0.19) : Color.linear(0.8, 0.9, 1),
    roughness: 0.06 + i * 0.20,
    metallic: i === 4 ? 0 : 1
  }));
  world.spawn(Mesh3D({ mesh: ball }), MeshMaterial({ material }), Transform.fromXYZ((i - 2) * 2.4, 1.05, 0), CastShadows(), ReceiveShadows());
}
const block = meshes.add(createCubeMesh(1.6));
for(let i = 0; i < 8; i++) {
  for(const side of [-1, 1]) {
    world.spawn(Mesh3D({ mesh: block }), MeshMaterial({ material: ground }),
      Transform.fromXYZ(side * 4, 0.8, -4 - 3.5 * i), CastShadows(), ReceiveShadows());
  }
}

let mode = 0;
let shadows = false;
function updateLights() {
  const d = world.get(sun, DirectionalLight)!;
  const p = world.get(point, PointLight)!;
  const s = world.get(spot, SpotLight)!;
  d.illuminance = mode === 1 ? 24000 : mode === 4 ? 9000 : 0;
  p.intensity = mode === 2 ? 20000 : mode === 4 ? 3500 : 0;
  s.intensity = mode === 3 ? 28000 : mode === 4 ? 5000 : 0;
  d.shadows = shadows && d.illuminance > 0;
  p.shadows = shadows && p.intensity > 0;
  s.shadows = shadows && s.intensity > 0;
}

game.addSystem(Update, system({ keys: Keyboard, platform: PlatformResource }, ({ keys, platform }) => {
  const cam = world.get(camera, Camera3D)!;
  if(keys.justPressed(ScanCode.Space)) {
    mode = (mode + 1) % 5;
    cam.environment = mode === 0 || mode === 4 ? environment : 0;
    updateLights();
  }
  if(keys.justPressed(ScanCode.KeyE)) cam.environment = cam.environment ? 0 : environment;
  if(keys.justPressed(ScanCode.KeyB)) cam.skybox = !cam.skybox;
  if(keys.justPressed(ScanCode.KeyM)) cam.msaa = !cam.msaa;
  if(keys.justPressed(ScanCode.KeyS)) {
    shadows = !shadows;
    updateLights();
  }
  if(keys.justPressed(ScanCode.Escape)) platform.application.requestQuit();
}));
export default game;
