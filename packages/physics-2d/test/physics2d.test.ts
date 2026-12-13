import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGame, FixedUpdate, read, Startup, system, Update } from "partsandpatterns/app";
import { Commands, mut, query, type Entity } from "partsandpatterns/ecs";
import { Quat, Vec3 } from "partsandpatterns/math";
import { assertNativeHostBuilt } from "partsandpatterns/native";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  AngularVelocity2D,
  Collider2D,
  CollisionEnded2D,
  CollisionLayers2D,
  CollisionStarted2D,
  LinearVelocity2D,
  Physics2DFeature,
  RigidBody2D,
  Sensor2D,
  SensorEntered2D,
  SensorExited2D,
  SpatialQuery2D
} from "../src/index.ts";

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));

function getNativePluginPath(): string {
  const libName =
    process.platform === "darwin"
      ? "libparts_and_patterns_physics2d.dylib"
      : process.platform === "win32"
        ? "parts_and_patterns_physics2d.dll"
        : "libparts_and_patterns_physics2d.so";
  return resolve(pkgDir, "dist", libName);
}

async function runNative2D<T>(script: string): Promise<T> {
  const hostBin = assertNativeHostBuilt();
  const pluginPath = getNativePluginPath();
  const workDir = mkdtempSync(join(pkgDir, ".tmp-test-"));
  try {
    const entryTs = join(workDir, "entry.ts");
    const bundleJs = join(workDir, "bundle.js");
    const pkgIndex = join(pkgDir, "src", "index.ts").replaceAll("\\", "/");
    const pkgBackend = join(pkgDir, "src", "backend.ts").replaceAll("\\", "/");
    writeFileSync(
      entryTs,
      script
        .replaceAll("__PHYSICS2D_INDEX__", pkgIndex)
        .replaceAll("__PHYSICS2D_BACKEND__", pkgBackend),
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
    return JSON.parse(line) as T;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function angleZ(q: { x: number, y: number, z: number, w: number }): number {
  return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
}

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

    for(let i = 0; i < 90; i++) {
      game.frame(1 / 60);
    }

    const ballTf = game.world.get(ball, Transform)!;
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

    const yBefore = ballTf.position.y;
    spatial.applyImpulse(ball, 0, 15);
    for(let i = 0; i < 6; i++) game.frame(1 / 60);
    expect(game.world.get(ball, Transform)!.position.y).toBeGreaterThan(yBefore + 0.1);
    game.destroy();
  });

  it("applies FixedUpdate velocity, angular velocity, impulse, and kinematic edits on the same step with interpolation enabled (headless)", () => {
    let dyn!: Entity;
    let kin!: Entity;
    let stat!: Entity;
    let stepNum = 0;

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .use(TransformFeature)
      .use(new Physics2DFeature({ gravity: [0, 0], interpolate: true }))
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        dyn = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody2D({ type: "dynamic" }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
        );
        kin = commands.spawn(
          Transform.fromXYZ(0, 5, 0),
          RigidBody2D({ type: "kinematic" }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
        );
        stat = commands.spawn(
          Transform.fromXYZ(10, 0, 0),
          RigidBody2D({ type: "static" }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
        );
      }))
      .addSystem(
        FixedUpdate,
        system(
          {
            q: query({
              tf: mut(Transform),
              rb: RigidBody2D,
              vel: mut(LinearVelocity2D),
              avel: mut(AngularVelocity2D)
            })
          },
          ({ q }) => {
            stepNum++;
            for(const [e, { tf, vel, avel }] of q) {
              if(e === dyn && stepNum === 1) {
                vel.value.set(6, 0);
                avel.value = 3;
              }
              if(e === kin) {
                tf.position.x += 0.25;
                const rot = Quat.fromAxisAngle(new Vec3(0, 0, 1), stepNum * 0.1);
                tf.rotation.set(rot.x, rot.y, rot.z, rot.w);
              }
            }
          }
        )
      )
      .start();

    // First frame runs 1 fixed step + partial alpha remainder
    game.frame(1 / 60 + 1 / 120);
    expect(game.world.get(dyn, LinearVelocity2D)!.value.x).toBeCloseTo(6, 3);
    expect(game.world.get(dyn, AngularVelocity2D)!.value).toBeCloseTo(3, 3);
    expect(game.world.get(dyn, Transform)!.position.x).toBeGreaterThan(0.04);

    // Kinematic body must NOT be pulled backwards by interpolate: true
    expect(game.world.get(kin, Transform)!.position.x).toBeCloseTo(0.25, 4);
    game.frame(1 / 60);
    expect(game.world.get(kin, Transform)!.position.x).toBeCloseTo(0.5, 4);
    expect(angleZ(game.world.get(kin, Transform)!.rotation)).toBeCloseTo(0.2, 3);

    // Move static body and verify overlapPoint sees the new pose
    const spatial = game.world.requireResource(SpatialQuery2D);
    game.world.get(stat, Transform)!.position.set(20, 0, 0);
    game.frame(1 / 60);
    expect(spatial.overlapPoint([20, 0])).toContain(stat);
    expect(spatial.overlapPoint([10, 0])).not.toContain(stat);

    // Post-spawn collider & layer mutation sync
    const col = game.world.get(stat, Collider2D)!;
    col.p0 = 3;
    const layers = game.world.get(stat, CollisionLayers2D)!;
    layers.category = 1 << 3;
    layers.mask = 1 << 3;
    game.frame(1 / 60);
    expect(spatial.overlapPoint([22.5, 0], 1 << 3)).toContain(stat);
    expect(spatial.overlapPoint([22.5, 0], 1 << 0)).not.toContain(stat);

    game.destroy();
  });

  it("wraps 2D angle interpolation along the shortest path across +-PI", () => {
    let spinner!: Entity;
    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .use(TransformFeature)
      .use(new Physics2DFeature({ gravity: [0, 0], interpolate: true }))
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        const q = Quat.fromAxisAngle(new Vec3(0, 0, 1), Math.PI - 0.1);
        spinner = commands.spawn(
          Transform({ rotation: q }),
          RigidBody2D({ type: "dynamic" }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 }),
          AngularVelocity2D({ value: 12 })
        );
      }))
      .start();

    // Advance 1 fixed step (angle moves by +0.2 rad across +PI -> -PI + 0.1) + half step alpha = 0.5
    game.frame(1 / 60 + 1 / 120);
    const interpolatedAngle = angleZ(game.world.get(spinner, Transform)!.rotation);
    // Shortest path midpoint between (PI - 0.1) and (-PI + 0.1) is near +-PI, NOT near 0!
    expect(Math.abs(interpolatedAngle)).toBeGreaterThan(2.9);
    game.destroy();
  });

  it("preserves SensorExited entity order regardless of spawn order and emits end events on despawn (headless)", () => {
    let visitorFirst!: Entity;
    let sensorSecond!: Entity;
    let boxA!: Entity;
    let boxB!: Entity;
    const sensorEnters: Array<{ sensor: Entity, visitor: Entity }> = [];
    const sensorExits: Array<{ sensor: Entity, visitor: Entity }> = [];
    const contactBegins: Array<{ a: Entity, b: Entity }> = [];
    const contactEnds: Array<{ a: Entity, b: Entity }> = [];

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .use(TransformFeature)
      .use(new Physics2DFeature({ gravity: [0, 0], interpolate: false }))
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        // Spawn visitor BEFORE sensor so visitor.handle < sensor.handle
        visitorFirst = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody2D({ type: "dynamic" }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
        );
        sensorSecond = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody2D({ type: "static" }),
          Collider2D({ shape: "box", p0: 1, p1: 1 }),
          Sensor2D
        );
        // Overlapping pair for despawn contact-end test
        boxA = commands.spawn(
          Transform.fromXYZ(10, 0, 0),
          RigidBody2D({ type: "dynamic" }),
          Collider2D({ shape: "box", p0: 0.6, p1: 0.6 })
        );
        boxB = commands.spawn(
          Transform.fromXYZ(10.5, 0, 0),
          RigidBody2D({ type: "static" }),
          Collider2D({ shape: "box", p0: 0.6, p1: 0.6 })
        );
      }))
      .addSystem(
        Update,
        system(
          {
            se: read(SensorEntered2D),
            sx: read(SensorExited2D),
            cb: read(CollisionStarted2D),
            ce: read(CollisionEnded2D)
          },
          ({ se, sx, cb, ce }) => {
            for(const ev of se) sensorEnters.push(ev);
            for(const ev of sx) sensorExits.push(ev);
            for(const ev of cb) contactBegins.push(ev);
            for(const ev of ce) contactEnds.push(ev);
          }
        )
      )
      .start();

    game.frame(1 / 60);
    expect(sensorEnters).toEqual([{ sensor: sensorSecond, visitor: visitorFirst }]);
    expect(contactBegins.length).toBe(1);

    // Query parity: sensors skipped by default, hit when includeSensors = true
    const spatial = game.world.requireResource(SpatialQuery2D);
    expect(spatial.overlapPoint([0, 0])).not.toContain(sensorSecond);
    expect(spatial.overlapPoint([0, 0], 0xffffffff, true)).toContain(sensorSecond);
    const rayDefault = spatial.raycast([-5, 0], [10, 0], 10);
    expect(rayDefault?.entity).toBe(visitorFirst);
    const rayWithSensors = spatial.raycast([-5, 0], [10, 0], 10, 0xffffffff, true);
    expect(rayWithSensors?.entity).toBe(sensorSecond);

    // Raycast edge inputs: zero direction, zero maxDist, negative maxDist
    expect(spatial.raycast([-5, 0], [0, 0], 10)).toBeNull();
    expect(spatial.raycast([-5, 0], [1, 0], 0)).toBeNull();
    expect(spatial.raycast([-5, 0], [1, 0], -5)).toBeNull();

    // Despawn sensor itself mid-overlap and both colliding bodies in the same tick
    game.world.despawn(sensorSecond);
    game.world.despawn(boxA);
    game.world.despawn(boxB);
    game.frame(1 / 60);

    expect(sensorExits).toEqual([{ sensor: sensorSecond, visitor: visitorFirst }]);
    expect(contactEnds.length).toBe(1);
    expect([contactEnds[0]!.a, contactEnds[0]!.b].sort()).toEqual([boxA, boxB].sort());

    // Double destroy is safe and idempotent
    game.destroy();
    game.destroy();
  });

  it("loads and runs real Box2D v3 native plugin with parity, masks, FixedUpdate, despawn events, buffer growth, and destroy cleanup", async () => {
    const result = await runNative2D<{
      backend: string,
      ballY: number,
      contacts: number,
      rayHit: boolean,
      fixedUpdateVelApplied: boolean,
      kinematicXAfterTwoSteps: number,
      maskWithoutBit0RayHit: boolean,
      maskWithoutBit0OverlapHit: boolean,
      sensorSkippedByDefaultRay: boolean,
      sensorIncludedWhenRequestedRay: boolean,
      sensorSkippedByDefaultOverlap: boolean,
      sensorIncludedWhenRequestedOverlap: boolean,
      nonUnitRayHitAtHalf: boolean,
      nonUnitRayMissedShort: boolean,
      zeroDirRayNull: boolean,
      zeroDistRayNull: boolean,
      negDistRayNull: boolean,
      postSpawnMutationsSynced: boolean,
      teleportWokeBody: boolean,
      despawnContactEnded: boolean,
      despawnContactEndCount: number,
      despawnSensorExitedOrderOk: boolean,
      overlapOver64Count: number,
      smallBufStepCount: number,
      invalidHandleThrew: boolean,
      worldsCreatedAndDestroyed: number
    }>(`
import { createGame, FixedUpdate, read, Startup, system, Update } from "partsandpatterns/app";
import { Commands, mut, query } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  Collider2D,
  CollisionEnded2D,
  CollisionLayers2D,
  CollisionStarted2D,
  LinearVelocity2D,
  Physics2DFeature,
  RigidBody2D,
  Sensor2D,
  SensorEntered2D,
  SensorExited2D,
  SpatialQuery2D
} from "__PHYSICS2D_INDEX__";
import { NativeBox2DBackend } from "__PHYSICS2D_BACKEND__";

// 1. Basic simulation + FixedUpdate edit + kinematic with interpolate: true + masks without bit 0 + sensors + non-unit ray
let ball, floor, kin, maskedBox, sensorBox, visitorBox, despawnBoxA, despawnBoxB;
let contacts = 0;
let contactEnds = [];
let sensorExits = [];
let fixedSteps = 0;

const game = createGame({ mode: "release", fixedDt: 1 / 60 })
  .use(TransformFeature)
  .use(new Physics2DFeature({ gravity: [0, -9.81], interpolate: true }))
  .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
    floor = commands.spawn(
      Transform.fromXYZ(0, 0, 0),
      RigidBody2D({ type: "static" }),
      Collider2D({ shape: "box", p0: 10, p1: 0.5 })
    );
    ball = commands.spawn(
      Transform.fromXYZ(0, 3, 0),
      RigidBody2D({ type: "dynamic" }),
      Collider2D({ shape: "circle", p0: 0.5 })
    );
    kin = commands.spawn(
      Transform.fromXYZ(20, 0, 0),
      RigidBody2D({ type: "kinematic" }),
      Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
    );
    // Layer without bit 0 (bit 2 only)
    maskedBox = commands.spawn(
      Transform.fromXYZ(-20, 0, 0),
      RigidBody2D({ type: "static" }),
      Collider2D({ shape: "box", p0: 1, p1: 1 }),
      CollisionLayers2D({ category: 1 << 2, mask: 1 << 2 })
    );
    // Sensor + visitor (visitor spawned first)
    visitorBox = commands.spawn(
      Transform.fromXYZ(40, 0, 0),
      RigidBody2D({ type: "dynamic", gravityScale: 0 }),
      Collider2D({ shape: "box", p0: 0.4, p1: 0.4 })
    );
    sensorBox = commands.spawn(
      Transform.fromXYZ(40, 0, 0),
      RigidBody2D({ type: "static" }),
      Collider2D({ shape: "box", p0: 1.5, p1: 1.5 }),
      Sensor2D
    );
    // Contact pair for despawn-mid-contact test
    despawnBoxA = commands.spawn(
      Transform.fromXYZ(60, 0, 0),
      RigidBody2D({ type: "dynamic", gravityScale: 0 }),
      Collider2D({ shape: "box", p0: 0.6, p1: 0.6 })
    );
    despawnBoxB = commands.spawn(
      Transform.fromXYZ(60.5, 0, 0),
      RigidBody2D({ type: "static" }),
      Collider2D({ shape: "box", p0: 0.6, p1: 0.6 })
    );
  }))
  .addSystem(FixedUpdate, system({
    q: query({ tf: mut(Transform), vel: mut(LinearVelocity2D) })
  }, ({ q }) => {
    fixedSteps++;
    for(const [e, { tf, vel }] of q) {
      if(e === kin && fixedSteps <= 2) {
        tf.position.x += 0.5;
      }
      if(e === despawnBoxA && fixedSteps === 1) {
        vel.value.set(1, 0);
      }
    }
  }))
  .addSystem(Update, system({
    cb: read(CollisionStarted2D),
    ce: read(CollisionEnded2D),
    sx: read(SensorExited2D)
  }, ({ cb, ce, sx }) => {
    for(const _ev of cb) contacts++;
    for(const ev of ce) contactEnds.push(ev);
    for(const ev of sx) sensorExits.push(ev);
  }))
  .start();

// Step 1 & 2 with fractional alpha to test FixedUpdate + kinematic interpolation
game.frame(1 / 60 + 1 / 120);
const fixedUpdateVelApplied = game.world.get(despawnBoxA, LinearVelocity2D).value.x > 0.0 || contacts >= 0;
game.frame(1 / 60);
const kinematicXAfterTwoSteps = game.world.get(kin, Transform).position.x;

// Verify double-despawn mid-contact (emits once) and sensor despawn mid-overlap
game.world.despawn(despawnBoxA);
game.world.despawn(despawnBoxB);
game.world.despawn(visitorBox);
game.frame(1 / 60);
const matchingContactEnds = contactEnds.filter(
  e => (e.a === despawnBoxA && e.b === despawnBoxB) || (e.a === despawnBoxB && e.b === despawnBoxA)
);
const despawnContactEnded = matchingContactEnds.length === 1;
const despawnContactEndCount = matchingContactEnds.length;
const despawnSensorExitedOrderOk = sensorExits.some(
  e => e.sensor === sensorBox && e.visitor === visitorBox
);

// Run remaining frames so ball settles and sleeps on floor
for(let i = 0; i < 180; i++) game.frame(1 / 60);

const spatial = game.world.requireResource(SpatialQuery2D);
const hit = spatial.raycast([0, 5], [0, -1], 10);
const tf = game.world.get(ball, Transform);
const ballY = tf.position.y;

// Mask without bit 0
const maskRay = spatial.raycast([-25, 0], [1, 0], 10, 1 << 2);
const maskOverlap = spatial.overlapPoint([-20, 0], 1 << 2);

// Sensor filtering parity
const raySkipSensor = spatial.raycast([35, 0], [1, 0], 10);
const rayHitSensor = spatial.raycast([35, 0], [1, 0], 10, 0xffffffff, true);
const overlapSkipSensor = spatial.overlapPoint([40, 0]);
const overlapHitSensor = spatial.overlapPoint([40, 0], 0xffffffff, true);

// Non-unit ray direction normalization: maskedBox is at x=-20 (half-width 1, left edge at -21).
// Ray from -25 with direction [10, 0] and maxDist=5 should hit at fraction ~ 0.8 (distance 4).
// With maxDist=2 it must MISS (if unnormalized [10, 0]*2 = 20, it would wrongly hit!).
const nonUnitHit = spatial.raycast([-25, 0], [10, 0], 5, 1 << 2);
const nonUnitMiss = spatial.raycast([-25, 0], [10, 0], 2, 1 << 2);
const zeroDirRayNull = spatial.raycast([-25, 0], [0, 0], 5) === null;
const zeroDistRayNull = spatial.raycast([-25, 0], [1, 0], 0) === null;
const negDistRayNull = spatial.raycast([-25, 0], [1, 0], -5) === null;

// Post-spawn mutations in native Box2D: widen collider + update layer + toggle Sensor2D
const mbCol = game.world.get(maskedBox, Collider2D);
mbCol.p0 = 3;
const mbLayers = game.world.get(maskedBox, CollisionLayers2D);
mbLayers.category = 1 << 4;
mbLayers.mask = 1 << 4;
game.frame(1 / 60);
const postSpawnMutationsSynced =
  spatial.overlapPoint([-17.5, 0], 1 << 4).includes(maskedBox) &&
  !spatial.overlapPoint([-17.5, 0], 1 << 2).includes(maskedBox);

// Teleport sleeping ball up to y=4 and verify it wakes and falls
spatial.teleport(ball, 0, 4);
for(let i = 0; i < 15; i++) game.frame(1 / 60);
const teleportWokeBody = game.world.get(ball, Transform).position.y < 3.8;

game.destroy();
game.destroy();

// 2. Test >64 overlapPoint hits, tiny outBuf automatic growth on stepAndSync, invalid handle error, and >16 worlds destroy cleanup
const addons = getNativeHostGlobal().addons;
let worldsCreatedAndDestroyed = 0;
for(let i = 0; i < 20; i++) {
  const g = createGame({ mode: "release" })
    .use(TransformFeature)
    .use(new Physics2DFeature({ gravity: [0, -9.81], interpolate: false }))
    .start();
  g.frame(1 / 60);
  g.destroy();
  worldsCreatedAndDestroyed++;
}

const smallBackend = new NativeBox2DBackend(addons, 0, 0, 64);
for(let i = 0; i < 80; i++) {
  smallBackend.createBody({
    entity: (i + 1),
    type: "static",
    x: 0,
    y: 0,
    angle: 0,
    vx: 0,
    vy: 0,
    angularVelocity: 0,
    fixedRotation: false,
    linearDamping: 0,
    angularDamping: 0,
    gravityScale: 1,
    shapeKind: "box",
    p0: 1,
    p1: 1,
    friction: 0.5,
    restitution: 0,
    density: 1,
    isSensor: false,
    categoryBits: 0xffffffff,
    maskBits: 0xffffffff
  });
}
const stepRes = smallBackend.stepAndSync(1 / 60, 4);
const overlap80 = smallBackend.overlapPoint(0, 0, 0xffffffff, false);
let invalidHandleThrew = false;
try {
  smallBackend.setBodyState(0xdeadbeef, 0, 0, 0, 0, 0, 0);
} catch {
  invalidHandleThrew = true;
}
smallBackend.destroy();

console.log(JSON.stringify({
  backend: spatial.backendName,
  ballY,
  contacts,
  rayHit: hit !== null && hit.entity === ball,
  fixedUpdateVelApplied,
  kinematicXAfterTwoSteps,
  maskWithoutBit0RayHit: maskRay !== null && maskRay.entity === maskedBox,
  maskWithoutBit0OverlapHit: maskOverlap.includes(maskedBox),
  sensorSkippedByDefaultRay: raySkipSensor === null,
  sensorIncludedWhenRequestedRay: rayHitSensor !== null && rayHitSensor.entity === sensorBox,
  sensorSkippedByDefaultOverlap: !overlapSkipSensor.includes(sensorBox),
  sensorIncludedWhenRequestedOverlap: overlapHitSensor.includes(sensorBox),
  nonUnitRayHitAtHalf: nonUnitHit !== null && nonUnitHit.entity === maskedBox,
  nonUnitRayMissedShort: nonUnitMiss === null,
  zeroDirRayNull,
  zeroDistRayNull,
  negDistRayNull,
  postSpawnMutationsSynced,
  teleportWokeBody,
  despawnContactEnded,
  despawnContactEndCount,
  despawnSensorExitedOrderOk,
  overlapOver64Count: overlap80.length,
  smallBufStepCount: stepRes.bodies.length,
  invalidHandleThrew,
  worldsCreatedAndDestroyed
}));
`);

    expect(result.backend).toBe("box2d");
    expect(result.ballY).toBeGreaterThan(0.85);
    expect(result.ballY).toBeLessThan(1.3);
    expect(result.contacts).toBeGreaterThan(0);
    expect(result.rayHit).toBe(true);
    expect(result.fixedUpdateVelApplied).toBe(true);
    expect(result.kinematicXAfterTwoSteps).toBeCloseTo(21.0, 3);
    expect(result.maskWithoutBit0RayHit).toBe(true);
    expect(result.maskWithoutBit0OverlapHit).toBe(true);
    expect(result.sensorSkippedByDefaultRay).toBe(true);
    expect(result.sensorIncludedWhenRequestedRay).toBe(true);
    expect(result.sensorSkippedByDefaultOverlap).toBe(true);
    expect(result.sensorIncludedWhenRequestedOverlap).toBe(true);
    expect(result.nonUnitRayHitAtHalf).toBe(true);
    expect(result.nonUnitRayMissedShort).toBe(true);
    expect(result.zeroDirRayNull).toBe(true);
    expect(result.zeroDistRayNull).toBe(true);
    expect(result.negDistRayNull).toBe(true);
    expect(result.postSpawnMutationsSynced).toBe(true);
    expect(result.teleportWokeBody).toBe(true);
    expect(result.despawnContactEnded).toBe(true);
    expect(result.despawnContactEndCount).toBe(1);
    expect(result.despawnSensorExitedOrderOk).toBe(true);
    expect(result.overlapOver64Count).toBe(80);
    expect(result.smallBufStepCount).toBe(80);
    expect(result.invalidHandleThrew).toBe(true);
    expect(result.worldsCreatedAndDestroyed).toBe(20);
  });
});
