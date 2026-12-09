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
  Collider3D,
  CollisionStarted3D,
  Physics3DFeature,
  RigidBody3D,
  Sensor3D,
  SensorEntered3D,
  SpatialQuery3D
} from "../src/index.ts";

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));

describe("@partsandpatterns/physics-3d", () => {
  it("simulates 3D gravity, floor collision, sensors, raycast, and overlapPoint headlessly", () => {
    let sphere!: Entity;
    let floor!: Entity;
    let sensor!: Entity;
    const contacts: Array<{ a: Entity, b: Entity }> = [];
    const sensorHits: Array<{ sensor: Entity, visitor: Entity }> = [];

    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .use(new Physics3DFeature({ gravity: [0, -10, 0], interpolate: false }))
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        floor = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "box", p0: 10, p1: 0.5, p2: 10 })
        );
        sensor = commands.spawn(
          Transform.fromXYZ(0, 1.5, 0),
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "box", p0: 2, p1: 0.5, p2: 2 }),
          Sensor3D
        );
        sphere = commands.spawn(
          Transform.fromXYZ(0, 3, 0),
          RigidBody3D({ type: "dynamic" }),
          Collider3D({ shape: "sphere", p0: 0.5 })
        );
      }))
      .addSystem(
        Update,
        system(
          {
            c: read(CollisionStarted3D),
            s: read(SensorEntered3D)
          },
          ({ c, s }) => {
            for(const ev of c) contacts.push(ev);
            for(const ev of s) sensorHits.push(ev);
          }
        )
      )
      .start();

    for(let i = 0; i < 90; i++) game.frame(1 / 60);

    const sphereTf = game.world.get(sphere, Transform)!;
    expect(sphereTf.position.y).toBeGreaterThan(0.8);
    expect(sphereTf.position.y).toBeLessThan(1.5);
    expect(contacts.length).toBeGreaterThan(0);
    expect(sensorHits.some(h => h.sensor === sensor && h.visitor === sphere)).toBe(true);

    const spatial = game.world.requireResource(SpatialQuery3D);
    expect(spatial.backendName).toBe("headless");

    const hit = spatial.raycast([0, 5, 0], [0, -1, 0], 10);
    expect(hit).not.toBeNull();
    expect(hit!.entity).toBe(sphere);

    const floorHits = spatial.overlapPoint([0, 0, 0]);
    expect(floorHits).toContain(floor);

    const yBefore = sphereTf.position.y;
    spatial.applyImpulse(sphere, 0, 20, 0);
    for(let i = 0; i < 6; i++) game.frame(1 / 60);
    expect(game.world.get(sphere, Transform)!.position.y).toBeGreaterThan(yBefore + 0.1);
  });

  it("loads and runs real Box3D native plugin inside quickjs-ng", async () => {
    const hostBin = assertNativeHostBuilt();
    const libName =
      process.platform === "darwin"
        ? "libparts_and_patterns_physics3d.dylib"
        : process.platform === "win32"
          ? "parts_and_patterns_physics3d.dll"
          : "libparts_and_patterns_physics3d.so";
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
  Collider3D,
  CollisionStarted3D,
  Physics3DFeature,
  RigidBody3D,
  SpatialQuery3D
} from "${join(pkgDir, "src", "index.ts").replaceAll("\\", "/")}";

let sphere;
let contacts = 0;

const game = createGame({ mode: "release" })
  .use(TransformFeature)
  .use(new Physics3DFeature({ gravity: [0, -9.81, 0], interpolate: false }))
  .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
    commands.spawn(
      Transform.fromXYZ(0, 0, 0),
      RigidBody3D({ type: "static" }),
      Collider3D({ shape: "box", p0: 10, p1: 0.5, p2: 10 })
    );
    sphere = commands.spawn(
      Transform.fromXYZ(0, 3, 0),
      RigidBody3D({ type: "dynamic" }),
      Collider3D({ shape: "sphere", p0: 0.5 })
    );
  }))
  .addSystem(Update, system({ c: read(CollisionStarted3D) }, ({ c }) => {
    for(const _ev of c) contacts++;
  }))
  .start();

for(let i = 0; i < 90; i++) game.frame(1 / 60);

const spatial = game.world.requireResource(SpatialQuery3D);
const hit = spatial.raycast([0, 5, 0], [0, -1, 0], 10);
const tf = game.world.get(sphere, Transform);
console.log(JSON.stringify({
  backend: spatial.backendName,
  sphereY: tf.position.y,
  contacts,
  rayHit: hit !== null && hit.entity === sphere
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
        sphereY: number,
        contacts: number,
        rayHit: boolean
      };
      expect(parsed.backend).toBe("box3d");
      expect(parsed.sphereY).toBeGreaterThan(0.85);
      expect(parsed.sphereY).toBeLessThan(1.3);
      expect(parsed.contacts).toBeGreaterThan(0);
      expect(parsed.rayHit).toBe(true);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
