import { expect, it } from "bun:test";
import game from "../../../examples/island-hopper-3d/src/main.ts";
import { LinearVelocity3D, RigidBody3D, Sensor3D, SpatialQuery3D } from "../../physics-3d/src/index.ts";
import { query, type Entity } from "../src/ecs/index.ts";
import { ScanCode } from "../src/input/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import { Transform } from "../src/transform/index.ts";
import { UiText } from "../src/ui/index.ts";

it("counts player pickups, completes at the flag, and restores the course on replay", () => {
  game.start();
  const world = game.world;
  const { input } = world.requireResource(PlatformResource);
  const physics = world.requireResource(SpatialQuery3D);
  let playerEntity: Entity | undefined;
  for(const { $entity: entity, body } of world.query(query({ body: RigidBody3D }))) {
    if(body.type === "dynamic") playerEntity = entity;
  }
  const player = world.get(playerEntity!, Transform)!;
  const velocity = world.get(playerEntity!, LinearVelocity3D)!;
  const sensors = world.query(query().where(Sensor3D));

  function advanceFrames(count: number) {
    for(let i = 0; i < count; i++) game.frame(1 / 60);
  }

  function hud() {
    return Array.from(world.query(query({ text: UiText })), ({ text }) => text.text)
      .filter(text => /^(COINS|REACH|SUMMIT)/.test(text));
  }

  function pressRespawn() {
    input.push({ kind: "keyDown", scanCode: ScanCode.KeyR, keyCode: "r" });
    advanceFrames(1);
    input.push({ kind: "keyUp", scanCode: ScanCode.KeyR, keyCode: "r" });
    advanceFrames(1);
  }

  function collectStartingCoin() {
    input.push({ kind: "keyDown", scanCode: ScanCode.KeyW, keyCode: "w" });
    advanceFrames(15);
    input.push({ kind: "keyUp", scanCode: ScanCode.KeyW, keyCode: "w" });
    advanceFrames(35);
  }

  advanceFrames(60);
  expect(hud()).toContain("REACH THE SUMMIT FLAG!");
  expect(hud().join(" ")).toMatch(/COINS: 0 \/ 10 +TIME: 1\.0s/);
  expect(sensors.count()).toBe(11);

  collectStartingCoin();
  expect(hud().join(" ")).toContain("COINS: 1 / 10");
  expect(sensors.count()).toBe(10);
  pressRespawn();
  expect(hud().join(" ")).toContain("COINS: 1 / 10");

  // Place the player at the summit to exercise the real physics sensor.
  physics.teleport(playerEntity!, 0, 7.1, -24.8);
  velocity.value.set(0, 0, 0);
  advanceFrames(4);
  const victory = hud();
  expect(victory).toContain("SUMMIT REACHED! R TO REPLAY");
  advanceFrames(30);
  expect(hud()).toEqual(victory);

  pressRespawn();
  expect(hud()).toContain("REACH THE SUMMIT FLAG!");
  expect(hud().join(" ")).toContain("COINS: 0 / 10   TIME: 0.0s");
  expect(player.position.z).toBeCloseTo(0.5);
  expect(sensors.count()).toBe(11);

  advanceFrames(35);
  collectStartingCoin();
  expect(hud().join(" ")).toContain("COINS: 1 / 10");

  physics.teleport(playerEntity!, 3, -9, 0);
  advanceFrames(35);
  expect(player.position.x).toBeCloseTo(0);
  expect(player.position.z).toBeCloseTo(0.5);
  expect(player.position.y).toBeCloseTo(0.7, 1);
  expect(hud().join(" ")).toContain("COINS: 1 / 10");
});
