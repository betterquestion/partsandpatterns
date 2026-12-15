import { createGame } from "../../src/app/index.ts";
import { AssetFeature, AssetServer } from "../../src/assets/index.ts";
import { Profiler } from "../../src/diagnostics/index.ts";
import { getNativeHostGlobal } from "../../src/platform/index.ts";
import {
  Camera3D,
  CastShadows,
  createCubeMesh,
  HeadlessRenderBackend,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  RenderBackendResource,
  RenderFeature,
  RenderLayers,
  StandardMaterial,
  Visibility
} from "../../src/render/index.ts";
import { Transform, TransformFeature } from "../../src/transform/index.ts";

const host = getNativeHostGlobal()!;
const extract = host.extractMeshes!;
if(!extract) throw new Error("Missing mesh extraction");
const benchmark = (globalThis as { bench?: boolean }).bench;
const backend = new HeadlessRenderBackend();
const profiler = new Profiler({ now: host.nowMs });
const game = createGame({ mode: "release" }).insertResource(RenderBackendResource, backend)
  .use(AssetFeature).use(TransformFeature).use(RenderFeature).use(profiler).start();
const world = game.world;
const assets = world.requireResource(AssetServer);
const mesh = Mesh3D({ mesh: assets.add(Mesh, createCubeMesh(1)) });
const material = MeshMaterial({ material: assets.add(Material, StandardMaterial()) });
world.spawn(Camera3D(), Transform.fromXYZ(0, 0, 5));
world.spawn(Camera3D({ order: 1 }), Transform.fromXYZ(0, 0, 5), RenderLayers({ mask: 2 }));
world.spawn(mesh, material, Transform.fromXYZ(0, 0, 0), CastShadows);
world.spawn(mesh, material, Transform.fromXYZ(0, 0, 20), CastShadows);
world.spawn(mesh, material, Transform({ scale: [-2, 1, 1] }), RenderLayers({ mask: 2 }));
world.spawn(mesh, material, Transform(), Visibility({ mode: "hidden" }));
if(benchmark) {
  for(let i = 0; i < 9996; i++) world.spawn(mesh, material, Transform.fromXYZ(i % 10 ? 50 : 0, 0, 0));
}
let calls = 0;
function wrapped(...args: Parameters<typeof extract>) {
  calls++;
  return extract(...args);
}
function measure(native: boolean) {
  Object.assign(host, { extractMeshes: native ? wrapped : undefined });
  for(let i = 0; i < (benchmark ? 13 : 1); i++) game.frame(1 / 60);
  if(benchmark) {
    const times = profiler.recentFrames(10).map(f => f.spans.find(s => s.name === "RenderFeature::render")!.durationMs);
    console.log(JSON.stringify({ native, times, mean: times.reduce((a, b) => a + b) / times.length }));
  }
  return backend.lastPacket!.cameraPasses!.map(pass => ({
    visible: pass.opaqueMeshes.map(d => [d.worldPosition.z, d.worldBoundsRadius!.toFixed(4)]),
    casters: pass.shadowCasters!.map(d => d.worldPosition.z)
  }));
}
const reference = measure(false);
const native = measure(true);
if(!calls || JSON.stringify(native) !== JSON.stringify(reference)) throw new Error("Packet mismatch");
console.log(JSON.stringify(native.map(p => [p.visible.length, p.casters.length])));
game.destroy();
