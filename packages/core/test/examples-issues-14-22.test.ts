import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createGame } from "../src/app/index.ts";
import * as Schedule from "../src/app/schedule.ts";
import { AssetFeature, Assets } from "../src/assets/index.ts";
import { Commands, query, World, type Entity } from "../src/ecs/index.ts";
import { ScanCode } from "../src/input/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import { Camera2D, Camera3D, Material, RenderFeature } from "../src/render/index.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";
import { measureUiText, UiNode, UiText } from "../src/ui/index.ts";
import { RigidBody2D, Sensor2D, SensorEntered2D } from "../../physics-2d/src/index.ts";
import { LinearVelocity3D, RigidBody3D } from "../../physics-3d/src/index.ts";
import { animatePulseSphere, setupPulseSphere } from "../../../examples/materials-gallery/src/pulse-sphere.ts";
import { beginSwap, cellIndex } from "../../../examples/match-3/src/board.ts";
import { BoardRes, GRID_COLS, GRID_ROWS } from "../../../examples/match-3/src/state.ts";

async function loadFreshExample(relPath: string) {
  const abs = resolve(import.meta.dir, "..", "..", "..", relPath);
  const mod = await import(`${abs}?t=${Date.now()}-${Math.random()}`);
  return mod.default as ReturnType<typeof createGame>;
}

describe("Issues #14 & #22 regressions", () => {
  it("standardizes start, build, and clean scripts across all 10 examples", () => {
    const examplesDir = resolve(import.meta.dir, "..", "..", "..", "examples");
    const dirs = readdirSync(examplesDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .sort();
    expect(dirs.length).toBe(10);

    for(const dir of dirs) {
      const pkg = JSON.parse(readFileSync(resolve(examplesDir, dir, "package.json"), "utf8")) as {
        scripts?: Record<string, string>
      };
      expect(pkg.scripts?.start).toBe("bun partsandpatterns");
      expect(pkg.scripts?.build).toBe("bun partsandpatterns build");
      expect(pkg.scripts?.clean).toContain("rmSync('dist'");
    }
  });

  it("platformer-2d: prevents double coin collection, transitions to victory, updates HUD, scales camera by dt, and quits on Escape", async () => {
    const game60 = await loadFreshExample("examples/platformer-2d/src/main.ts");
    game60.start();
    const world = game60.world;
    const { input, application } = world.requireResource(PlatformResource);
    const sensorEvents = world.requireResource(SensorEntered2D.resourceToken);

    let playerEntity: Entity | undefined;
    for(const [entity, { body }] of world.query(query({ body: RigidBody2D }))) {
      if(body.type === "dynamic") playerEntity = entity;
    }
    expect(playerEntity).toBeDefined();

    const coinEntities: Entity[] = [];
    for(const [entity] of world.query(query().where(Sensor2D))) {
      coinEntities.push(entity);
    }
    expect(coinEntities.length).toBe(4);

    // Emit duplicate SensorEntered2D events for coin 0 across multiple frames during the 0.2s pop fiber
    sensorEvents.send({ sensor: coinEntities[0]!, visitor: playerEntity! });
    sensorEvents.send({ sensor: coinEntities[0]!, visitor: playerEntity! });
    game60.frame(1 / 60);
    sensorEvents.send({ sensor: coinEntities[0]!, visitor: playerEntity! });
    for(let i = 0; i < 4; i++) game60.frame(1 / 60);

    const hudAfterOne = Array.from(world.query(query({ text: UiText })), ([, { text }]) => text.text);
    expect(hudAfterOne).toContain("COINS: 1 / 4");

    // Collect remaining 3 coins -> transitions to victory
    for(let c = 1; c < coinEntities.length; c++) {
      sensorEvents.send({ sensor: coinEntities[c]!, visitor: playerEntity! });
    }
    for(let i = 0; i < 4; i++) game60.frame(1 / 60);

    const hudVictory = Array.from(world.query(query({ text: UiText })), ([, { text }]) => text.text);
    expect(hudVictory).toContain("COINS: 4 / 4");
    expect(hudVictory.some(t => t.includes("VICTORY"))).toBe(true);

    // Escape triggers quit
    expect(application.quitRequested).toBe(false);
    input.push({ kind: "keyDown", scanCode: ScanCode.Escape, keyCode: "Escape" });
    game60.frame(1 / 60);
    expect(application.quitRequested).toBe(true);

    // Camera follow is frame-rate independent (60Hz vs 120Hz over 0.5s)
    const camA = await loadFreshExample("examples/platformer-2d/src/main.ts");
    const camB = await loadFreshExample("examples/platformer-2d/src/main.ts");
    camA.start();
    camB.start();
    for(let i = 0; i < 30; i++) camA.frame(1 / 60);
    for(let i = 0; i < 60; i++) camB.frame(1 / 120);
    const camPosA = camA.world.query(query({ tf: Transform }).where(Camera2D)).single()[1].tf.position.x;
    const camPosB = camB.world.query(query({ tf: Transform }).where(Camera2D)).single()[1].tf.position.x;
    expect(Math.abs(camPosA - camPosB)).toBeLessThan(0.15);
  });

  it("marble-3d: dt-scales steering and camera, toggles paused state with P, shows ArenaStats in HUD, and quits on Escape", async () => {
    // Compare steering at 60Hz vs 120Hz for 0.5s
    const g60 = await loadFreshExample("examples/marble-3d/src/main.ts");
    const g120 = await loadFreshExample("examples/marble-3d/src/main.ts");
    g60.start();
    g120.start();
    // Settle onto floor first
    for(let i = 0; i < 40; i++) g60.frame(1 / 60);
    for(let i = 0; i < 80; i++) g120.frame(1 / 120);

    g60.world.requireResource(PlatformResource).input.push({ kind: "keyDown", scanCode: ScanCode.KeyD, keyCode: "d" });
    g120.world.requireResource(PlatformResource).input.push({ kind: "keyDown", scanCode: ScanCode.KeyD, keyCode: "d" });
    for(let i = 0; i < 30; i++) g60.frame(1 / 60);
    for(let i = 0; i < 60; i++) g120.frame(1 / 120);

    let marble60 = 0;
    for(const [, { tf, body }] of g60.world.query(query({ tf: Transform, body: RigidBody3D }))) {
      if(body.type === "dynamic" && tf.position.z > 2) marble60 = tf.position.x;
    }
    let marble120 = 0;
    for(const [, { tf, body }] of g120.world.query(query({ tf: Transform, body: RigidBody3D }))) {
      if(body.type === "dynamic" && tf.position.z > 2) marble120 = tf.position.x;
    }
    expect(marble60).toBeGreaterThan(0.2);
    // Should be close rather than 2x different
    expect(Math.abs(marble60 - marble120) / marble60).toBeLessThan(0.25);

    // Camera follow consistency
    const camX60 = g60.world.query(query({ tf: Transform }).where(Camera3D)).single()[1].tf.position.x;
    const camX120 = g120.world.query(query({ tf: Transform }).where(Camera3D)).single()[1].tf.position.x;
    expect(Math.abs(camX60 - camX120)).toBeLessThan(0.25);

    // Pause toggle + HUD stats + Escape quit
    const { input, application } = g60.world.requireResource(PlatformResource);
    const hudPlaying = Array.from(g60.world.query(query({ text: UiText })), ([, { text }]) => text.text);
    expect(hudPlaying.some(t => /^HITS: \d+ +CHECKPOINTS: \d+$/.test(t))).toBe(true);

    input.push({ kind: "keyDown", scanCode: ScanCode.KeyP, keyCode: "p" });
    g60.frame(1 / 60);
    input.push({ kind: "keyUp", scanCode: ScanCode.KeyP, keyCode: "p" });
    g60.frame(1 / 60);
    const hudPaused = Array.from(g60.world.query(query({ text: UiText })), ([, { text }]) => text.text);
    expect(hudPaused.some(t => t.includes("PAUSED"))).toBe(true);

    input.push({ kind: "keyDown", scanCode: ScanCode.Escape, keyCode: "Escape" });
    g60.frame(1 / 60);
    expect(application.quitRequested).toBe(true);
  });

  it("island-hopper-3d: allows double-jump without granting an unintended triple-jump", async () => {
    const game = await loadFreshExample("examples/island-hopper-3d/src/main.ts");
    game.start();
    const world = game.world;
    const { input } = world.requireResource(PlatformResource);
    let playerEntity: Entity | undefined;
    for(const [entity, { body }] of world.query(query({ body: RigidBody3D }))) {
      if(body.type === "dynamic") playerEntity = entity;
    }
    const vel = world.get(playerEntity!, LinearVelocity3D)!;

    // Settle on start island
    for(let i = 0; i < 45; i++) game.frame(1 / 60);

    function tapSpace() {
      input.push({ kind: "keyDown", scanCode: ScanCode.Space, keyCode: "Space" });
      game.frame(1 / 60);
      input.push({ kind: "keyUp", scanCode: ScanCode.Space, keyCode: "Space" });
      game.frame(1 / 60);
    }

    // First jump
    tapSpace();
    expect(vel.value.y).toBeGreaterThan(7);

    // Second jump immediately on next frame (previously triggered triple-jump bug!)
    tapSpace();
    expect(vel.value.y).toBeGreaterThan(6);

    // Wait until descending so a third jump would clearly increase vy if allowed
    for(let i = 0; i < 12; i++) game.frame(1 / 60);
    const vyBeforeThird = vel.value.y;
    tapSpace();
    // Third jump must NOT boost upward velocity
    expect(vel.value.y).toBeLessThanOrEqual(vyBeforeThird);
  });

  it("match-3: beginSwap accepts Entity 0 without treating it as falsy", () => {
    const board = BoardRes.defaultFactory!();
    const entityZero = 0 as Entity;
    const entityOne = 1 as Entity;
    board.grid[cellIndex(0, 0)] = entityZero;
    board.grid[cellIndex(1, 0)] = entityOne;
    board.kinds[cellIndex(0, 0)] = 1;
    board.kinds[cellIndex(1, 0)] = 2;

    const commands = new Commands(new World());
    beginSwap(
      board,
      {
        background: null,
        cursorOpen: null,
        cursorClosed: null,
        sparkle: null,
        tiles: [],
        sfxSwap: null,
        sfxMatch: null,
        sfxLand: null
      },
      commands,
      0,
      0,
      1,
      0
    );

    expect(board.phase).toBe("swapping");
    expect(board.swap?.entityA).toBe(entityZero);
    expect(board.swap?.entityB).toBe(entityOne);
    expect(GRID_COLS * GRID_ROWS).toBe(64);
  });

  it("materials-gallery: isolates pulse sphere material handles across multiple Game instances", () => {
    function buildWorld() {
      return createGame({ mode: "test" })
        .use(TransformFeature)
        .use(AssetFeature)
        .use(RenderFeature)
        .addSystem(Schedule.Startup, setupPulseSphere)
        .addSystem(Schedule.Update, animatePulseSphere)
        .start();
    }

    const g1 = buildWorld();
    const g2 = buildWorld();

    g1.frame(1 / 60);
    // Advance g1 significantly while g2 stays at frame 1
    for(let i = 0; i < 40; i++) g1.frame(1 / 60);
    g2.frame(1 / 60);

    const mats1 = g1.world.requireResource(Assets(Material));
    const mats2 = g2.world.requireResource(Assets(Material));
    expect(mats1).not.toBe(mats2);
    // Both worlds must have valid live materials without cross-talk or thrown errors
    expect(g1.world.entityCount).toBe(1);
    expect(g2.world.entityCount).toBe(1);
  });

  it("ui-audio: HUD title fits comfortably inside top-left panel width without overrun", async () => {
    const game = await loadFreshExample("examples/ui-audio/src/main.ts");
    game.start();
    game.frame(1 / 60);

    let panelWidth = 0;
    let panelPadX = 0;
    let titleWidth = 0;
    for(const [, { node }] of game.world.query(query({ node: UiNode }))) {
      if(node.direction === "column" && node.left === 24 && node.top === 24 && typeof node.width === "number") {
        panelWidth = node.width;
        panelPadX = node.padding.left + node.padding.right;
      }
    }
    for(const [, { text }] of game.world.query(query({ text: UiText }))) {
      if(text.text.includes("AUDIO + UI HUD")) {
        titleWidth = measureUiText(text.text, text.fontSize).width;
      }
    }

    expect(panelWidth).toBeGreaterThan(0);
    expect(titleWidth).toBeGreaterThan(0);
    expect(panelWidth - panelPadX).toBeGreaterThanOrEqual(titleWidth);
  });
});
