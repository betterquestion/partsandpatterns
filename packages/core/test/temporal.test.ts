import { expect, test } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import {
  Camera3D,
  camera3D,
  ColorGrading,
  createCubeMesh,
  HeadlessRenderBackend,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  RenderBackendResource,
  RenderFeature,
  RenderTexture,
  StandardMaterial,
  TAA,
  TemporalSampling,
  Texture
} from "../src/render/index.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";

function setup() {
  const backend = new HeadlessRenderBackend();
  const game = createGame({ mode: "test" })
    .insertResource(RenderBackendResource, backend)
    .use(AssetFeature)
    .use(TransformFeature)
    .use(RenderFeature)
    .start();
  function frame() {
    game.frame(1 / 60);
    return backend.lastPacket!.cameraPasses!;
  }
  const world = game.world;
  return { world, frame, assets: world.requireResource(AssetServer) };
}

test("jitter is in internal pixels and leaves camera projection and other passes stable", () => {
  const { world, frame } = setup();
  const display = world.requireResource(PlatformResource).presentation;
  display.pixelWidth = 801;
  display.pixelHeight = 451;
  world.spawn(...camera3D({ renderScale: 0.75 }), TemporalSampling({ jitterScale: 1, sequenceLength: 2 }));
  world.spawn(...camera3D({ order: 1 }));
  const passes = frame();
  expect(passes[1]!.temporal).toBeUndefined();
  const first = passes[0]!.temporal!;
  expect([first.width, first.height]).toEqual([601, 338]);
  expect(first.previous).toBeUndefined();
  expect(first.current.viewProjection).toBe(passes[0]!.camera.viewProjectionMatrix);
  expect(first.current.jitterY).toBeCloseTo(-1 / 6);
  const next = frame()[0]!.temporal!;
  expect(next.previous).toBe(first.current);
  expect(next.current.jitterX).toBe(-0.25);
  expect(next.current.viewProjection.data).toEqual(first.current.viewProjection.data);
  for(const z of [-1, -10]) {
    const point = next.current.rasterViewProjection.transformPoint([0, 0, z]);
    expect(point.x * next.width / 2).toBeCloseTo(-0.25);
    expect(-point.y * next.height / 2).toBeCloseTo(1 / 6);
  }
  expect(frame()[0]!.temporal!.current.index).toBe(0);
  display.pixelWidth++;
  expect(frame()[0]!.temporal!.previous).toBeUndefined();
});

test("history tracks visible mesh entities across pooled draws, camera movement and cuts", () => {
  const { world, frame, assets } = setup();
  const camera = world.spawn(...camera3D(), TemporalSampling(), ColorGrading({ exposure: 2 }));
  const mesh = assets.add(Mesh, createCubeMesh());
  const material = assets.add(Material, StandardMaterial());
  const actor = world.spawn(Mesh3D({ mesh }), MeshMaterial({ material }), Transform.fromXYZ(0, 0, -5));
  frame();
  Transform.translate(world.get(actor, Transform)!, 1, 0, 0);
  Transform.translate(world.get(camera, Transform)!, 0.5, 0, 0);
  world.get(camera, ColorGrading)!.exposure = 1;
  const pass = frame()[0]!;
  const draw = pass.opaqueMeshes[0]!;
  expect(draw.modelMatrix.data[12]).toBe(1);
  const history = pass.temporal!;
  expect(history.previousModel(draw)!.data[12]).toBe(0);
  expect(history.previous!.viewProjection.data[12]).toBe(0);
  expect(history.current.viewProjection.data[12]).toBeLessThan(0);
  expect(history.previous!.exposure).toBe(2);
  expect(history.current.exposure).toBe(1);
  expect(history.current.rasterViewProjection).toBe(history.current.viewProjection);
  world.get(camera, TemporalSampling)!.reset++;
  const cut = frame()[0]!;
  expect(cut.temporal!.previous).toBeUndefined();
  expect(cut.temporal!.previousModel(cut.opaqueMeshes[0]!)).toBeUndefined();
  world.get(camera, Camera3D)!.active = false;
  frame();
  world.get(camera, Camera3D)!.active = true;
  expect(frame()[0]!.temporal!.previous).toBeUndefined();
});

test("ortho target history resets independently on target and scale changes", () => {
  const { world, frame, assets } = setup();
  const target = assets.add(Texture, RenderTexture(101, 57));
  const camera = world.spawn(...camera3D({ projection: { type: "orthographic" }, target, renderScale: 0.5 }),
    TemporalSampling({ jitterScale: 1 }));
  const other = world.spawn(...camera3D({ order: 1 }), TemporalSampling());
  const sample = frame()[0]!.temporal!;
  expect([sample.width, sample.height]).toEqual([101, 57]);
  expect(sample.current.rasterViewProjection.data[13]! * 57 / 2).toBeCloseTo(1 / 6);
  world.get(camera, Camera3D)!.target = assets.add(Texture, RenderTexture(101, 57));
  const replaced = frame();
  expect(replaced[0]!.temporal!.previous).toBeUndefined();
  expect(replaced[1]!.temporal!.previous).toBeDefined();
  world.get(other, Camera3D)!.renderScale = 0.5;
  const scaled = frame();
  expect(scaled[0]!.temporal!.previous).toBeDefined();
  expect(scaled[1]!.temporal!.previous).toBeUndefined();
});

test("a failed submission discards history and restarts the sequence", () => {
  const { world, frame } = setup();
  world.spawn(...camera3D(), TemporalSampling({ jitterScale: 1 }));
  frame();
  const backend = world.requireResource(RenderBackendResource);
  const submit = backend.renderFrame.bind(backend);
  backend.renderFrame = () => false;
  frame();
  backend.renderFrame = submit;
  const sample = frame()[0]!.temporal!;
  expect(sample.previous).toBeUndefined();
  expect(sample.current.index).toBe(0);
  expect(frame()[0]!.temporal!.current.index).toBe(1);
});

test("TAA tracks independent history on render-target and secondary cameras", () => {
  const { world, frame, assets } = setup();
  const target = assets.add(Texture, RenderTexture(128, 64));
  const rtCam = world.spawn(...camera3D({ order: 0, target }), TAA({ sharpness: 0.3 }));
  const primary = world.spawn(...camera3D({ order: 1 }), TAA({ historyWeight: 0.9 }));
  const overlay = world.spawn(...camera3D({ order: 2 }), TAA({ historyWeight: 0.8 }));
  const first = frame();
  expect(first.map(p => p.taa !== undefined)).toEqual([true, true, true]);
  expect(first.map(p => p.temporal?.previous)).toEqual([undefined, undefined, undefined]);
  const second = frame();
  expect(second.map(p => p.temporal?.previous !== undefined)).toEqual([true, true, true]);
  world.get(rtCam, TAA)!.reset += 1;
  const afterReset = frame();
  expect(afterReset[0]!.temporal!.previous).toBeUndefined();
  expect(afterReset[1]!.temporal!.previous).toBeDefined();
  expect(afterReset[2]!.temporal!.previous).toBeDefined();
  world.remove(overlay, TAA);
  const afterRemove = frame();
  expect(afterRemove[2]!.taa).toBeUndefined();
  expect(afterRemove[2]!.temporal).toBeUndefined();
  expect(afterRemove[0]!.temporal!.previous).toBeDefined();
  expect(afterRemove[1]!.temporal!.previous).toBeDefined();
  expect(primary).toBeDefined();
});
