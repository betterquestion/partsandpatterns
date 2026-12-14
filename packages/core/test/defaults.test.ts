import { expect, it } from "bun:test";
import { createGame, DefaultFeatures } from "../src/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
import { AudioBackendResource, HeadlessAudioBackend } from "../src/audio/index.ts";
import { Diagnostics } from "../src/diagnostics/index.ts";
import { Keyboard } from "../src/input/index.ts";
import { HeadlessRenderBackend, RenderBackendResource } from "../src/render/index.ts";
import { UiFocusState } from "../src/ui/index.ts";

it("installs the default features once and preserves explicit backends", () => {
  const render = new HeadlessRenderBackend();
  const audio = new HeadlessAudioBackend();
  const game = createGame({ mode: "test" })
    .insertResource(RenderBackendResource, render)
    .insertResource(AudioBackendResource, audio)
    .use(AssetFeature)
    .use(DefaultFeatures)
    .use(DefaultFeatures);
  game.start();
  game.frame(1 / 60);
  expect(game.world.requireResource(RenderBackendResource)).toBe(render);
  expect(game.world.requireResource(AudioBackendResource)).toBe(audio);
  expect(game.world.hasResource(AssetServer)).toBe(true);
  expect(game.world.hasResource(Keyboard)).toBe(true);
  expect(game.world.hasResource(UiFocusState)).toBe(true);
  expect(game.world.requireResource(Diagnostics).fps).toBeCloseTo(60);
  game.destroy();
});
