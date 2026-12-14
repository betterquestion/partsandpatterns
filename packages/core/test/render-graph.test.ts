import { expect, test } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, Assets } from "../src/assets/index.ts";
import {
  Camera2D,
  Camera3D,
  HeadlessRenderBackend,
  RenderBackendResource,
  RenderFeature,
  RenderGraph,
  RenderGraphResource,
  RenderLayers,
  RenderTexture,
  Texture
} from "../src/render/index.ts";
import { TransformFeature } from "../src/transform/index.ts";

function scene() {
  const backend = new HeadlessRenderBackend();
  const game = createGame({ mode: "test" })
    .insertResource(RenderBackendResource, backend)
    .use(AssetFeature)
    .use(TransformFeature)
    .use(RenderFeature)
    .start();
  const graph = game.world.requireResource(RenderGraphResource);
  return { game, graph, backend };
}

test("camera dependencies drive real submission order with inactive and recycled entities", () => {
  const { game, graph, backend } = scene();
  const world = game.world;
  const overlay = world.spawn(Camera2D({ order: 1 }), RenderLayers({ mask: 1 }));
  const main = world.spawn(Camera3D({ order: 2 }), RenderLayers({ mask: 2 }));
  const other = world.spawn(Camera2D({ order: 0 }), RenderLayers({ mask: 4 }));
  graph.setCameraDependencies([[main, overlay]]);
  expect(() => graph.setCameraDependencies([[main, overlay], [overlay, other], [other, main]])).toThrow(/cycle/);
  game.frame(1 / 60);
  expect(backend.lastPacket!.cameras.map(c => c.entity)).toEqual([other, main, overlay]);
  expect(backend.lastPacket!.cameraPasses!.map(p => p.camera.layers)).toEqual([4, 2, 1]);
  world.get(main, Camera3D)!.active = false;
  game.frame(1 / 60);
  expect(backend.lastPacket!.cameras.map(c => c.entity)).toEqual([other, overlay]);
  world.despawn(main);
  const replacement = world.spawn(Camera3D({ order: 2 }));
  game.frame(1 / 60);
  expect(backend.lastPacket!.cameras.map(c => c.entity)).toEqual([other, overlay, replacement]);
  game.destroy();
});

test("render nodes resolve forward references and freeze the plan for one frame", () => {
  const { game, graph, backend } = scene();
  const log: string[] = [];
  graph.addNode({
    name: "prepare",
    after: ["setup"],
    before: ["SubmitFrame"],
    run() {
      log.push("prepare");
      expect(backend.lastPacket).toBeNull();
      graph.addNode({ name: "late", run() { log.push("late"); } });
    }
  });
  graph.addNode({ name: "setup", run() { log.push("setup"); } });
  expect(graph.nodeNames()).toEqual(["setup", "prepare", "SubmitFrame"]);
  game.frame(1 / 60);
  expect(log).toEqual(["setup", "prepare"]);
  expect(backend.lastPacket).not.toBeNull();
  expect(graph.nodeNames()).toEqual(["setup", "prepare", "SubmitFrame", "late"]);
  game.destroy();
});

test("reject malformed graph constraints before any side effects", () => {
  const graph = new RenderGraph();
  graph.addNode({ name: "A", after: ["B"], run() {} });
  expect(() => graph.nodeNames()).toThrow(/Unknown/);
  graph.addNode({ name: "B", after: ["A"], run() {} });
  expect(() => graph.nodeNames()).toThrow(/cycle/);
  graph.addNode({ name: "B", run() {} });
  expect(() => graph.nodeNames()).toThrow(/duplicate/);
});

test("camera projections follow the texture size and stale targets never redirect to the window", () => {
  const { game, backend } = scene();
  const world = game.world;
  const textures = world.requireResource(Assets(Texture));
  for(const bad of [0, -1, NaN, 1.5, 8193]) expect(() => RenderTexture(32, bad)).toThrow(RangeError);
  const target = textures.add(RenderTexture(384, 192));
  const pixels = textures.add({ width: 1, height: 1, pixels: new Uint8Array(4) });
  world.spawn(Camera2D({ target, order: 0 }));
  world.spawn(Camera3D({ target, order: 1 }));
  world.spawn(Camera2D({ target: pixels }));
  const screen = world.spawn(Camera2D({ order: 2 }));
  game.frame(1 / 60);
  const cameras = backend.lastPacket!.cameras;
  expect(cameras).toHaveLength(3);
  expect(cameras[0]!.target).toBe(target);
  expect(cameras[0]!.projectionMatrix.data[0]).toBeCloseTo(2 / 384, 6);
  expect(cameras[1]!.aspect).toBe(2);
  expect(backend.uploadedTextures.get(target)?.renderTarget).toBe(true);
  textures.remove(target);
  textures.add(RenderTexture(1, 1));
  game.frame(1 / 60);
  expect(backend.lastPacket!.cameras.map(c => c.entity)).toEqual([screen]);
  expect(backend.deletedTextures).toContain(target);
  game.destroy();
});
