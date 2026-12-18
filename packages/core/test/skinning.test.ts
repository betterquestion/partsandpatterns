import { expect, it } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
import { Mat4 } from "../src/math/index.ts";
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
  Skin,
  StandardMaterial,
  TemporalSampling
} from "../src/render/index.ts";
import { packInfluences, skinRadius } from "../src/render/skinning.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";

function bindCube() {
  const mesh = createCubeMesh(1);
  const joints = new Uint16Array(mesh.vertexCount * 4);
  const weights = new Float32Array(mesh.vertexCount * 4);
  for(let i = 0; i < mesh.vertexCount; i++) weights[i * 4] = 1;
  return { ...mesh, joints, weights };
}

it("packs joint indices and normalized weights in vertex order", () => {
  const mesh = bindCube();
  mesh.joints.set([0, 1, 2, 3]);
  mesh.weights.set([0.25, 0.25, 0.25, 0.25]);
  expect(Array.from(packInfluences(mesh)!.subarray(0, 8))).toEqual([0, 1, 2, 3, 0.25, 0.25, 0.25, 0.25]);
  expect(packInfluences(createCubeMesh(1))).toBeUndefined();
  expect(() => packInfluences({ ...mesh, joints: new Uint16Array(1) })).toThrow(RangeError);
  for(const invalid of [NaN, -1, 0.8]) {
    mesh.weights[1] = invalid;
    expect(() => packInfluences(mesh)).toThrow(RangeError);
  }
  expect(() => skinRadius(new Float32Array(17), 0, 0, 0, 1)).toThrow(RangeError);
});

it("keeps a mesh animated into view and clears the pooled palette on removal", () => {
  const backend = new HeadlessRenderBackend();
  const game = createGame({ mode: "test" }).insertResource(RenderBackendResource, backend)
    .use(AssetFeature).use(TransformFeature).use(RenderFeature).start();
  const world = game.world;
  const assets = world.requireResource(AssetServer);
  const mesh = assets.add(Mesh, bindCube());
  const material = assets.add(Material, StandardMaterial());
  const matrices = Mat4.identity().data;
  matrices[12] = -30;
  world.spawn(Camera3D(), Transform.fromXYZ(0, 0, 5));
  const entity = world.spawn(Mesh3D({ mesh }), MeshMaterial({ material }), Transform.fromXYZ(30, 0, 0), Skin({ matrices }), CastShadows);
  game.frame(1 / 60);
  expect(backend.lastPacket!.opaqueMeshes[0]?.skinMatrices).toBe(matrices);
  expect(backend.lastPacket!.cameraPasses![0]!.shadowCasters![0]?.skinMatrices).toBe(matrices);
  world.remove(entity, Skin);
  game.frame(1 / 60);
  expect(backend.lastPacket!.opaqueMeshes.length).toBe(0);
  expect(backend.lastPacket!.cameraPasses![0]!.shadowCasters![0]?.skinMatrices).toBeUndefined();
  game.destroy();
});

it("snapshots in-place animation and invalidates changed joint layouts", () => {
  const backend = new HeadlessRenderBackend();
  const game = createGame({ mode: "test" }).insertResource(RenderBackendResource, backend)
    .use(AssetFeature).use(TransformFeature).use(RenderFeature).start();
  const world = game.world;
  const assets = world.requireResource(AssetServer);
  const matrices = Mat4.identity().data;
  world.spawn(Camera3D(), Transform.fromXYZ(0, 0, 5), TemporalSampling());
  const actor = world.spawn(
    Mesh3D({ mesh: assets.add(Mesh, bindCube()) }),
    MeshMaterial({ material: assets.add(Material, StandardMaterial()) }),
    Skin({ matrices })
  );
  function sample() {
    game.frame(1 / 60);
    const pass = backend.lastPacket!.cameraPasses![0]!;
    const draw = pass.opaqueMeshes[0]!;
    return [pass.temporal!.previousModel(draw), pass.temporal!.previousSkin(draw)] as const;
  }
  expect(sample()).toEqual([undefined, undefined]);
  matrices[12] = 0.25;
  expect(sample()[1]?.[12]).toBe(0);
  matrices[12] = 0.5;
  expect(sample()[1]?.[12]).toBe(0.25);
  world.get(actor, Skin)!.matrices = new Float32Array([...matrices, ...matrices]);
  expect(sample()).toEqual([undefined, undefined]);
  expect(sample()[1]?.length).toBe(32);
  world.remove(actor, Skin);
  expect(sample()).toEqual([undefined, undefined]);
  expect(sample()[0]).toBeDefined();
  game.destroy();
});
