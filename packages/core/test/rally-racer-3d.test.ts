import { expect, it } from "bun:test";
import game from "../../../examples/rally-racer-3d/src/main.ts";
import { AudioPlayer, SpatialAudio } from "../src/audio/index.ts";
import { not, query } from "../src/ecs/index.ts";
import { ScanCode } from "../src/input/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import { Camera3D } from "../src/render/index.ts";
import { ChildOf, Transform } from "../src/transform/index.ts";
import { UiText } from "../src/ui/index.ts";

it("updates player telemetry, engine pitch, and both camera views from race input", () => {
  game.start();
  const world = game.world;
  const { input } = world.requireResource(PlatformResource);
  const cameraEntity = world.query(query().where(Camera3D)).single().$entity;
  const camera = world.get(cameraEntity, Transform)!;
  const engineEntity = world.query(query({ audio: AudioPlayer }).where(not(SpatialAudio))).single().$entity;
  const engine = world.get(engineEntity, AudioPlayer)!;
  const playerEntity = world.targets(engineEntity, ChildOf)[0]!;
  const player = world.get(playerEntity, Transform)!;
  const rearWheelEntity = world.sources(playerEntity, ChildOf)
    .find(entity => (world.get(entity, Transform)?.position.z ?? 0) < -0.5)!;
  const rearWheel = world.get(rearWheelEntity, Transform)!;

  function advanceFrames(count: number) {
    for(let i = 0; i < count; i++) game.frame(1 / 60);
  }

  function telemetry() {
    for(const { text } of world.query(query({ text: UiText }))) {
      const match = /^SPEED: (\d+) KM\/H +NITRO: (\d+)%$/.exec(text.text);
      if(match) return { speed: Number(match[1]), nitro: Number(match[2]) };
    }
    throw new Error("Race telemetry is missing");
  }

  advanceFrames(60);
  expect(telemetry()).toEqual({ speed: 0, nitro: 100 });
  expect(camera.position.y).toBeCloseTo(4.6, 1);
  expect(rearWheel.rotation.x).toBeCloseTo(0);
  const startingX = camera.position.x;
  const idlePitch = engine.pitch;

  input.push({ kind: "keyDown", scanCode: ScanCode.KeyW, keyCode: "w" });
  input.push({ kind: "keyDown", scanCode: ScanCode.Space, keyCode: "Space" });
  advanceFrames(30);
  const boosted = telemetry();
  expect(boosted.speed).toBeGreaterThan(0);
  expect(boosted.nitro).toBeLessThan(100);
  expect(engine.pitch).toBeGreaterThan(idlePitch);
  expect(Math.abs(rearWheel.rotation.x)).toBeGreaterThan(0.1);
  expect(camera.position.x).toBeGreaterThan(startingX);
  input.push({ kind: "keyUp", scanCode: ScanCode.KeyW, keyCode: "w" });
  input.push({ kind: "keyUp", scanCode: ScanCode.Space, keyCode: "Space" });

  input.push({ kind: "keyDown", scanCode: ScanCode.KeyC, keyCode: "c" });
  advanceFrames(60);
  expect(telemetry().nitro).toBeGreaterThan(boosted.nitro);
  expect(camera.position.y).toBeCloseTo(30, 1);

  input.push({ kind: "keyUp", scanCode: ScanCode.KeyC, keyCode: "c" });
  advanceFrames(1);
  input.push({ kind: "keyDown", scanCode: ScanCode.KeyC, keyCode: "c" });
  input.push({ kind: "keyDown", scanCode: ScanCode.KeyR, keyCode: "r" });
  advanceFrames(60);
  expect(telemetry()).toEqual({ speed: 0, nitro: 100 });
  expect(camera.position.y).toBeCloseTo(4.6, 1);
  expect(player.position.x).toBeCloseTo(0.5);

  const rivalEngineEntity = world.query(query({ audio: AudioPlayer }).where(SpatialAudio)).first()!.$entity;
  const rivalEntity = world.targets(rivalEngineEntity, ChildOf)[0]!;
  const rival = world.get(rivalEntity, Transform)!;
  rival.position.set(player.position.x + 1, player.position.y, player.position.z);
  advanceFrames(1);
  expect(Math.hypot(player.position.x - rival.position.x, player.position.z - rival.position.z)).toBeCloseTo(2.05);
});
