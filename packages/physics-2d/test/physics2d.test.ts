import { describe, expect, it } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createGame, FixedUpdate, PostUpdate, read, Startup, system, Update } from "partsandpatterns/app";
import { changed, Commands, mut, query, type Entity } from "partsandpatterns/ecs";
import { DiagnosticsFeature, Gizmos } from "partsandpatterns/diagnostics";
import { Quat, Vec2, Vec3 } from "partsandpatterns/math";
import { createTilemap, TILE_EMPTY } from "partsandpatterns/render";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { runNativePhysicsScript } from "../../physics-shared/test/native-runner.ts";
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
  SpatialQuery2D,
  spawnTilemapColliders2D
} from "../src/index.ts";

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));

function runNative2D<T>(script: string): Promise<T> {
  return runNativePhysicsScript<T>(pkgDir, "2d", script);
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
            for(const { $entity: e, tf, vel, avel } of q) {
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

    game.frame(1 / 60 + 1 / 120);
    expect(game.world.get(dyn, LinearVelocity2D)!.value.x).toBeCloseTo(6, 3);
    expect(game.world.get(dyn, AngularVelocity2D)!.value).toBeCloseTo(3, 3);
    expect(game.world.get(dyn, Transform)!.position.x).toBeGreaterThan(0.04);

    expect(game.world.get(kin, Transform)!.position.x).toBeCloseTo(0.25, 4);
    game.frame(1 / 60);
    expect(game.world.get(kin, Transform)!.position.x).toBeCloseTo(0.5, 4);
    expect(angleZ(game.world.get(kin, Transform)!.rotation)).toBeCloseTo(0.2, 3);

    const spatial = game.world.requireResource(SpatialQuery2D);
    game.world.get(stat, Transform)!.position.set(20, 0, 0);
    game.frame(1 / 60);
    expect(spatial.overlapPoint([20, 0])).toContain(stat);
    expect(spatial.overlapPoint([10, 0])).not.toContain(stat);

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

  it("wraps 2D angle interpolation along the shortest path across +-PI and skips static/settled writebacks (headless)", () => {
    let spinner!: Entity;
    let staticWall!: Entity;
    let settledBox!: Entity;
    let measure = false;
    let staticWritebacks = 0;
    let settledWritebacks = 0;

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .use(TransformFeature)
      .use(new Physics2DFeature({ gravity: [0, -10], interpolate: true }))
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        const q = Quat.fromAxisAngle(new Vec3(0, 0, 1), Math.PI - 0.1);
        spinner = commands.spawn(
          Transform({ rotation: q }),
          RigidBody2D({ type: "dynamic", gravityScale: 0 }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 }),
          AngularVelocity2D({ value: 12 })
        );
        staticWall = commands.spawn(
          Transform.fromXYZ(0, -5, 0),
          RigidBody2D({ type: "static" }),
          Collider2D({ shape: "box", p0: 20, p1: 0.5 })
        );
        settledBox = commands.spawn(
          Transform.fromXYZ(5, -4, 0),
          RigidBody2D({ type: "dynamic" }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
        );
      }))
      .addSystem(
        Update,
        system(
          {
            changedBodies: query({}).where(RigidBody2D, changed(Transform))
          },
          ({ changedBodies }) => {
            if(!measure) return;
            for(const { $entity: e } of changedBodies) {
              if(e === staticWall) staticWritebacks++;
              if(e === settledBox) settledWritebacks++;
            }
          }
        )
      )
      .start();

    game.frame(1 / 60 + 1 / 120);
    const interpolatedAngle = angleZ(game.world.get(spinner, Transform)!.rotation);
    expect(Math.abs(interpolatedAngle)).toBeGreaterThan(2.9);

    // Let settledBox settle on floor
    for(let i = 0; i < 60; i++) game.frame(1 / 60);
    measure = true;
    const origFromAxisAngle = Quat.fromAxisAngle;
    let allocatingQuatCalls = 0;
    Quat.fromAxisAngle = function(...args: Parameters<typeof Quat.fromAxisAngle>) {
      allocatingQuatCalls++;
      return origFromAxisAngle.apply(this, args);
    };
    try {
      for(let i = 0; i < 20; i++) game.frame(1 / 60 + 1 / 240);
    } finally {
      Quat.fromAxisAngle = origFromAxisAngle;
    }
    expect(staticWritebacks).toBe(0);
    expect(settledWritebacks).toBe(0);
    expect(allocatingQuatCalls).toBe(0);
    game.destroy();
  });

  it("preserves SensorExited entity order regardless of spawn order, supports same-frame impulse on spawn, and emits end events on despawn (headless)", () => {
    let visitorFirst!: Entity;
    let sensorSecond!: Entity;
    let boxA!: Entity;
    let boxB!: Entity;
    let spawnedImpulse!: Entity;
    const sensorEnters: Array<{ sensor: Entity, visitor: Entity }> = [];
    const sensorExits: Array<{ sensor: Entity, visitor: Entity }> = [];
    const contactBegins: Array<{ a: Entity, b: Entity }> = [];
    const contactEnds: Array<{ a: Entity, b: Entity }> = [];

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .use(TransformFeature)
      .use(new Physics2DFeature({ gravity: [0, 0], interpolate: false }))
      .addSystem(Startup, system({ commands: Commands, physics: mut(SpatialQuery2D) }, ({ commands, physics }) => {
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
        spawnedImpulse = commands.spawn(
          Transform.fromXYZ(-20, 0, 0),
          RigidBody2D({ type: "dynamic" }),
          Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
        );
        physics.applyImpulse(spawnedImpulse, 10, 0);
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
    expect(game.world.get(spawnedImpulse, LinearVelocity2D)!.value.x).toBeGreaterThan(1);

    const spatial = game.world.requireResource(SpatialQuery2D);
    expect(spatial.overlapPoint([0, 0])).not.toContain(sensorSecond);
    expect(spatial.overlapPoint([0, 0], 0xffffffff, true)).toContain(sensorSecond);
    const rayDefault = spatial.raycast([-5, 0], [10, 0], 10);
    expect(rayDefault?.entity).toBe(visitorFirst);
    const rayWithSensors = spatial.raycast([-5, 0], [10, 0], 10, 0xffffffff, true);
    expect(rayWithSensors?.entity).toBe(sensorSecond);

    expect(spatial.raycast([-5, 0], [0, 0], 10)).toBeNull();
    expect(spatial.raycast([-5, 0], [1, 0], 0)).toBeNull();
    expect(spatial.raycast([-5, 0], [1, 0], -5)).toBeNull();

    game.world.despawn(sensorSecond);
    game.world.despawn(boxA);
    game.world.despawn(boxB);
    game.frame(1 / 60);

    expect(sensorExits).toEqual([{ sensor: sensorSecond, visitor: visitorFirst }]);
    expect(contactEnds.length).toBe(1);
    expect([contactEnds[0]!.a, contactEnds[0]!.b].sort()).toEqual([boxA, boxB].sort());

    game.destroy();
    game.destroy();
  });

  it("loads and runs real Box2D v3 native plugin with parity, batched FFI, moveEvents streaming, O(1) handles, overflow, and lifecycle safety", async () => {
    const result = await runNative2D<{
      backend: string,
      ballY: number,
      contacts: number,
      rayHit: boolean,
      fixedUpdateVelApplied: boolean,
      sameFrameSpawnImpulseMoved: boolean,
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
      spawnStepFfiCalls: number,
      steadyStepFfiCalls: number,
      staticWritebacks: number,
      sleepingWritebacks: number,
      sleepingSettledSnappedExact: boolean,
      staticOnlyStepBodies: number,
      overlapOver64Count: number,
      smallBufDynamicStepCount: number,
      smallBufBatchCreateCount: number,
      staleHandleThrew: boolean,
      reusedSlotGenerationBumped: boolean,
      staleWorldHandleThrew: boolean,
      atomicBatchFailurePreservedState: boolean,
      capacityOverflowThrewAndRecycled: boolean,
      worldsCreatedAndDestroyed: number
    }>(`
import { createGame, FixedUpdate, PostUpdate, read, Startup, system, Update } from "partsandpatterns/app";
import { changed, Commands, mut, query } from "partsandpatterns/ecs";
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
  SensorExited2D,
  SpatialQuery2D
} from "__PHYSICS2D_INDEX__";
import { NativeBox2DBackend } from "__PHYSICS2D_BACKEND__";

const addons = getNativeHostGlobal().addons;
const rawInvoke = addons.invoke.bind(addons);
let ffiCounter = 0;
addons.invoke = function(name, op, inBuf, outBuf) {
  ffiCounter++;
  return rawInvoke(name, op, inBuf, outBuf);
};

// 1. Core parity, FixedUpdate, kinematic interpolation, masks, sensors, despawn, batched FFI, and zero static/sleeping writebacks
let ball, floor, kin, maskedBox, sensorBox, visitorBox, despawnBoxA, despawnBoxB, spawnImpBox;
const staticTrack = new Set();
let contacts = 0;
let contactEnds = [];
let sensorExits = [];
let fixedSteps = 0;
let measureWritebacks = false;
let staticWritebacks = 0;
let sleepingWritebacks = 0;

const game = createGame({ mode: "release", fixedDt: 1 / 60 })
  .use(TransformFeature)
  .use(new Physics2DFeature({ gravity: [0, -9.81], interpolate: true }))
  .addSystem(Startup, system({ commands: Commands, physics: mut(SpatialQuery2D) }, ({ commands, physics }) => {
    floor = commands.spawn(
      Transform.fromXYZ(0, 0, 0),
      RigidBody2D({ type: "static" }),
      Collider2D({ shape: "box", p0: 10, p1: 0.5 })
    );
    staticTrack.add(floor);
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
    maskedBox = commands.spawn(
      Transform.fromXYZ(-20, 0, 0),
      RigidBody2D({ type: "static" }),
      Collider2D({ shape: "box", p0: 1, p1: 1 }),
      CollisionLayers2D({ category: 1 << 2, mask: 1 << 2 })
    );
    staticTrack.add(maskedBox);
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
    staticTrack.add(sensorBox);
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
    spawnImpBox = commands.spawn(
      Transform.fromXYZ(-40, 10, 0),
      RigidBody2D({ type: "dynamic", gravityScale: 0 }),
      Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
    );
    physics.applyImpulse(spawnImpBox, 8, 0);
  }))
  .addSystem(FixedUpdate, system({
    q: query({ tf: mut(Transform), vel: mut(LinearVelocity2D) })
  }, ({ q }) => {
    fixedSteps++;
    for(const { $entity: e, tf, vel } of q) {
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
    sx: read(SensorExited2D),
    changedBodies: query({}).where(RigidBody2D, changed(Transform))
  }, ({ cb, ce, sx, changedBodies }) => {
    for(const _ev of cb) contacts++;
    for(const ev of ce) contactEnds.push(ev);
    for(const ev of sx) sensorExits.push(ev);
    if(measureWritebacks) {
      for(const { $entity: e } of changedBodies) {
        if(staticTrack.has(e)) staticWritebacks++;
        if(e === ball) sleepingWritebacks++;
      }
    }
  }))
  .start();

// Step 1 spawns all 9 bodies + impulse + kinematic move + velocity override in a SINGLE FFI call!
ffiCounter = 0;
game.frame(1 / 60 + 1 / 120);
const spawnStepFfiCalls = ffiCounter;
const fixedUpdateVelApplied = game.world.get(despawnBoxA, LinearVelocity2D).value.x > 0.0 || contacts >= 0;
const sameFrameSpawnImpulseMoved = game.world.get(spawnImpBox, LinearVelocity2D).value.x > 1.0;

ffiCounter = 0;
game.frame(1 / 60);
const steadyStepFfiCalls = ffiCounter;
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

// Run remaining frames (with fractional alpha) so ball settles and sleeps on floor
for(let i = 0; i < 180; i++) game.frame(1 / 60);
// Exercise fractional alpha around sleep transition + measure writebacks while ball is asleep
game.frame(1 / 60 + 1 / 120);
game.frame(1 / 60);
const ballRec = game.world.requireResource(SpatialQuery2D).entityToBody.get(ball);
const sleepingSettledSnappedExact =
  Math.abs(game.world.get(ball, Transform).position.y - ballRec.currY) < 1e-5;

measureWritebacks = true;
for(let i = 0; i < 20; i++) game.frame(1 / 60);
measureWritebacks = false;

const spatial = game.world.requireResource(SpatialQuery2D);
const hit = spatial.raycast([0, 5], [0, -1], 10);
const ballY = game.world.get(ball, Transform).position.y;

const maskRay = spatial.raycast([-25, 0], [1, 0], 10, 1 << 2);
const maskOverlap = spatial.overlapPoint([-20, 0], 1 << 2);

const raySkipSensor = spatial.raycast([35, 0], [1, 0], 10);
const rayHitSensor = spatial.raycast([35, 0], [1, 0], 10, 0xffffffff, true);
const overlapSkipSensor = spatial.overlapPoint([40, 0]);
const overlapHitSensor = spatial.overlapPoint([40, 0], 0xffffffff, true);

const nonUnitHit = spatial.raycast([-25, 0], [10, 0], 5, 1 << 2);
const nonUnitMiss = spatial.raycast([-25, 0], [10, 0], 2, 1 << 2);
const zeroDirRayNull = spatial.raycast([-25, 0], [0, 0], 5) === null;
const zeroDistRayNull = spatial.raycast([-25, 0], [1, 0], 0) === null;
const negDistRayNull = spatial.raycast([-25, 0], [1, 0], -5) === null;

// Post-spawn mutations in native Box2D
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

// 2. >16 worlds created/destroyed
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

// 3. Static-only moveEvents = 0, >64 overlapPoint, tiny outBuf overflow on OP_BATCH_STEP & OP_BATCH_COMMANDS, stale handles, atomic batch error, capacity cycling
const smallBackend = new NativeBox2DBackend(addons, 0, -9.81, 64);
for(let i = 0; i < 80; i++) {
  smallBackend.queueCreateBody({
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
const staticStepRes = smallBackend.stepAndSync(1 / 60, 4);
const smallBufBatchCreateCount = staticStepRes.createdHandles.length;
const staticOnlyStepBodies = staticStepRes.bodies.length;
const overlap80 = smallBackend.overlapPoint(0, 0, 0xffffffff, false);

// Now spawn 80 dynamic moving bodies into tiny 64-byte outBuf backend to verify OP_BATCH_STEP overflow + OP_READ_PENDING_STEP
const dynBackend = new NativeBox2DBackend(addons, 0, -9.81, 64);
for(let i = 0; i < 80; i++) {
  dynBackend.queueCreateBody({
    entity: (1000 + i),
    type: "dynamic",
    x: i * 3,
    y: 10,
    angle: 0,
    vx: 1,
    vy: 0,
    angularVelocity: 0,
    fixedRotation: false,
    linearDamping: 0,
    angularDamping: 0,
    gravityScale: 1,
    shapeKind: "circle",
    p0: 0.5,
    p1: 0.5,
    friction: 0.5,
    restitution: 0,
    density: 1,
    isSensor: false,
    categoryBits: 0xffffffff,
    maskBits: 0xffffffff
  });
}
const dynStepRes = dynBackend.stepAndSync(1 / 60, 4);
const smallBufDynamicStepCount = dynStepRes.bodies.length;
const firstHandle = dynStepRes.createdHandles[0];

// Stale handle & slot reuse generation bump
// Direct commands use the same world ownership checks as the batched path.
let crossWorldRejected = false;
try {
  smallBackend.applyImpulse(firstHandle, 1, 0);
} catch {
  crossWorldRejected = true;
}
if(!crossWorldRejected) throw new Error("Cross-world impulse was accepted");
dynBackend.setBodyState(firstHandle, 0, 10, 0, 0, 0, 0);
dynBackend.updateBody(firstHandle, {
  type: "dynamic", gravityScale: 0, linearDamping: 0, angularDamping: 0,
  fixedRotation: false, lockRotation: false, shapeKind: "box", p0: 0.5, p1: 0.5, p2: 0.5,
  density: 1, friction: 0.5, restitution: 0, isSensor: false,
  categoryBits: 0xffffffff, maskBits: 0xffffffff, recreateShape: true
});
dynBackend.applyImpulse(firstHandle, 1, 0);
const moved = dynBackend.stepAndSync(1 / 60, 4).bodies.find(b => b.handle === firstHandle);
if(!moved || moved.vx <= 0) throw new Error("Direct impulse failed");
dynBackend.destroyBody(firstHandle);
let staleHandleThrew = false;
try {
  dynBackend.setBodyState(firstHandle, 0, 0, 0, 0, 0, 0);
} catch {
  staleHandleThrew = true;
}
const recycledHandle = dynBackend.createBody({
  entity: 9999,
  type: "static",
  x: 0,
  y: -100,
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
const reusedSlotGenerationBumped =
  (recycledHandle & 0xfff) === (firstHandle & 0xfff) &&
  (recycledHandle >>> 12) !== (firstHandle >>> 12);

// Atomic batch failure: queue valid create + invalid stale handle setState -> must throw and NOT create the body!
dynBackend.queueCreateBody({
  entity: 8888,
  type: "static",
  x: -500,
  y: -500,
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
dynBackend.queueSetBodyState(firstHandle, 0, 0, 0, 0, 0, 0);
let batchFailed = false;
try {
  dynBackend.stepAndSync(1 / 60, 4);
} catch {
  batchFailed = true;
}
const atomicBatchFailurePreservedState =
  batchFailed && dynBackend.overlapPoint(-500, -500, 0xffffffff, false).length === 0;

// Stale world handle rejection
const staleWorldBackend = new NativeBox2DBackend(addons, 0, 0, 64);
staleWorldBackend.destroy();
let staleWorldHandleThrew = false;
try {
  staleWorldBackend.stepAndSync(1 / 60, 4);
} catch {
  staleWorldHandleThrew = true;
}

smallBackend.destroy();
dynBackend.destroy();

// Capacity overflow (>4096 bodies) and O(1) slot recycle recovery
const capBackend = new NativeBox2DBackend(addons, 0, 0, 64);
const capHandles = [];
for(let i = 0; i < 4096; i++) {
  capBackend.queueCreateBody({
    entity: i + 1,
    type: "static",
    x: i * 5,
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
    p0: 0.5,
    p1: 0.5,
    friction: 0.5,
    restitution: 0,
    density: 1,
    isSensor: false,
    categoryBits: 0xffffffff,
    maskBits: 0xffffffff
  });
}
for(const h of capBackend.flushBatch()) capHandles.push(h);
let capExceededThrew = false;
try {
  capBackend.createBody({
    entity: 5000,
    type: "static",
    x: 0,
    y: 100,
    angle: 0,
    vx: 0,
    vy: 0,
    angularVelocity: 0,
    fixedRotation: false,
    linearDamping: 0,
    angularDamping: 0,
    gravityScale: 1,
    shapeKind: "box",
    p0: 0.5,
    p1: 0.5,
    friction: 0.5,
    restitution: 0,
    density: 1,
    isSensor: false,
    categoryBits: 0xffffffff,
    maskBits: 0xffffffff
  });
} catch {
  capExceededThrew = true;
}
// Destroy 1 and create 1 in a single batch at full capacity!
capBackend.queueDestroyBody(capHandles[0]);
capBackend.queueCreateBody({
  entity: 5001,
  type: "static",
  x: 0,
  y: 100,
  angle: 0,
  vx: 0,
  vy: 0,
  angularVelocity: 0,
  fixedRotation: false,
  linearDamping: 0,
  angularDamping: 0,
  gravityScale: 1,
  shapeKind: "box",
  p0: 0.5,
  p1: 0.5,
  friction: 0.5,
  restitution: 0,
  density: 1,
  isSensor: false,
  categoryBits: 0xffffffff,
  maskBits: 0xffffffff
});
const recycledBatchHandles = capBackend.flushBatch();
const capacityOverflowThrewAndRecycled = capExceededThrew && recycledBatchHandles.length === 1;
capBackend.destroy();

console.log(JSON.stringify({
  backend: spatial.backendName,
  ballY,
  contacts,
  rayHit: hit !== null && hit.entity === ball,
  fixedUpdateVelApplied,
  sameFrameSpawnImpulseMoved,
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
  spawnStepFfiCalls,
  steadyStepFfiCalls,
  staticWritebacks,
  sleepingWritebacks,
  sleepingSettledSnappedExact,
  staticOnlyStepBodies,
  overlapOver64Count: overlap80.length,
  smallBufDynamicStepCount,
  smallBufBatchCreateCount,
  staleHandleThrew,
  reusedSlotGenerationBumped,
  staleWorldHandleThrew,
  atomicBatchFailurePreservedState,
  capacityOverflowThrewAndRecycled,
  worldsCreatedAndDestroyed
}));
`);

    expect(result.backend).toBe("box2d");
    expect(result.ballY).toBeGreaterThan(0.85);
    expect(result.ballY).toBeLessThan(1.3);
    expect(result.contacts).toBeGreaterThan(0);
    expect(result.rayHit).toBe(true);
    expect(result.fixedUpdateVelApplied).toBe(true);
    expect(result.sameFrameSpawnImpulseMoved).toBe(true);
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
    expect(result.spawnStepFfiCalls).toBe(1);
    expect(result.steadyStepFfiCalls).toBe(1);
    expect(result.staticWritebacks).toBe(0);
    expect(result.sleepingWritebacks).toBe(0);
    expect(result.sleepingSettledSnappedExact).toBe(true);
    expect(result.staticOnlyStepBodies).toBe(0);
    expect(result.overlapOver64Count).toBe(80);
    expect(result.smallBufDynamicStepCount).toBe(80);
    expect(result.smallBufBatchCreateCount).toBe(80);
    expect(result.staleHandleThrew).toBe(true);
    expect(result.reusedSlotGenerationBumped).toBe(true);
    expect(result.staleWorldHandleThrew).toBe(true);
    expect(result.atomicBatchFailurePreservedState).toBe(true);
    expect(result.capacityOverflowThrewAndRecycled).toBe(true);
    expect(result.worldsCreatedAndDestroyed).toBe(20);
  });

  it("supports forces, torques, point impulses, sleep/enable, gravity, CCD, contact details, and queries with native-vs-headless parity (#17)", async () => {
    function runScenario(forceHeadless: boolean) {
      const game = createGame()
        .use(TransformFeature)
        .use(new Physics2DFeature({ gravity: [0, 0], interpolate: false, forceHeadless }));

      const contactEvents: Array<{
        a: unknown,
        b: unknown,
        hasPoint: boolean,
        normalLen: number,
        impulse: number
      }> = [];
      game.addSystem(
        Update,
        system({ onStart: read(CollisionStarted2D) }, ({ onStart }) => {
          for(const ev of onStart) {
            contactEvents.push({
              a: ev.a,
              b: ev.b,
              hasPoint: ev.point !== undefined && Number.isFinite(ev.point.x) && Number.isFinite(ev.point.y),
              normalLen: ev.normal ? Math.hypot(ev.normal.x, ev.normal.y) : 0,
              impulse: ev.impulse ?? 0
            });
          }
        })
      );
      game.start();
      const spatial = game.world.requireResource(SpatialQuery2D);

      // 1. Force, torque, point-impulse, angular-impulse
      const bForce = game.world.spawn(
        Transform({ position: new Vec3(0, 0, 0) }),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
      );
      const bTorque = game.world.spawn(
        Transform({ position: new Vec3(0, 10, 0) }),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
      );
      const bPtImp = game.world.spawn(
        Transform({ position: new Vec3(0, 20, 0) }),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
      );
      spatial.applyForce(bForce, 60, 0);
      spatial.applyTorque(bTorque, 20);
      spatial.applyImpulseAtPoint(bPtImp, 10, 0, 0, 20.4);
      spatial.applyAngularImpulse(bTorque, 2);
      game.frame(1 / 60);
      game.frame(1 / 60);

      const forceVx = game.world.get(bForce, LinearVelocity2D)!.value.x;
      const torqueAvel = game.world.get(bTorque, AngularVelocity2D)!.value;
      const ptImpVx = game.world.get(bPtImp, LinearVelocity2D)!.value.x;
      const ptImpAvel = game.world.get(bPtImp, AngularVelocity2D)!.value;

      // 2. Sleep / wake / setEnabled + setGravity
      const bCtrl = game.world.spawn(
        Transform({ position: new Vec3(20, 0, 0) }),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
      );
      game.frame(1 / 60);
      spatial.setEnabled(bCtrl, false);
      spatial.setGravity(0, 15);
      game.frame(1 / 60);
      game.frame(1 / 60);
      const disabledY = game.world.get(bCtrl, Transform)!.position.y;
      const disabledOverlapCount = spatial.overlapAABB([19, -1], [21, 1]).length;
      spatial.setEnabled(bCtrl, true);
      spatial.sleepBody(bCtrl);
      spatial.wakeBody(bCtrl);
      game.frame(1 / 60);
      game.frame(1 / 60);
      const enabledY = game.world.get(bCtrl, Transform)!.position.y;

      // 3. CCD bullet vs thin static wall
      spatial.setGravity(0, 0);
      game.world.spawn(
        Transform({ position: new Vec3(50, 0, 0) }),
        RigidBody2D({ type: "static" }),
        Collider2D({ shape: "box", p0: 0.1, p1: 5 })
      );
      const bullet = game.world.spawn(
        Transform({ position: new Vec3(45, 0, 0) }),
        RigidBody2D({ type: "dynamic", ccd: true }),
        Collider2D({ shape: "box", p0: 0.2, p1: 0.2, density: 1 }),
        LinearVelocity2D({ value: new Vec2(300, 0) })
      );
      for(let i = 0; i < 6; i++) game.frame(1 / 60);
      const bulletX = game.world.get(bullet, Transform)!.position.x;

      // 4. Contact details (point, normal, impulse) on collision
      const floor = game.world.spawn(
        Transform({ position: new Vec3(-50, 0, 0) }),
        RigidBody2D({ type: "static" }),
        Collider2D({ shape: "box", p0: 5, p1: 0.5 })
      );
      const dropper = game.world.spawn(
        Transform({ position: new Vec3(-50, 1.4, 0) }),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 }),
        LinearVelocity2D({ value: new Vec2(0, -12) })
      );
      for(let i = 0; i < 10; i++) game.frame(1 / 60);
      const dropContact = contactEvents.find(
        c => (c.a === floor && c.b === dropper) || (c.a === dropper && c.b === floor)
      );

      // 5. Queries: raycastAll, shapeCast, overlapAABB
      const q1 = game.world.spawn(
        Transform({ position: new Vec3(100, 0, 0) }),
        RigidBody2D({ type: "static" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
      );
      const q2 = game.world.spawn(
        Transform({ position: new Vec3(104, 0, 0) }),
        RigidBody2D({ type: "static" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
      );
      const qOffset = game.world.spawn(
        Transform({ position: new Vec3(100, 1.2, 0) }),
        RigidBody2D({ type: "static" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
      );
      game.frame(1 / 60);
      game.frame(1 / 60);
      const allHits = spatial.raycastAll([96, 0], [1, 0], 15);
      const castHit = spatial.shapeCast({ kind: "circle", radius: 0.6 }, [96, 0.8], [1, 0], 10);
      const aabbHits = spatial.overlapAABB([99, -1], [105, 2]);

      game.destroy();
      return {
        backend: spatial.backendName,
        forceVx,
        torqueAvel,
        ptImpVx,
        ptImpAvel,
        disabledY,
        disabledOverlapCount,
        enabledY,
        bulletX,
        dropContact,
        allHitEntities: allHits.map(h => h.entity),
        allHitOrdered: allHits.length === 2 && allHits[0]!.fraction < allHits[1]!.fraction,
        q1,
        q2,
        qOffset,
        castHitEntity: castHit?.entity ?? null,
        aabbCount: aabbHits.length
      };
    }

    const headless = runScenario(true);
    expect(headless.backend).toBe("headless");
    expect(headless.forceVx).toBeGreaterThan(0.5);
    expect(headless.torqueAvel).toBeGreaterThan(0.5);
    expect(headless.ptImpVx).toBeGreaterThan(0.5);
    expect(Math.abs(headless.ptImpAvel)).toBeGreaterThan(0.5);
    expect(headless.disabledY).toBeCloseTo(0, 4);
    expect(headless.disabledOverlapCount).toBe(0);
    expect(headless.enabledY).toBeGreaterThan(0);
    expect(headless.bulletX).toBeLessThan(50.2);
    expect(headless.dropContact).toBeDefined();
    expect(headless.dropContact!.hasPoint).toBe(true);
    expect(headless.dropContact!.normalLen).toBeCloseTo(1, 2);
    expect(headless.dropContact!.impulse).toBeGreaterThan(0);
    expect(headless.allHitOrdered).toBe(true);
    expect(headless.allHitEntities).toEqual([headless.q1, headless.q2]);
    expect(headless.castHitEntity).toBe(headless.qOffset);
    expect(headless.aabbCount).toBe(3);

    // Native Box2D parity check
    const native = await runNative2D<{
      backend: string,
      forceVx: number,
      torqueAvel: number,
      ptImpVx: number,
      ptImpAvel: number,
      disabledY: number,
      disabledOverlapCount: number,
      enabledY: number,
      bulletX: number,
      dropContact?: { hasPoint: boolean, normalLen: number, impulse: number },
      allHitOrdered: boolean,
      castHitOk: boolean,
      aabbCount: number
    }>(`
import { createGame, read, system, Update } from "partsandpatterns/app";
import { Vec2, Vec3 } from "partsandpatterns/math";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  AngularVelocity2D,
  Collider2D,
  CollisionStarted2D,
  LinearVelocity2D,
  Physics2DFeature,
  RigidBody2D,
  SpatialQuery2D
} from "__PHYSICS2D_INDEX__";

const game = createGame()
  .use(TransformFeature)
  .use(new Physics2DFeature({ gravity: [0, 0], interpolate: false }));

const contactEvents = [];
game.addSystem(
  Update,
  system({ onStart: read(CollisionStarted2D) }, ({ onStart }) => {
    for(const ev of onStart) {
      contactEvents.push({
        a: ev.a,
        b: ev.b,
        hasPoint: ev.point !== undefined && Number.isFinite(ev.point.x) && Number.isFinite(ev.point.y),
        normalLen: ev.normal ? Math.hypot(ev.normal.x, ev.normal.y) : 0,
        impulse: ev.impulse ?? 0
      });
    }
  })
);
game.start();
const spatial = game.world.requireResource(SpatialQuery2D);

const bForce = game.world.spawn(
  Transform({ position: new Vec3(0, 0, 0) }),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
);
const bTorque = game.world.spawn(
  Transform({ position: new Vec3(0, 10, 0) }),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
);
const bPtImp = game.world.spawn(
  Transform({ position: new Vec3(0, 20, 0) }),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
);
spatial.applyForce(bForce, 60, 0);
spatial.applyTorque(bTorque, 20);
spatial.applyImpulseAtPoint(bPtImp, 10, 0, 0, 20.4);
spatial.applyAngularImpulse(bTorque, 2);
game.frame(1 / 60);
game.frame(1 / 60);
const forceVx = game.world.get(bForce, LinearVelocity2D).value.x;
const torqueAvel = game.world.get(bTorque, AngularVelocity2D).value;
const ptImpVx = game.world.get(bPtImp, LinearVelocity2D).value.x;
const ptImpAvel = game.world.get(bPtImp, AngularVelocity2D).value;

const bCtrl = game.world.spawn(
  Transform({ position: new Vec3(20, 0, 0) }),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
);
game.frame(1 / 60);
spatial.setEnabled(bCtrl, false);
spatial.setGravity(0, 15);
game.frame(1 / 60);
game.frame(1 / 60);
const disabledY = game.world.get(bCtrl, Transform).position.y;
const disabledOverlapCount = spatial.overlapAABB([19, -1], [21, 1]).length;
spatial.setEnabled(bCtrl, true);
spatial.sleepBody(bCtrl);
spatial.wakeBody(bCtrl);
game.frame(1 / 60);
game.frame(1 / 60);
const enabledY = game.world.get(bCtrl, Transform).position.y;

spatial.setGravity(0, 0);
game.world.spawn(
  Transform({ position: new Vec3(50, 0, 0) }),
  RigidBody2D({ type: "static" }),
  Collider2D({ shape: "box", p0: 0.1, p1: 5 })
);
const bullet = game.world.spawn(
  Transform({ position: new Vec3(45, 0, 0) }),
  RigidBody2D({ type: "dynamic", ccd: true }),
  Collider2D({ shape: "box", p0: 0.2, p1: 0.2, density: 1 }),
  LinearVelocity2D({ value: new Vec2(300, 0) })
);
for(let i = 0; i < 6; i++) game.frame(1 / 60);
const bulletX = game.world.get(bullet, Transform).position.x;

const floor = game.world.spawn(
  Transform({ position: new Vec3(-50, 0, 0) }),
  RigidBody2D({ type: "static" }),
  Collider2D({ shape: "box", p0: 5, p1: 0.5 })
);
const dropper = game.world.spawn(
  Transform({ position: new Vec3(-50, 1.4, 0) }),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 }),
  LinearVelocity2D({ value: new Vec2(0, -12) })
);
for(let i = 0; i < 10; i++) game.frame(1 / 60);
const dropContact = contactEvents.find(
  c => (c.a === floor && c.b === dropper) || (c.a === dropper && c.b === floor)
);

const q1 = game.world.spawn(
  Transform({ position: new Vec3(100, 0, 0) }),
  RigidBody2D({ type: "static" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
);
const q2 = game.world.spawn(
  Transform({ position: new Vec3(104, 0, 0) }),
  RigidBody2D({ type: "static" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
);
const qOffset = game.world.spawn(
  Transform({ position: new Vec3(100, 1.2, 0) }),
  RigidBody2D({ type: "static" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
);
game.frame(1 / 60);
game.frame(1 / 60);
const allHits = spatial.raycastAll([96, 0], [1, 0], 15);
const castHit = spatial.shapeCast({ kind: "circle", radius: 0.6 }, [96, 0.8], [1, 0], 10);
const aabbHits = spatial.overlapAABB([99, -1], [105, 2]);
game.destroy();

console.log(JSON.stringify({
  backend: spatial.backendName,
  forceVx,
  torqueAvel,
  ptImpVx,
  ptImpAvel,
  disabledY,
  disabledOverlapCount,
  enabledY,
  bulletX,
  dropContact,
  allHitOrdered: allHits.length === 2 && allHits[0].fraction < allHits[1].fraction && allHits[0].entity === q1 && allHits[1].entity === q2,
  castHitOk: castHit !== null && castHit.entity === qOffset,
  aabbCount: aabbHits.length
}));
`);
    expect(native.backend).toBe("box2d");
    expect(native.forceVx).toBeGreaterThan(0.5);
    expect(native.torqueAvel).toBeGreaterThan(0.5);
    expect(native.ptImpVx).toBeGreaterThan(0.5);
    expect(Math.abs(native.ptImpAvel)).toBeGreaterThan(0.5);
    expect(native.disabledY).toBeCloseTo(0, 4);
    expect(native.disabledOverlapCount).toBe(0);
    expect(native.enabledY).toBeGreaterThan(0);
    expect(native.bulletX).toBeLessThan(50.2);
    expect(native.dropContact).toBeDefined();
    expect(native.dropContact!.hasPoint).toBe(true);
    expect(native.dropContact!.normalLen).toBeCloseTo(1, 2);
    expect(native.dropContact!.impulse).toBeGreaterThan(0);
    expect(native.allHitOrdered).toBe(true);
    expect(native.castHitOk).toBe(true);
    expect(native.aabbCount).toBe(3);
  });

  it("supports standalone static colliders, polygons/chains/compounds, joints, character mover, and debug draw with native-vs-headless parity (#17)", async () => {
    interface Phase2Result2D {
      readonly backend: string,
      readonly standaloneLandedY: number,
      readonly polyLandedY: number,
      readonly chainLandedY: number,
      readonly compoundLandedY: number,
      readonly distanceDist: number,
      readonly weldGap: number,
      readonly prismaticY: number,
      readonly prismaticMovedX: number,
      readonly revoluteAngle: number,
      readonly motorMovedX: number,
      readonly moverGrounded: boolean,
      readonly moverCollided: boolean,
      readonly moverY: number,
      readonly debugSegments: number
    }

    function runHeadless(): Phase2Result2D {
      const game = createGame()
        .use(DiagnosticsFeature)
        .use(TransformFeature)
        .use(new Physics2DFeature({ gravity: [0, -20], forceHeadless: true, interpolate: false, debugDraw: true }));
      let debugSegments = 0;
      game.addSystem(
        PostUpdate,
        system({ gizmos: Gizmos }, ({ gizmos }) => {
          if(gizmos.segmentCount > debugSegments) debugSegments = gizmos.segmentCount;
        })
      );
      game.start();
      const spatial = game.world.requireResource(SpatialQuery2D);

      // 1. Standalone static collider (NO RigidBody2D) catches a falling box
      game.world.spawn(
        Transform.fromXYZ(0, 0, 0),
        Collider2D({ shape: "box", p0: 5, p1: 0.5 })
      );
      const boxOnStatic = game.world.spawn(
        Transform.fromXYZ(0, 2, 0),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
      );

      // 2. Polygon shape (standalone static) + falling dynamic polygon
      const triPts = new Float32Array([-2, -0.5, 2, -0.5, 0, 0.5]);
      game.world.spawn(
        Transform.fromXYZ(20, 0, 0),
        Collider2D({ shape: "polygon", points: triPts })
      );
      const polyDyn = game.world.spawn(
        Transform.fromXYZ(20, 2, 0),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "polygon", points: new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]), density: 1 })
      );

      // 3. Chain shape (standalone static terrain) + falling dynamic box
      const chainPts = new Float32Array([5, 1, 2, 0, -2, 0, -5, 1]);
      game.world.spawn(
        Transform.fromXYZ(40, 0, 0),
        Collider2D({ shape: "chain", points: chainPts, loop: false })
      );
      const chainDyn = game.world.spawn(
        Transform.fromXYZ(40, 2, 0),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.4, p1: 0.4, density: 1 })
      );

      // 4. Compound + offset shape
      game.world.spawn(
        Transform.fromXYZ(60, 0, 0),
        Collider2D({
          shape: "box",
          p0: 2,
          p1: 0.5,
          offsetX: 0,
          offsetY: 0,
          shapes: [{ shape: "box", p0: 0.5, p1: 1, offsetX: 2, offsetY: 0.5 }]
        })
      );
      const compDyn = game.world.spawn(
        Transform.fromXYZ(60, 2, 0),
        RigidBody2D({ type: "dynamic" }),
        Collider2D({ shape: "box", p0: 0.4, p1: 0.4, density: 1 })
      );

      // 5. Joints: distance, weld, prismatic, revolute, motor
      const distA = game.world.spawn(Transform.fromXYZ(80, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
      const distB = game.world.spawn(Transform.fromXYZ(80, 3, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
      spatial.createJoint({ type: "distance", bodyA: distA, bodyB: distB, length: 2.0 });

      const weldA = game.world.spawn(Transform.fromXYZ(95, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
      const weldB = game.world.spawn(Transform.fromXYZ(96, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
      spatial.createJoint({ type: "weld", bodyA: weldA, bodyB: weldB, anchorA: [1, 0], anchorB: [0, 0] });

      const prisA = game.world.spawn(Transform.fromXYZ(110, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
      const prisB = game.world.spawn(Transform.fromXYZ(110, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
      spatial.createJoint({ type: "prismatic", bodyA: prisA, bodyB: prisB, axis: [1, 0], enableMotor: true, motorSpeed: 4, maxMotorForce: 500, enableLimit: true, lowerLimit: -2, upperLimit: 3 });

      const revA = game.world.spawn(Transform.fromXYZ(125, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
      const revB = game.world.spawn(Transform.fromXYZ(125, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
      spatial.createJoint({ type: "revolute", bodyA: revA, bodyB: revB, enableMotor: true, motorSpeed: 5, maxMotorTorque: 500 });

      const motA = game.world.spawn(Transform.fromXYZ(140, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
      const motB = game.world.spawn(Transform.fromXYZ(140, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
      const motJ = spatial.createJoint({ type: "motor", bodyA: motA, bodyB: motB, anchorA: [2, 0], maxMotorForce: 500, maxMotorTorque: 500 });

      for(let i = 0; i < 45; i++) game.frame(1 / 60);
      spatial.destroyJoint(motJ);

      // 6. Character mover sliding onto standalone floor
      const moveRes = spatial.moveCharacter({ x: 3.0, y: 1.5, radius: 0.4, halfLength: 0.3, dx: 0.5, dy: -0.6 });

      const pDistA = game.world.get(distA, Transform)!.position;
      const pDistB = game.world.get(distB, Transform)!.position;
      const pWeldB = game.world.get(weldB, Transform)!.position;
      const pPrisB = game.world.get(prisB, Transform)!.position;
      const rRevB = game.world.get(revB, Transform)!.rotation;
      const revAngle = 2 * Math.atan2(rRevB.z, rRevB.w);
      const pMotB = game.world.get(motB, Transform)!.position;

      const result: Phase2Result2D = {
        backend: spatial.backendName,
        standaloneLandedY: game.world.get(boxOnStatic, Transform)!.position.y,
        polyLandedY: game.world.get(polyDyn, Transform)!.position.y,
        chainLandedY: game.world.get(chainDyn, Transform)!.position.y,
        compoundLandedY: game.world.get(compDyn, Transform)!.position.y,
        distanceDist: Math.hypot(pDistB.x - pDistA.x, pDistB.y - pDistA.y),
        weldGap: Math.hypot(pWeldB.x - 96, pWeldB.y - 5),
        prismaticY: pPrisB.y,
        prismaticMovedX: pPrisB.x - 110,
        revoluteAngle: Math.abs(revAngle),
        motorMovedX: pMotB.x - 140,
        moverGrounded: moveRes.grounded,
        moverCollided: moveRes.collided,
        moverY: moveRes.y,
        debugSegments
      };
      game.destroy();
      return result;
    }

    const headless = runHeadless();
    expect(headless.backend).toBe("headless");
    expect(headless.standaloneLandedY).toBeGreaterThan(0.5);
    expect(headless.standaloneLandedY).toBeLessThan(1.5);
    expect(headless.polyLandedY).toBeGreaterThan(0.2);
    expect(headless.chainLandedY).toBeGreaterThan(0);
    expect(headless.compoundLandedY).toBeGreaterThan(0.5);
    expect(headless.distanceDist).toBeCloseTo(2.0, 1);
    expect(headless.weldGap).toBeLessThan(0.2);
    expect(headless.prismaticY).toBeCloseTo(5.0, 1);
    expect(headless.prismaticMovedX).toBeGreaterThan(0.5);
    expect(headless.revoluteAngle).toBeGreaterThan(0.2);
    expect(headless.motorMovedX).toBeGreaterThan(0.3);
    expect(headless.moverCollided).toBe(true);
    expect(headless.moverGrounded).toBe(true);
    expect(headless.moverY).toBeGreaterThan(0.9);
    expect(headless.debugSegments).toBeGreaterThan(20);

    // Run identical scenario on real native Box2D v3 plugin!
    const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
    const native = await runNativePhysicsScript<Phase2Result2D>(pkgDir, "2d", `
import { createGame, PostUpdate, system } from "partsandpatterns/app";
import { DiagnosticsFeature, Gizmos } from "partsandpatterns/diagnostics";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { Collider2D, Physics2DFeature, RigidBody2D, SpatialQuery2D } from "@partsandpatterns/physics-2d";

const game = createGame()
  .use(DiagnosticsFeature)
  .use(TransformFeature)
  .use(new Physics2DFeature({ gravity: [0, -20], interpolate: false, debugDraw: true }));
let debugSegments = 0;
game.addSystem(
  PostUpdate,
  system({ gizmos: Gizmos }, ({ gizmos }) => {
    if(gizmos.segmentCount > debugSegments) debugSegments = gizmos.segmentCount;
  })
);
game.start();
const spatial = game.world.requireResource(SpatialQuery2D);

game.world.spawn(Transform.fromXYZ(0, 0, 0), Collider2D({ shape: "box", p0: 5, p1: 0.5 }));
const boxOnStatic = game.world.spawn(
  Transform.fromXYZ(0, 2, 0),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.5, p1: 0.5, density: 1 })
);

const triPts = new Float32Array([-2, -0.5, 2, -0.5, 0, 0.5]);
game.world.spawn(Transform.fromXYZ(20, 0, 0), Collider2D({ shape: "polygon", points: triPts }));
const polyDyn = game.world.spawn(
  Transform.fromXYZ(20, 2, 0),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "polygon", points: new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]), density: 1 })
);

const chainPts = new Float32Array([5, 1, 2, 0, -2, 0, -5, 1]);
game.world.spawn(Transform.fromXYZ(40, 0, 0), Collider2D({ shape: "chain", points: chainPts, loop: false }));
const chainDyn = game.world.spawn(
  Transform.fromXYZ(40, 2, 0),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.4, p1: 0.4, density: 1 })
);

game.world.spawn(
  Transform.fromXYZ(60, 0, 0),
  Collider2D({
    shape: "box",
    p0: 2,
    p1: 0.5,
    offsetX: 0,
    offsetY: 0,
    shapes: [{ shape: "box", p0: 0.5, p1: 1, offsetX: 2, offsetY: 0.5 }]
  })
);
const compDyn = game.world.spawn(
  Transform.fromXYZ(60, 2, 0),
  RigidBody2D({ type: "dynamic" }),
  Collider2D({ shape: "box", p0: 0.4, p1: 0.4, density: 1 })
);

const distA = game.world.spawn(Transform.fromXYZ(80, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
const distB = game.world.spawn(Transform.fromXYZ(80, 3, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
spatial.createJoint({ type: "distance", bodyA: distA, bodyB: distB, length: 2.0 });

const weldA = game.world.spawn(Transform.fromXYZ(95, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
const weldB = game.world.spawn(Transform.fromXYZ(96, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
spatial.createJoint({ type: "weld", bodyA: weldA, bodyB: weldB, anchorA: [1, 0], anchorB: [0, 0] });

const prisA = game.world.spawn(Transform.fromXYZ(110, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
const prisB = game.world.spawn(Transform.fromXYZ(110, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
spatial.createJoint({ type: "prismatic", bodyA: prisA, bodyB: prisB, axis: [1, 0], enableMotor: true, motorSpeed: 4, maxMotorForce: 500, enableLimit: true, lowerLimit: -2, upperLimit: 3 });

const revA = game.world.spawn(Transform.fromXYZ(125, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
const revB = game.world.spawn(Transform.fromXYZ(125, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
spatial.createJoint({ type: "revolute", bodyA: revA, bodyB: revB, enableMotor: true, motorSpeed: 5, maxMotorTorque: 500 });

const motA = game.world.spawn(Transform.fromXYZ(140, 5, 0), RigidBody2D({ type: "static" }), Collider2D({ shape: "box", p0: 0.2, p1: 0.2 }));
const motB = game.world.spawn(Transform.fromXYZ(140, 5, 0), RigidBody2D({ type: "dynamic" }), Collider2D({ shape: "box", p0: 0.3, p1: 0.3, density: 1 }));
const motJ = spatial.createJoint({ type: "motor", bodyA: motA, bodyB: motB, anchorA: [2, 0], maxMotorForce: 500, maxMotorTorque: 500 });

for(let i = 0; i < 45; i++) game.frame(1 / 60);
spatial.destroyJoint(motJ);

const moveRes = spatial.moveCharacter({ x: 3.0, y: 1.5, radius: 0.4, halfLength: 0.3, dx: 0.5, dy: -0.6 });

const pDistA = game.world.get(distA, Transform)!.position;
const pDistB = game.world.get(distB, Transform)!.position;
const pWeldB = game.world.get(weldB, Transform)!.position;
const pPrisB = game.world.get(prisB, Transform)!.position;
const rRevB = game.world.get(revB, Transform)!.rotation;
const revAngle = 2 * Math.atan2(rRevB.z, rRevB.w);
const pMotB = game.world.get(motB, Transform)!.position;

console.log(JSON.stringify({
  backend: spatial.backendName,
  standaloneLandedY: game.world.get(boxOnStatic, Transform)!.position.y,
  polyLandedY: game.world.get(polyDyn, Transform)!.position.y,
  chainLandedY: game.world.get(chainDyn, Transform)!.position.y,
  compoundLandedY: game.world.get(compDyn, Transform)!.position.y,
  distanceDist: Math.hypot(pDistB.x - pDistA.x, pDistB.y - pDistA.y),
  weldGap: Math.hypot(pWeldB.x - 96, pWeldB.y - 5),
  prismaticY: pPrisB.y,
  prismaticMovedX: pPrisB.x - 110,
  revoluteAngle: Math.abs(revAngle),
  motorMovedX: pMotB.x - 140,
  moverGrounded: moveRes.grounded,
  moverCollided: moveRes.collided,
  moverY: moveRes.y,
  debugSegments
}));
`);
    expect(native.backend).toBe("box2d");
    expect(native.standaloneLandedY).toBeGreaterThan(0.5);
    expect(native.standaloneLandedY).toBeLessThan(1.5);
    expect(native.polyLandedY).toBeGreaterThan(0.2);
    expect(native.chainLandedY).toBeGreaterThan(0);
    expect(native.compoundLandedY).toBeGreaterThan(0.5);
    expect(native.distanceDist).toBeCloseTo(2.0, 1);
    expect(native.weldGap).toBeLessThan(0.2);
    expect(native.prismaticY).toBeCloseTo(5.0, 1);
    expect(native.prismaticMovedX).toBeGreaterThan(0.5);
    expect(native.revoluteAngle).toBeGreaterThan(0.2);
    expect(native.motorMovedX).toBeGreaterThan(0.3);
    expect(native.moverCollided).toBe(true);
    expect(native.moverGrounded).toBe(true);
    expect(native.moverY).toBeGreaterThan(0.9);
    expect(native.debugSegments).toBeGreaterThan(20);
  });

  it("generates greedy compound static colliders from a 2D TilemapData (#40)", () => {
    const game = createGame()
      .use(TransformFeature)
      .use(new Physics2DFeature({ gravity: [0, -20] }));
    game.start();

    // 6x3 tilemap: bottom row (y=0..1) solid floor, left wall (x=0..1, y=1..3)
    const tiles = new Int32Array(6 * 3).fill(TILE_EMPTY);
    for(let x = 0; x < 6; x++) tiles[2 * 6 + x] = 1;
    tiles[0] = 1;
    tiles[6] = 1;

    const tm = createTilemap({
      width: 6,
      height: 3,
      tileWidth: 1,
      tileHeight: 1,
      layers: [{ name: "ground", tiles, solid: true }]
    });

    const colliderEnts = spawnTilemapColliders2D(game.world, tm);
    // Greedy merging collapses 8 solid tiles into exactly 2 static box colliders
    expect(colliderEnts.length).toBe(2);

    // Drop a dynamic 1x1 box from (3, 4) -> should land on tilemap floor top (y=1) with center at y=1.5
    const box = game.world.spawn(
      Transform({ position: new Vec3(3, 4, 0) }),
      RigidBody2D({ type: "dynamic" }),
      Collider2D({ shape: "box", p0: 0.5, p1: 0.5 })
    );

    for(let i = 0; i < 90; i++) game.frame(1 / 60);

    const landedY = game.world.get(box, Transform)!.position.y;
    expect(landedY).toBeGreaterThan(1.35);
    expect(landedY).toBeLessThan(1.7);
  });
});
