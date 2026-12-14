import { expect, test } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature } from "../src/assets/index.ts";
import {
  Camera2D,
  Camera3D,
  HeadlessRenderBackend,
  RenderBackendResource,
  RenderFeature,
  RenderGraph,
  RenderGraphResource,
  RenderLayers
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
