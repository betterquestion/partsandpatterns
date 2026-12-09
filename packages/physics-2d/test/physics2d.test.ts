import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGame, read, Startup, system, Update } from "partsandpatterns/app";
import { Commands, type Entity } from "partsandpatterns/ecs";
import { assertNativeHostBuilt } from "partsandpatterns/native";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  Collider2D,
  CollisionStarted2D,
  Physics2DFeature,
  RigidBody2D,
  Sensor2D,
  SensorEntered2D,
  SpatialQuery2D
} from "../src/index.ts";

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));

describe("@partsandpatterns/physics-2d", () => {
  it("simulates gravity, floor collision, sensors, raycast, and overlapPoint headlessly", () => {
    let ball!: Entity;
    let floor!: Entity;
    let sensor!: Entity;
    const contacts: Array<{ a: Entity, b: Entity }> = [];
    const sensorHits: Array<{ sensor: Entity, visitor: Entity }> = [];

    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .use(new Physics2DFeature({ gravity: [0, -10], interpolate: false }))
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        floor = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody2D({ type: "static" }),
          Collider2D({ shape: "box", p0: 10, p1: 0.5 })
        );
        sensor = commands.spawn(
          Transform.fromXYZ(0, 1.5, 0),
          RigidBody2D({ type: "static" }),
          Collider2D({ shape: "box", p0: 2, p1: 0.5 }),
          Sensor2D
        );
        ball = commands.spawn(
          Transform.fromXYZ(0, 3, 0),
          RigidBody2D({ type: "dynamic" }),
          Collider2D({ shape: "circle", p0: 0.5 })
        );
      }))
      .addSystem(
        Update,
        system(
          {
            c: read(CollisionStarted2D),
            s: read(SensorEntered2D)
          },
          ({ c, s }) => {
            for(const ev of c) contacts.push(ev);
            for(const ev of s) sensorHits.push(ev);
          }
        )
      )
      .start();

    // Run 1.5s of fixed steps
    for(let i = 0; i < 90; i++) {
      game.frame(1 / 60);
    }

    const ballTf = game.world.get(ball, Transform)!;
    // Ball should have fallen and come to rest on top of the floor (y ~ 1.0)
    expect(ballTf.position.y).toBeGreaterThan(0.8);
    expect(ballTf.position.y).toBeLessThan(1.5);
    expect(contacts.length).toBeGreaterThan(0);
    expect(sensorHits.some(h => h.sensor === sensor && h.visitor === ball)).toBe(true);

    const spatial = game.world.requireResource(SpatialQuery2D);
    expect(spatial.backendName).toBe("headless");

    const hit = spatial.raycast([0, 5], [0, -1], 10);
    expect(hit).not.toBeNull();
    expect(hit!.entity).toBe(ball);

    const floorHits = spatial.overlapPoint([0, 0]);
    expect(floorHits).toContain(floor);

    // Apply upward impulse and verify ball moves up
    const yBefore = ballTf.position.y;
    spatial.applyImpulse(ball, 0, 15);
    for(let i = 0; i < 6; i++) game.frame(1 / 60);
    expect(game.world.get(ball, Transform)!.position.y).toBeGreaterThan(yBefore + 0.1);
  });

  it("loads and runs real Box2D v3 native plugin inside quickjs-ng", async () => {
    const hostBin = assertNativeHostBuilt();
    const libName =
      process.platform === "darwin"
        ? "libparts_and_patterns_physics2d.dylib"
        : process.platform === "win32"
          ? "parts_and_patterns_physics2d.dll"
          : "libparts_and_patterns_physics2d.so";
    const pluginPath = resolve(pkgDir, "dist", libName);

    const workDir = mkdtempSync(join(pkgDir, ".tmp-test-"));
    try {
      const entryTs = join(workDir, "entry.ts");
      const bundleJs = join(workDir, "bundle.js");
      writeFileSync(
        entryTs,
        `
import { createGame, read, Startup, system, Update } from "partsandpatterns/app";
import { Commands } from "partsandpatterns/ecs";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  Collider2D,
  CollisionStarted2D,
  Physics2DFeature,
  RigidBody2D,
  SpatialQuery2D
} from "${join(pkgDir, "src", "index.ts").replaceAll("\\", "/")}";

let ball;
let contacts = 0;

const game = createGame({ mode: "release" })
  .use(TransformFeature)
  .use(new Physics2DFeature({ gravity: [0, -9.81], interpolate: false }))
  .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
    commands.spawn(
      Transform.fromXYZ(0, 0, 0),
      RigidBody2D({ type: "static" }),
      Collider2D({ shape: "box", p0: 10, p1: 0.5 })
    );
    ball = commands.spawn(
      Transform.fromXYZ(0, 3, 0),
      RigidBody2D({ type: "dynamic" }),
      Collider2D({ shape: "circle", p0: 0.5 })
    );
  }))
  .addSystem(Update, system({ c: read(CollisionStarted2D) }, ({ c }) => {
    for(const _ev of c) contacts++;
  }))
  .start();

for(let i = 0; i < 90; i++) game.frame(1 / 60);

const spatial = game.world.requireResource(SpatialQuery2D);
const hit = spatial.raycast([0, 5], [0, -1], 10);
const tf = game.world.get(ball, Transform);
console.log(JSON.stringify({
  backend: spatial.backendName,
  ballY: tf.position.y,
  contacts,
  rayHit: hit !== null && hit.entity === ball
}));
`,
        "utf8"
      );

      const built = await Bun.build({
        entrypoints: [entryTs],
        outdir: workDir,
        naming: "bundle.js",
        target: "browser",
        format: "iife"
      });
      if(!built.success) {
        throw new Error(`Bundle failed: ${built.logs.map(l => l.message).join("\n")}`);
      }

      const res = spawnSync(hostBin, ["--plugin", pluginPath, "--run", bundleJs], {
        encoding: "utf8"
      });
      if(res.status !== 0) {
        throw new Error(`Native host failed (${res.status}): ${res.stderr}\n${res.stdout}`);
      }
      const line = res.stdout.trim().split("\n").pop()!;
      const parsed = JSON.parse(line) as {
        backend: string,
        ballY: number,
        contacts: number,
        rayHit: boolean
      };
      expect(parsed.backend).toBe("box2d");
      expect(parsed.ballY).toBeGreaterThan(0.85);
      expect(parsed.ballY).toBeLessThan(1.3);
      expect(parsed.contacts).toBeGreaterThan(0);
      expect(parsed.rayHit).toBe(true);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
