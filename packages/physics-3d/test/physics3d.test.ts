import { describe, expect, it } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createGame, FixedUpdate, PostUpdate, read, Startup, system, Update } from "partsandpatterns/app";
import { changed, Commands, mut, query, type Entity } from "partsandpatterns/ecs";
import { DiagnosticsFeature, Gizmos } from "partsandpatterns/diagnostics";
import { Quat, Vec3 } from "partsandpatterns/math";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { runNativePhysicsScript } from "../../physics-shared/test/native-runner.ts";
import {
  AngularVelocity3D,
  Collider3D,
  CollisionEnded3D,
  CollisionLayers3D,
  CollisionStarted3D,
  Friction3D,
  LinearVelocity3D,
  Physics3DFeature,
  RigidBody3D,
  Sensor3D,
  SensorEntered3D,
  SensorExited3D,
  SpatialQuery3D
} from "../src/index.ts";

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));

function runNative3D<T>(script: string): Promise<T> {
  return runNativePhysicsScript<T>(pkgDir, "3d", script);
}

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
    game.destroy();
  });

  it("applies FixedUpdate edits, preserves kinematic poses with interpolate: true, skips static/settled writebacks, and simulates 3D rotation, damping, and friction headlessly", () => {
    let dyn!: Entity;
    let kin!: Entity;
    let stat!: Entity;
    let floor!: Entity;
    let slider!: Entity;
    let settled!: Entity;
    let stepNum = 0;
    let measureWritebacks = false;
    let staticWritebacks = 0;
    let settledWritebacks = 0;

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .use(TransformFeature)
      .use(new Physics3DFeature({ gravity: [0, -10, 0], interpolate: true }))
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        floor = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "box", p0: 20, p1: 0.5, p2: 20 }),
          Friction3D({ value: 0.8 })
        );
        dyn = commands.spawn(
          Transform.fromXYZ(0, 5, 0),
          RigidBody3D({ type: "dynamic", gravityScale: 0, angularDamping: 2 }),
          Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
        );
        kin = commands.spawn(
          Transform.fromXYZ(0, 10, 0),
          RigidBody3D({ type: "kinematic" }),
          Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
        );
        stat = commands.spawn(
          Transform.fromXYZ(15, 5, 0),
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "box", p0: 2, p1: 0.5, p2: 0.5 })
        );
        slider = commands.spawn(
          Transform.fromXYZ(0, 1.0, 0),
          RigidBody3D({ type: "dynamic" }),
          Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 }),
          LinearVelocity3D({ value: [5, 0, 0] }),
          Friction3D({ value: 0.8 })
        );
        settled = commands.spawn(
          Transform.fromXYZ(-10, 1.0, 0),
          RigidBody3D({ type: "dynamic" }),
          Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
        );
      }))
      .addSystem(
        FixedUpdate,
        system(
          {
            q: query({
              tf: mut(Transform),
              vel: mut(LinearVelocity3D),
              avel: mut(AngularVelocity3D)
            })
          },
          ({ q }) => {
            stepNum++;
            for(const { $entity: e, tf, vel, avel } of q) {
              if(e === dyn && stepNum === 1) {
                vel.value.set(6, 0, 0);
                avel.value.set(0, 4, 0);
              }
              if(e === kin) {
                tf.position.x += 0.25;
              }
            }
          }
        )
      )
      .addSystem(
        Update,
        system(
          {
            changedBodies: query({}).where(RigidBody3D, changed(Transform))
          },
          ({ changedBodies }) => {
            if(!measureWritebacks) return;
            for(const { $entity: e } of changedBodies) {
              if(e === floor) staticWritebacks++;
              if(e === settled) settledWritebacks++;
            }
          }
        )
      )
      .start();

    game.frame(1 / 60 + 1 / 120);
    expect(game.world.get(dyn, LinearVelocity3D)!.value.x).toBeCloseTo(6, 3);
    expect(game.world.get(dyn, AngularVelocity3D)!.value.y).toBeLessThan(4);
    expect(game.world.get(dyn, AngularVelocity3D)!.value.y).toBeGreaterThan(3);
    expect(Math.abs(game.world.get(dyn, Transform)!.rotation.y)).toBeGreaterThan(0.01);

    expect(game.world.get(kin, Transform)!.position.x).toBeCloseTo(0.25, 4);
    game.frame(1 / 60);
    expect(game.world.get(kin, Transform)!.position.x).toBeCloseTo(0.5, 4);

    for(let i = 0; i < 60; i++) game.frame(1 / 60);
    expect(game.world.get(slider, LinearVelocity3D)!.value.x).toBeLessThan(4.5);

    measureWritebacks = true;
    const origSlerp = Quat.prototype.slerp;
    let allocatingSlerpCalls = 0;
    Quat.prototype.slerp = function(...args: Parameters<Quat["slerp"]>) {
      allocatingSlerpCalls++;
      return origSlerp.apply(this, args);
    };
    try {
      for(let i = 0; i < 15; i++) game.frame(1 / 60 + 1 / 240);
    } finally {
      Quat.prototype.slerp = origSlerp;
    }
    measureWritebacks = false;
    expect(staticWritebacks).toBe(0);
    expect(settledWritebacks).toBe(0);
    expect(allocatingSlerpCalls).toBe(0);

    const spatial = game.world.requireResource(SpatialQuery3D);
    const statTf = game.world.get(stat, Transform)!;
    const rotY = Quat.fromAxisAngle(new Vec3(0, 1, 0), Math.PI / 2);
    statTf.rotation.set(rotY.x, rotY.y, rotY.z, rotY.w);
    const statLayers = game.world.get(stat, CollisionLayers3D)!;
    statLayers.category = 1 << 3;
    statLayers.mask = 1 << 3;
    game.frame(1 / 60);
    expect(spatial.overlapPoint([15, 5, 1.5], 1 << 3)).toContain(stat);
    expect(spatial.overlapPoint([15, 5, 1.5], 1 << 0)).not.toContain(stat);
    expect(spatial.overlapPoint([16.5, 5, 0], 1 << 3)).not.toContain(stat);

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
      .use(new Physics3DFeature({ gravity: [0, 0, 0], interpolate: false }))
      .addSystem(Startup, system({ commands: Commands, physics: mut(SpatialQuery3D) }, ({ commands, physics }) => {
        visitorFirst = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody3D({ type: "dynamic" }),
          Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
        );
        sensorSecond = commands.spawn(
          Transform.fromXYZ(0, 0, 0),
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "box", p0: 1, p1: 1, p2: 1 }),
          Sensor3D
        );
        boxA = commands.spawn(
          Transform.fromXYZ(10, 0, 0),
          RigidBody3D({ type: "dynamic" }),
          Collider3D({ shape: "box", p0: 0.6, p1: 0.6, p2: 0.6 })
        );
        boxB = commands.spawn(
          Transform.fromXYZ(10.5, 0, 0),
          RigidBody3D({ type: "static" }),
          Collider3D({ shape: "box", p0: 0.6, p1: 0.6, p2: 0.6 })
        );
        spawnedImpulse = commands.spawn(
          Transform.fromXYZ(-20, 0, 0),
          RigidBody3D({ type: "dynamic" }),
          Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
        );
        physics.applyImpulse(spawnedImpulse, 10, 0, 0);
      }))
      .addSystem(
        Update,
        system(
          {
            se: read(SensorEntered3D),
            sx: read(SensorExited3D),
            cb: read(CollisionStarted3D),
            ce: read(CollisionEnded3D)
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
    expect(game.world.get(spawnedImpulse, LinearVelocity3D)!.value.x).toBeGreaterThan(1);

    const spatial = game.world.requireResource(SpatialQuery3D);
    expect(spatial.overlapPoint([0, 0, 0])).not.toContain(sensorSecond);
    expect(spatial.overlapPoint([0, 0, 0], 0xffffffff, true)).toContain(sensorSecond);

    expect(spatial.raycast([-5, 0, 0], [0, 0, 0], 10)).toBeNull();
    expect(spatial.raycast([-5, 0, 0], [1, 0, 0], 0)).toBeNull();
    expect(spatial.raycast([-5, 0, 0], [1, 0, 0], -5)).toBeNull();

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

  it("loads and runs real Box3D native plugin with parity, batched FFI, moveEvents streaming, O(1) handles, overflow, and lifecycle safety", async () => {
    const result = await runNative3D<{
      backend: string,
      sphereY: number,
      contacts: number,
      rayHit: boolean,
      sameFrameSpawnImpulseMoved: boolean,
      kinematicXAfterTwoSteps: number,
      maskWithoutBit0RayHit: boolean,
      maskWithoutBit0OverlapHit: boolean,
      sensorSkippedByDefaultRay: boolean,
      sensorIncludedWhenRequestedRay: boolean,
      sensorSkippedByDefaultOverlap: boolean,
      sensorIncludedWhenRequestedOverlap: boolean,
      nonUnitRayHit: boolean,
      nonUnitRayMissedShort: boolean,
      zeroDirRayNull: boolean,
      zeroDistRayNull: boolean,
      negDistRayNull: boolean,
      postSpawnMutationsSynced: boolean,
      teleportWokeBody: boolean,
      unnormalizedQuatFinite: boolean,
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
  Collider3D,
  CollisionEnded3D,
  CollisionLayers3D,
  CollisionStarted3D,
  LinearVelocity3D,
  Physics3DFeature,
  RigidBody3D,
  Sensor3D,
  SensorExited3D,
  SpatialQuery3D
} from "__PHYSICS3D_INDEX__";
import { NativeBox3DBackend } from "__PHYSICS3D_BACKEND__";

const addons = getNativeHostGlobal().addons;
const rawInvoke = addons.invoke.bind(addons);
let ffiCounter = 0;
addons.invoke = function(name, op, inBuf, outBuf) {
  ffiCounter++;
  return rawInvoke(name, op, inBuf, outBuf);
};

let sphere, floor, kin, maskedBox, sensorBox, visitorBox, despawnBoxA, despawnBoxB, spawnImpBox;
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
  .use(new Physics3DFeature({ gravity: [0, -9.81, 0], interpolate: true }))
  .addSystem(Startup, system({ commands: Commands, physics: mut(SpatialQuery3D) }, ({ commands, physics }) => {
    floor = commands.spawn(
      Transform.fromXYZ(0, 0, 0),
      RigidBody3D({ type: "static" }),
      Collider3D({ shape: "box", p0: 10, p1: 0.5, p2: 10 })
    );
    staticTrack.add(floor);
    sphere = commands.spawn(
      Transform.fromXYZ(0, 3, 0),
      RigidBody3D({ type: "dynamic" }),
      Collider3D({ shape: "sphere", p0: 0.5 })
    );
    kin = commands.spawn(
      Transform.fromXYZ(20, 0, 0),
      RigidBody3D({ type: "kinematic" }),
      Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
    );
    maskedBox = commands.spawn(
      Transform.fromXYZ(-20, 0, 0),
      RigidBody3D({ type: "static" }),
      Collider3D({ shape: "box", p0: 1, p1: 1, p2: 1 }),
      CollisionLayers3D({ category: 1 << 2, mask: 1 << 2 })
    );
    staticTrack.add(maskedBox);
    visitorBox = commands.spawn(
      Transform.fromXYZ(40, 0, 0),
      RigidBody3D({ type: "dynamic", gravityScale: 0 }),
      Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4 })
    );
    sensorBox = commands.spawn(
      Transform.fromXYZ(40, 0, 0),
      RigidBody3D({ type: "static" }),
      Collider3D({ shape: "box", p0: 1.5, p1: 1.5, p2: 1.5 }),
      Sensor3D
    );
    staticTrack.add(sensorBox);
    despawnBoxA = commands.spawn(
      Transform.fromXYZ(60, 0, 0),
      RigidBody3D({ type: "dynamic", gravityScale: 0 }),
      Collider3D({ shape: "box", p0: 0.6, p1: 0.6, p2: 0.6 })
    );
    despawnBoxB = commands.spawn(
      Transform.fromXYZ(60.5, 0, 0),
      RigidBody3D({ type: "static" }),
      Collider3D({ shape: "box", p0: 0.6, p1: 0.6, p2: 0.6 })
    );
    spawnImpBox = commands.spawn(
      Transform.fromXYZ(-40, 10, 0),
      RigidBody3D({ type: "dynamic", gravityScale: 0 }),
      Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
    );
    physics.applyImpulse(spawnImpBox, 8, 0, 0);
  }))
  .addSystem(FixedUpdate, system({
    q: query({ tf: mut(Transform), vel: mut(LinearVelocity3D) })
  }, ({ q }) => {
    fixedSteps++;
    for(const { $entity: e, tf } of q) {
      if(e === kin && fixedSteps <= 2) {
        tf.position.x += 0.5;
      }
    }
  }))
  .addSystem(Update, system({
    cb: read(CollisionStarted3D),
    ce: read(CollisionEnded3D),
    sx: read(SensorExited3D),
    changedBodies: query({}).where(RigidBody3D, changed(Transform))
  }, ({ cb, ce, sx, changedBodies }) => {
    for(const _ev of cb) contacts++;
    for(const ev of ce) contactEnds.push(ev);
    for(const ev of sx) sensorExits.push(ev);
    if(measureWritebacks) {
      for(const { $entity: e } of changedBodies) {
        if(staticTrack.has(e)) staticWritebacks++;
        if(e === sphere) sleepingWritebacks++;
      }
    }
  }))
  .start();

ffiCounter = 0;
game.frame(1 / 60 + 1 / 120);
const spawnStepFfiCalls = ffiCounter;
const sameFrameSpawnImpulseMoved = game.world.get(spawnImpBox, LinearVelocity3D).value.x > 1.0;

ffiCounter = 0;
game.frame(1 / 60);
const steadyStepFfiCalls = ffiCounter;
const kinematicXAfterTwoSteps = game.world.get(kin, Transform).position.x;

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

for(let i = 0; i < 180; i++) game.frame(1 / 60);
game.frame(1 / 60 + 1 / 120);
game.frame(1 / 60);
const sphereRec = game.world.requireResource(SpatialQuery3D).entityToBody.get(sphere);
const sleepingSettledSnappedExact =
  Math.abs(game.world.get(sphere, Transform).position.y - sphereRec.currY) < 1e-5;

measureWritebacks = true;
for(let i = 0; i < 20; i++) game.frame(1 / 60);
measureWritebacks = false;

const spatial = game.world.requireResource(SpatialQuery3D);
const hit = spatial.raycast([0, 5, 0], [0, -1, 0], 10);
const sphereY = game.world.get(sphere, Transform).position.y;

const maskRay = spatial.raycast([-25, 0, 0], [1, 0, 0], 10, 1 << 2);
const maskOverlap = spatial.overlapPoint([-20, 0, 0], 1 << 2);

const raySkipSensor = spatial.raycast([35, 0, 0], [1, 0, 0], 10);
const rayHitSensor = spatial.raycast([35, 0, 0], [1, 0, 0], 10, 0xffffffff, true);
const overlapSkipSensor = spatial.overlapPoint([40, 0, 0]);
const overlapHitSensor = spatial.overlapPoint([40, 0, 0], 0xffffffff, true);

const nonUnitHit = spatial.raycast([-25, 0, 0], [10, 0, 0], 5, 1 << 2);
const nonUnitMiss = spatial.raycast([-25, 0, 0], [10, 0, 0], 2, 1 << 2);
const zeroDirRayNull = spatial.raycast([-25, 0, 0], [0, 0, 0], 5) === null;
const zeroDistRayNull = spatial.raycast([-25, 0, 0], [1, 0, 0], 0) === null;
const negDistRayNull = spatial.raycast([-25, 0, 0], [1, 0, 0], -5) === null;

const mbCol = game.world.get(maskedBox, Collider3D);
mbCol.p0 = 3;
const mbLayers = game.world.get(maskedBox, CollisionLayers3D);
mbLayers.category = 1 << 4;
mbLayers.mask = 1 << 4;
game.frame(1 / 60);
const postSpawnMutationsSynced =
  spatial.overlapPoint([-17.5, 0, 0], 1 << 4).includes(maskedBox) &&
  !spatial.overlapPoint([-17.5, 0, 0], 1 << 2).includes(maskedBox);

spatial.teleport(sphere, 0, 4, 0);
for(let i = 0; i < 15; i++) game.frame(1 / 60);
const teleportWokeBody = game.world.get(sphere, Transform).position.y < 3.8;

game.destroy();
game.destroy();

let worldsCreatedAndDestroyed = 0;
for(let i = 0; i < 20; i++) {
  const g = createGame({ mode: "release" })
    .use(TransformFeature)
    .use(new Physics3DFeature({ gravity: [0, -9.81, 0], interpolate: false }))
    .start();
  g.frame(1 / 60);
  g.destroy();
  worldsCreatedAndDestroyed++;
}

const smallBackend = new NativeBox3DBackend(addons, 0, 0, 0, 64);
const hQuat = smallBackend.createBody({
  entity: 9999,
  type: "dynamic",
  px: 100,
  py: 0,
  pz: 0,
  qx: 0,
  qy: 5,
  qz: 0,
  qw: 5,
  vx: 0,
  vy: 0,
  vz: 0,
  avx: 0,
  avy: 0,
  avz: 0,
  lockRotation: false,
  linearDamping: 0,
  angularDamping: 0,
  gravityScale: 1,
  shapeKind: "box",
  p0: 0.5,
  p1: 0.5,
  p2: 0.5,
  friction: 0.5,
  restitution: 0,
  density: 1,
  isSensor: false,
  categoryBits: 0xffffffff,
  maskBits: 0xffffffff
});
smallBackend.setBodyState(hQuat, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
smallBackend.destroyBody(hQuat);

for(let i = 0; i < 80; i++) {
  smallBackend.queueCreateBody({
    entity: (i + 1),
    type: "static",
    px: 0,
    py: 0,
    pz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
    avx: 0,
    avy: 0,
    avz: 0,
    lockRotation: false,
    linearDamping: 0,
    angularDamping: 0,
    gravityScale: 1,
    shapeKind: "box",
    p0: 1,
    p1: 1,
    p2: 1,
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
const overlap80 = smallBackend.overlapPoint(0, 0, 0, 0xffffffff, false);

const dynBackend = new NativeBox3DBackend(addons, 0, -9.81, 0, 64);
for(let i = 0; i < 80; i++) {
  dynBackend.queueCreateBody({
    entity: (1000 + i),
    type: "dynamic",
    px: i * 3,
    py: 10,
    pz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 1,
    vy: 0,
    vz: 0,
    avx: 0,
    avy: 0,
    avz: 0,
    lockRotation: false,
    linearDamping: 0,
    angularDamping: 0,
    gravityScale: 1,
    shapeKind: "sphere",
    p0: 0.5,
    p1: 0.5,
    p2: 0.5,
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
const unnormalizedQuatFinite = dynStepRes.bodies.every(b => Number.isFinite(b.qx) && Number.isFinite(b.qw));
const firstHandle = dynStepRes.createdHandles[0];

// Direct commands use the same world ownership checks as the batched path.
let crossWorldRejected = false;
try {
  smallBackend.applyImpulse(firstHandle, 1, 0, 0);
} catch {
  crossWorldRejected = true;
}
if(!crossWorldRejected) throw new Error("Cross-world impulse was accepted");
dynBackend.setBodyState(firstHandle, 0, 10, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0);
dynBackend.updateBody(firstHandle, {
  type: "dynamic", gravityScale: 0, linearDamping: 0, angularDamping: 0,
  fixedRotation: false, lockRotation: false, shapeKind: "box", p0: 0.5, p1: 0.5, p2: 0.5,
  density: 1, friction: 0.5, restitution: 0, isSensor: false,
  categoryBits: 0xffffffff, maskBits: 0xffffffff, recreateShape: true
});
dynBackend.applyImpulse(firstHandle, 1, 0, 0);
const moved = dynBackend.stepAndSync(1 / 60, 4).bodies.find(b => b.handle === firstHandle);
if(!moved || moved.vx <= 0) throw new Error("Direct impulse failed");
dynBackend.destroyBody(firstHandle);
let staleHandleThrew = false;
try {
  dynBackend.setBodyState(firstHandle, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0);
} catch {
  staleHandleThrew = true;
}
const recycledHandle = dynBackend.createBody({
  entity: 9998,
  type: "static",
  px: 0,
  py: -100,
  pz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  vx: 0,
  vy: 0,
  vz: 0,
  avx: 0,
  avy: 0,
  avz: 0,
  lockRotation: false,
  linearDamping: 0,
  angularDamping: 0,
  gravityScale: 1,
  shapeKind: "box",
  p0: 1,
  p1: 1,
  p2: 1,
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

dynBackend.queueCreateBody({
  entity: 8888,
  type: "static",
  px: -500,
  py: -500,
  pz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  vx: 0,
  vy: 0,
  vz: 0,
  avx: 0,
  avy: 0,
  avz: 0,
  lockRotation: false,
  linearDamping: 0,
  angularDamping: 0,
  gravityScale: 1,
  shapeKind: "box",
  p0: 1,
  p1: 1,
  p2: 1,
  friction: 0.5,
  restitution: 0,
  density: 1,
  isSensor: false,
  categoryBits: 0xffffffff,
  maskBits: 0xffffffff
});
dynBackend.queueSetBodyState(firstHandle, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0);
let batchFailed = false;
try {
  dynBackend.stepAndSync(1 / 60, 4);
} catch {
  batchFailed = true;
}
const atomicBatchFailurePreservedState =
  batchFailed && dynBackend.overlapPoint(-500, -500, 0, 0xffffffff, false).length === 0;

const staleWorldBackend = new NativeBox3DBackend(addons, 0, 0, 0, 64);
staleWorldBackend.destroy();
let staleWorldHandleThrew = false;
try {
  staleWorldBackend.stepAndSync(1 / 60, 4);
} catch {
  staleWorldHandleThrew = true;
}

smallBackend.destroy();
dynBackend.destroy();

const capBackend = new NativeBox3DBackend(addons, 0, 0, 0, 64);
const capHandles = [];
for(let i = 0; i < 4096; i++) {
  capBackend.queueCreateBody({
    entity: i + 1,
    type: "static",
    px: i * 5,
    py: 0,
    pz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
    avx: 0,
    avy: 0,
    avz: 0,
    lockRotation: false,
    linearDamping: 0,
    angularDamping: 0,
    gravityScale: 1,
    shapeKind: "box",
    p0: 0.5,
    p1: 0.5,
    p2: 0.5,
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
    px: 0,
    py: 100,
    pz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
    avx: 0,
    avy: 0,
    avz: 0,
    lockRotation: false,
    linearDamping: 0,
    angularDamping: 0,
    gravityScale: 1,
    shapeKind: "box",
    p0: 0.5,
    p1: 0.5,
    p2: 0.5,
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
capBackend.queueDestroyBody(capHandles[0]);
capBackend.queueCreateBody({
  entity: 5001,
  type: "static",
  px: 0,
  py: 100,
  pz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  vx: 0,
  vy: 0,
  vz: 0,
  avx: 0,
  avy: 0,
  avz: 0,
  lockRotation: false,
  linearDamping: 0,
  angularDamping: 0,
  gravityScale: 1,
  shapeKind: "box",
  p0: 0.5,
  p1: 0.5,
  p2: 0.5,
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
  sphereY,
  contacts,
  rayHit: hit !== null && hit.entity === sphere,
  sameFrameSpawnImpulseMoved,
  kinematicXAfterTwoSteps,
  maskWithoutBit0RayHit: maskRay !== null && maskRay.entity === maskedBox,
  maskWithoutBit0OverlapHit: maskOverlap.includes(maskedBox),
  sensorSkippedByDefaultRay: raySkipSensor === null,
  sensorIncludedWhenRequestedRay: rayHitSensor !== null && rayHitSensor.entity === sensorBox,
  sensorSkippedByDefaultOverlap: !overlapSkipSensor.includes(sensorBox),
  sensorIncludedWhenRequestedOverlap: overlapHitSensor.includes(sensorBox),
  nonUnitRayHit: nonUnitHit !== null && nonUnitHit.entity === maskedBox,
  nonUnitRayMissedShort: nonUnitMiss === null,
  zeroDirRayNull,
  zeroDistRayNull,
  negDistRayNull,
  postSpawnMutationsSynced,
  teleportWokeBody,
  unnormalizedQuatFinite,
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

    expect(result.backend).toBe("box3d");
    expect(result.sphereY).toBeGreaterThan(0.85);
    expect(result.sphereY).toBeLessThan(1.3);
    expect(result.contacts).toBeGreaterThan(0);
    expect(result.rayHit).toBe(true);
    expect(result.sameFrameSpawnImpulseMoved).toBe(true);
    expect(result.kinematicXAfterTwoSteps).toBeCloseTo(21.0, 3);
    expect(result.maskWithoutBit0RayHit).toBe(true);
    expect(result.maskWithoutBit0OverlapHit).toBe(true);
    expect(result.sensorSkippedByDefaultRay).toBe(true);
    expect(result.sensorIncludedWhenRequestedRay).toBe(true);
    expect(result.sensorSkippedByDefaultOverlap).toBe(true);
    expect(result.sensorIncludedWhenRequestedOverlap).toBe(true);
    expect(result.nonUnitRayHit).toBe(true);
    expect(result.nonUnitRayMissedShort).toBe(true);
    expect(result.zeroDirRayNull).toBe(true);
    expect(result.zeroDistRayNull).toBe(true);
    expect(result.negDistRayNull).toBe(true);
    expect(result.postSpawnMutationsSynced).toBe(true);
    expect(result.teleportWokeBody).toBe(true);
    expect(result.unnormalizedQuatFinite).toBe(true);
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
        .use(new Physics3DFeature({ gravity: [0, 0, 0], interpolate: false, forceHeadless }));

      const contactEvents: Array<{
        a: unknown,
        b: unknown,
        hasPoint: boolean,
        normalLen: number,
        impulse: number
      }> = [];
      game.addSystem(
        Update,
        system({ onStart: read(CollisionStarted3D) }, ({ onStart }) => {
          for(const ev of onStart) {
            contactEvents.push({
              a: ev.a,
              b: ev.b,
              hasPoint:
                ev.point !== undefined &&
                Number.isFinite(ev.point.x) &&
                Number.isFinite(ev.point.y) &&
                Number.isFinite(ev.point.z),
              normalLen: ev.normal ? Math.hypot(ev.normal.x, ev.normal.y, ev.normal.z) : 0,
              impulse: ev.impulse ?? 0
            });
          }
        })
      );
      game.start();
      const spatial = game.world.requireResource(SpatialQuery3D);

      const bForce = game.world.spawn(
        Transform({ position: new Vec3(0, 0, 0) }),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
      );
      const bTorque = game.world.spawn(
        Transform({ position: new Vec3(0, 10, 0) }),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
      );
      const bPtImp = game.world.spawn(
        Transform({ position: new Vec3(0, 20, 0) }),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
      );
      spatial.applyForce(bForce, 60, 0, 0);
      spatial.applyTorque(bTorque, 0, 20, 0);
      spatial.applyImpulseAtPoint(bPtImp, 10, 0, 0, 0, 20.4, 0);
      spatial.applyAngularImpulse(bTorque, 0, 2, 0);
      game.frame(1 / 60);
      game.frame(1 / 60);

      const forceVx = game.world.get(bForce, LinearVelocity3D)!.value.x;
      const torqueAvy = game.world.get(bTorque, AngularVelocity3D)!.value.y;
      const ptImpVx = game.world.get(bPtImp, LinearVelocity3D)!.value.x;
      const ptImpAvz = game.world.get(bPtImp, AngularVelocity3D)!.value.z;

      const bCtrl = game.world.spawn(
        Transform({ position: new Vec3(20, 0, 0) }),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
      );
      game.frame(1 / 60);
      spatial.setEnabled(bCtrl, false);
      spatial.setGravity(0, 15, 0);
      game.frame(1 / 60);
      game.frame(1 / 60);
      const disabledY = game.world.get(bCtrl, Transform)!.position.y;
      const disabledOverlapCount = spatial.overlapAABB([19, -1, -1], [21, 1, 1]).length;
      spatial.setEnabled(bCtrl, true);
      spatial.sleepBody(bCtrl);
      spatial.wakeBody(bCtrl);
      game.frame(1 / 60);
      game.frame(1 / 60);
      const enabledY = game.world.get(bCtrl, Transform)!.position.y;

      spatial.setGravity(0, 0, 0);
      game.world.spawn(
        Transform({ position: new Vec3(50, 0, 0) }),
        RigidBody3D({ type: "static" }),
        Collider3D({ shape: "box", p0: 0.1, p1: 5, p2: 5 })
      );
      const bullet = game.world.spawn(
        Transform({ position: new Vec3(45, 0, 0) }),
        RigidBody3D({ type: "dynamic", ccd: true }),
        Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2, density: 1 }),
        LinearVelocity3D({ value: new Vec3(300, 0, 0) })
      );
      for(let i = 0; i < 6; i++) game.frame(1 / 60);
      const bulletX = game.world.get(bullet, Transform)!.position.x;

      const floor = game.world.spawn(
        Transform({ position: new Vec3(-50, 0, 0) }),
        RigidBody3D({ type: "static" }),
        Collider3D({ shape: "box", p0: 5, p1: 0.5, p2: 5 })
      );
      const dropper = game.world.spawn(
        Transform({ position: new Vec3(-50, 1.4, 0) }),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 }),
        LinearVelocity3D({ value: new Vec3(0, -12, 0) })
      );
      for(let i = 0; i < 10; i++) game.frame(1 / 60);
      const dropContact = contactEvents.find(
        c => (c.a === floor && c.b === dropper) || (c.a === dropper && c.b === floor)
      );

      const q1 = game.world.spawn(
        Transform({ position: new Vec3(100, 0, 0) }),
        RigidBody3D({ type: "static" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
      );
      const q2 = game.world.spawn(
        Transform({ position: new Vec3(104, 0, 0) }),
        RigidBody3D({ type: "static" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
      );
      const qOffset = game.world.spawn(
        Transform({ position: new Vec3(100, 1.2, 0) }),
        RigidBody3D({ type: "static" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
      );
      game.frame(1 / 60);
      game.frame(1 / 60);
      const allHits = spatial.raycastAll([96, 0, 0], [1, 0, 0], 15);
      const castHit = spatial.shapeCast({ kind: "sphere", radius: 0.6 }, [96, 0.8, 0], [1, 0, 0], 10);
      const aabbHits = spatial.overlapAABB([99, -1, -1], [105, 2, 1]);

      game.destroy();
      return {
        backend: spatial.backendName,
        forceVx,
        torqueAvy,
        ptImpVx,
        ptImpAvz,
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
    expect(headless.torqueAvy).toBeGreaterThan(0.5);
    expect(headless.ptImpVx).toBeGreaterThan(0.5);
    expect(Math.abs(headless.ptImpAvz)).toBeGreaterThan(0.5);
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

    // Native Box3D parity check
    const native = await runNative3D<{
      backend: string,
      forceVx: number,
      torqueAvy: number,
      ptImpVx: number,
      ptImpAvz: number,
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
import { Vec3 } from "partsandpatterns/math";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  AngularVelocity3D,
  Collider3D,
  CollisionStarted3D,
  LinearVelocity3D,
  Physics3DFeature,
  RigidBody3D,
  SpatialQuery3D
} from "__PHYSICS3D_INDEX__";

const game = createGame()
  .use(TransformFeature)
  .use(new Physics3DFeature({ gravity: [0, 0, 0], interpolate: false }));

const contactEvents = [];
game.addSystem(
  Update,
  system({ onStart: read(CollisionStarted3D) }, ({ onStart }) => {
    for(const ev of onStart) {
      contactEvents.push({
        a: ev.a,
        b: ev.b,
        hasPoint:
          ev.point !== undefined &&
          Number.isFinite(ev.point.x) &&
          Number.isFinite(ev.point.y) &&
          Number.isFinite(ev.point.z),
        normalLen: ev.normal ? Math.hypot(ev.normal.x, ev.normal.y, ev.normal.z) : 0,
        impulse: ev.impulse ?? 0
      });
    }
  })
);
game.start();
const spatial = game.world.requireResource(SpatialQuery3D);

const bForce = game.world.spawn(
  Transform({ position: new Vec3(0, 0, 0) }),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
);
const bTorque = game.world.spawn(
  Transform({ position: new Vec3(0, 10, 0) }),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
);
const bPtImp = game.world.spawn(
  Transform({ position: new Vec3(0, 20, 0) }),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
);
spatial.applyForce(bForce, 60, 0, 0);
spatial.applyTorque(bTorque, 0, 20, 0);
spatial.applyImpulseAtPoint(bPtImp, 10, 0, 0, 0, 20.4, 0);
spatial.applyAngularImpulse(bTorque, 0, 2, 0);
game.frame(1 / 60);
game.frame(1 / 60);
const forceVx = game.world.get(bForce, LinearVelocity3D).value.x;
const torqueAvy = game.world.get(bTorque, AngularVelocity3D).value.y;
const ptImpVx = game.world.get(bPtImp, LinearVelocity3D).value.x;
const ptImpAvz = game.world.get(bPtImp, AngularVelocity3D).value.z;

const bCtrl = game.world.spawn(
  Transform({ position: new Vec3(20, 0, 0) }),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
);
game.frame(1 / 60);
spatial.setEnabled(bCtrl, false);
spatial.setGravity(0, 15, 0);
game.frame(1 / 60);
game.frame(1 / 60);
const disabledY = game.world.get(bCtrl, Transform).position.y;
const disabledOverlapCount = spatial.overlapAABB([19, -1, -1], [21, 1, 1]).length;
spatial.setEnabled(bCtrl, true);
spatial.sleepBody(bCtrl);
spatial.wakeBody(bCtrl);
game.frame(1 / 60);
game.frame(1 / 60);
const enabledY = game.world.get(bCtrl, Transform).position.y;

spatial.setGravity(0, 0, 0);
game.world.spawn(
  Transform({ position: new Vec3(50, 0, 0) }),
  RigidBody3D({ type: "static" }),
  Collider3D({ shape: "box", p0: 0.1, p1: 5, p2: 5 })
);
const bullet = game.world.spawn(
  Transform({ position: new Vec3(45, 0, 0) }),
  RigidBody3D({ type: "dynamic", ccd: true }),
  Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2, density: 1 }),
  LinearVelocity3D({ value: new Vec3(300, 0, 0) })
);
for(let i = 0; i < 6; i++) game.frame(1 / 60);
const bulletX = game.world.get(bullet, Transform).position.x;

const floor = game.world.spawn(
  Transform({ position: new Vec3(-50, 0, 0) }),
  RigidBody3D({ type: "static" }),
  Collider3D({ shape: "box", p0: 5, p1: 0.5, p2: 5 })
);
const dropper = game.world.spawn(
  Transform({ position: new Vec3(-50, 1.4, 0) }),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 }),
  LinearVelocity3D({ value: new Vec3(0, -12, 0) })
);
for(let i = 0; i < 10; i++) game.frame(1 / 60);
const dropContact = contactEvents.find(
  c => (c.a === floor && c.b === dropper) || (c.a === dropper && c.b === floor)
);

const q1 = game.world.spawn(
  Transform({ position: new Vec3(100, 0, 0) }),
  RigidBody3D({ type: "static" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
);
const q2 = game.world.spawn(
  Transform({ position: new Vec3(104, 0, 0) }),
  RigidBody3D({ type: "static" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
);
const qOffset = game.world.spawn(
  Transform({ position: new Vec3(100, 1.2, 0) }),
  RigidBody3D({ type: "static" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5 })
);
game.frame(1 / 60);
game.frame(1 / 60);
const allHits = spatial.raycastAll([96, 0, 0], [1, 0, 0], 15);
const castHit = spatial.shapeCast({ kind: "sphere", radius: 0.6 }, [96, 0.8, 0], [1, 0, 0], 10);
const aabbHits = spatial.overlapAABB([99, -1, -1], [105, 2, 1]);
game.destroy();

console.log(JSON.stringify({
  backend: spatial.backendName,
  forceVx,
  torqueAvy,
  ptImpVx,
  ptImpAvz,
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
    expect(native.backend).toBe("box3d");
    expect(native.forceVx).toBeGreaterThan(0.5);
    expect(native.torqueAvy).toBeGreaterThan(0.5);
    expect(native.ptImpVx).toBeGreaterThan(0.5);
    expect(Math.abs(native.ptImpAvz)).toBeGreaterThan(0.5);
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

  it("supports standalone static colliders, convexHull/trimesh/heightfield/compounds, joints, character mover, and debug draw with native-vs-headless parity (#17)", async () => {
    interface Phase2Result3D {
      readonly backend: string,
      readonly standaloneLandedY: number,
      readonly hullLandedY: number,
      readonly trimeshLandedY: number,
      readonly hfLandedY: number,
      readonly compoundLandedY: number,
      readonly distanceDist: number,
      readonly weldGap: number,
      readonly prismaticY: number,
      readonly prismaticMovedX: number,
      readonly revoluteSpin: number,
      readonly motorMovedX: number,
      readonly moverGrounded: boolean,
      readonly moverCollided: boolean,
      readonly moverY: number,
      readonly debugSegments: number
    }

    function runHeadless(): Phase2Result3D {
      const game = createGame()
        .use(DiagnosticsFeature)
        .use(TransformFeature)
        .use(new Physics3DFeature({ gravity: [0, -20, 0], forceHeadless: true, interpolate: false, debugDraw: true }));
      let debugSegments = 0;
      game.addSystem(
        PostUpdate,
        system({ gizmos: Gizmos }, ({ gizmos }) => {
          if(gizmos.segmentCount > debugSegments) debugSegments = gizmos.segmentCount;
        })
      );
      game.start();
      const spatial = game.world.requireResource(SpatialQuery3D);

      // 1. Standalone static collider (NO RigidBody3D) catches a falling box
      game.world.spawn(
        Transform.fromXYZ(0, 0, 0),
        Collider3D({ shape: "box", p0: 5, p1: 0.5, p2: 5 })
      );
      const boxOnStatic = game.world.spawn(
        Transform.fromXYZ(0, 2, 0),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
      );

      // 2. ConvexHull shape (octahedron / pyramid)
      const hullVerts = new Float32Array([-1.5, -0.5, -1.5, 1.5, -0.5, -1.5, 1.5, -0.5, 1.5, -1.5, -0.5, 1.5, -1.5, 0.5, -1.5, 1.5, 0.5, -1.5, 1.5, 0.5, 1.5, -1.5, 0.5, 1.5]);
      game.world.spawn(
        Transform.fromXYZ(20, 0, 0),
        Collider3D({ shape: "convexHull", vertices: hullVerts })
      );
      const hullDyn = game.world.spawn(
        Transform.fromXYZ(20, 2, 0),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
      );

      // 3. TriMesh static floor
      const meshVerts = new Float32Array([-4, 0, -4, 4, 0, -4, 4, 0, 4, -4, 0, 4]);
      const meshIndices = new Uint32Array([0, 2, 1, 0, 3, 2]);
      game.world.spawn(
        Transform.fromXYZ(40, 0, 0),
        Collider3D({ shape: "trimesh", vertices: meshVerts, indices: meshIndices })
      );
      const meshDyn = game.world.spawn(
        Transform.fromXYZ(40, 2, 0),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
      );

      // 4. Heightfield terrain
      const heights = new Float32Array(16);
      heights.fill(0.0);
      game.world.spawn(
        Transform.fromXYZ(60, 0, 0),
        Collider3D({ shape: "heightfield", heights, countX: 4, countZ: 4, p0: 2, p1: 1, p2: 2 })
      );
      const hfDyn = game.world.spawn(
        Transform.fromXYZ(63, 2, 3),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
      );

      // 5. Compound + offset shape
      game.world.spawn(
        Transform.fromXYZ(80, 0, 0),
        Collider3D({
          shape: "box",
          p0: 2,
          p1: 0.5,
          p2: 2,
          shapes: [{ shape: "box", p0: 0.5, p1: 1, p2: 0.5, offsetX: 2, offsetY: 0.5, offsetZ: 0 }]
        })
      );
      const compDyn = game.world.spawn(
        Transform.fromXYZ(80, 2, 0),
        RigidBody3D({ type: "dynamic" }),
        Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
      );

      // 6. Joints: distance, weld, prismatic, revolute, motor
      const distA = game.world.spawn(Transform.fromXYZ(100, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
      const distB = game.world.spawn(Transform.fromXYZ(100, 3, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
      spatial.createJoint({ type: "distance", bodyA: distA, bodyB: distB, length: 2.0 });

      const weldA = game.world.spawn(Transform.fromXYZ(115, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
      const weldB = game.world.spawn(Transform.fromXYZ(116, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
      spatial.createJoint({ type: "weld", bodyA: weldA, bodyB: weldB, anchorA: [1, 0, 0], anchorB: [0, 0, 0] });

      const prisA = game.world.spawn(Transform.fromXYZ(130, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
      const prisB = game.world.spawn(Transform.fromXYZ(130, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
      spatial.createJoint({ type: "prismatic", bodyA: prisA, bodyB: prisB, axis: [1, 0, 0], enableMotor: true, motorSpeed: 4, maxMotorForce: 500, enableLimit: true, lowerLimit: -2, upperLimit: 3 });

      const revA = game.world.spawn(Transform.fromXYZ(145, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
      const revB = game.world.spawn(Transform.fromXYZ(145, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
      spatial.createJoint({ type: "revolute", bodyA: revA, bodyB: revB, axis: [0, 1, 0], enableMotor: true, motorSpeed: 5, maxMotorTorque: 500 });

      const motA = game.world.spawn(Transform.fromXYZ(160, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
      const motB = game.world.spawn(Transform.fromXYZ(160, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
      const motJ = spatial.createJoint({ type: "motor", bodyA: motA, bodyB: motB, anchorA: [4, 0, 0], maxMotorForce: 500, maxMotorTorque: 500 });

      for(let i = 0; i < 45; i++) game.frame(1 / 60);
      spatial.destroyJoint(motJ);

      // 7. Character mover sliding onto standalone floor
      const moveRes = spatial.moveCharacter({ x: 3.0, y: 1.5, z: 0, radius: 0.4, halfLength: 0.3, dx: 0.5, dy: -0.6, dz: 0.2 });

      const pDistA = game.world.get(distA, Transform)!.position;
      const pDistB = game.world.get(distB, Transform)!.position;
      const pWeldB = game.world.get(weldB, Transform)!.position;
      const pPrisB = game.world.get(prisB, Transform)!.position;
      const avRevB = game.world.get(revB, AngularVelocity3D)!.value;
      const pMotB = game.world.get(motB, Transform)!.position;

      const result: Phase2Result3D = {
        backend: spatial.backendName,
        standaloneLandedY: game.world.get(boxOnStatic, Transform)!.position.y,
        hullLandedY: game.world.get(hullDyn, Transform)!.position.y,
        trimeshLandedY: game.world.get(meshDyn, Transform)!.position.y,
        hfLandedY: game.world.get(hfDyn, Transform)!.position.y,
        compoundLandedY: game.world.get(compDyn, Transform)!.position.y,
        distanceDist: Math.hypot(pDistB.x - pDistA.x, pDistB.y - pDistA.y, pDistB.z - pDistA.z),
        weldGap: Math.hypot(pWeldB.x - 116, pWeldB.y - 5, pWeldB.z),
        prismaticY: pPrisB.y,
        prismaticMovedX: pPrisB.x - 130,
        revoluteSpin: Math.hypot(avRevB.x, avRevB.y, avRevB.z),
        motorMovedX: pMotB.x - 160,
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
    expect(headless.hullLandedY).toBeGreaterThan(0.4);
    expect(headless.trimeshLandedY).toBeGreaterThan(0.0);
    expect(headless.hfLandedY).toBeGreaterThan(0.0);
    expect(headless.compoundLandedY).toBeGreaterThan(0.5);
    expect(headless.distanceDist).toBeCloseTo(2.0, 1);
    expect(headless.weldGap).toBeLessThan(0.2);
    expect(headless.prismaticY).toBeCloseTo(5.0, 1);
    expect(headless.prismaticMovedX).toBeGreaterThan(0.5);
    expect(headless.revoluteSpin).toBeGreaterThan(0.5);
    expect(headless.motorMovedX).toBeGreaterThan(0.5);
    expect(headless.moverCollided).toBe(true);
    expect(headless.moverGrounded).toBe(true);
    expect(headless.moverY).toBeGreaterThan(0.9);
    expect(headless.debugSegments).toBeGreaterThan(20);

    // Run identical scenario on real native Box3D plugin!
    const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
    const native = await runNativePhysicsScript<Phase2Result3D>(pkgDir, "3d", `
import { createGame, PostUpdate, system } from "partsandpatterns/app";
import { DiagnosticsFeature, Gizmos } from "partsandpatterns/diagnostics";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { AngularVelocity3D, Collider3D, Physics3DFeature, RigidBody3D, SpatialQuery3D } from "@partsandpatterns/physics-3d";

const game = createGame()
  .use(DiagnosticsFeature)
  .use(TransformFeature)
  .use(new Physics3DFeature({ gravity: [0, -20, 0], interpolate: false, debugDraw: true }));
let debugSegments = 0;
game.addSystem(
  PostUpdate,
  system({ gizmos: Gizmos }, ({ gizmos }) => {
    if(gizmos.segmentCount > debugSegments) debugSegments = gizmos.segmentCount;
  })
);
game.start();
const spatial = game.world.requireResource(SpatialQuery3D);

game.world.spawn(Transform.fromXYZ(0, 0, 0), Collider3D({ shape: "box", p0: 5, p1: 0.5, p2: 5 }));
const boxOnStatic = game.world.spawn(
  Transform.fromXYZ(0, 2, 0),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.5, p1: 0.5, p2: 0.5, density: 1 })
);

const hullVerts = new Float32Array([
  -1.5, -0.5, -1.5, 1.5, -0.5, -1.5, 1.5, -0.5, 1.5, -1.5, -0.5, 1.5,
  -1.5, 0.5, -1.5, 1.5, 0.5, -1.5, 1.5, 0.5, 1.5, -1.5, 0.5, 1.5
]);
game.world.spawn(Transform.fromXYZ(20, 0, 0), Collider3D({ shape: "convexHull", vertices: hullVerts }));
const hullDyn = game.world.spawn(
  Transform.fromXYZ(20, 2, 0),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
);

const meshVerts = new Float32Array([-4, 0, -4, 4, 0, -4, 4, 0, 4, -4, 0, 4]);
const meshIndices = new Uint32Array([0, 2, 1, 0, 3, 2]);
game.world.spawn(Transform.fromXYZ(40, 0, 0), Collider3D({ shape: "trimesh", vertices: meshVerts, indices: meshIndices }));
const meshDyn = game.world.spawn(
  Transform.fromXYZ(40, 2, 0),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
);

const heights = new Float32Array(16);
heights.fill(0.0);
game.world.spawn(Transform.fromXYZ(60, 0, 0), Collider3D({ shape: "heightfield", heights, countX: 4, countZ: 4, p0: 2, p1: 1, p2: 2 }));
const hfDyn = game.world.spawn(
  Transform.fromXYZ(63, 2, 3),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
);

game.world.spawn(
  Transform.fromXYZ(80, 0, 0),
  Collider3D({
    shape: "box",
    p0: 2,
    p1: 0.5,
    p2: 2,
    shapes: [{ shape: "box", p0: 0.5, p1: 1, p2: 0.5, offsetX: 2, offsetY: 0.5, offsetZ: 0 }]
  })
);
const compDyn = game.world.spawn(
  Transform.fromXYZ(80, 2, 0),
  RigidBody3D({ type: "dynamic" }),
  Collider3D({ shape: "box", p0: 0.4, p1: 0.4, p2: 0.4, density: 1 })
);

const distA = game.world.spawn(Transform.fromXYZ(100, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
const distB = game.world.spawn(Transform.fromXYZ(100, 3, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
spatial.createJoint({ type: "distance", bodyA: distA, bodyB: distB, length: 2.0 });

const weldA = game.world.spawn(Transform.fromXYZ(115, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
const weldB = game.world.spawn(Transform.fromXYZ(116, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
spatial.createJoint({ type: "weld", bodyA: weldA, bodyB: weldB, anchorA: [1, 0, 0], anchorB: [0, 0, 0] });

const prisA = game.world.spawn(Transform.fromXYZ(130, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
const prisB = game.world.spawn(Transform.fromXYZ(130, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
spatial.createJoint({ type: "prismatic", bodyA: prisA, bodyB: prisB, axis: [1, 0, 0], enableMotor: true, motorSpeed: 4, maxMotorForce: 500, enableLimit: true, lowerLimit: -2, upperLimit: 3 });

const revA = game.world.spawn(Transform.fromXYZ(145, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
const revB = game.world.spawn(Transform.fromXYZ(145, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
spatial.createJoint({ type: "revolute", bodyA: revA, bodyB: revB, axis: [0, 1, 0], enableMotor: true, motorSpeed: 5, maxMotorTorque: 500 });

const motA = game.world.spawn(Transform.fromXYZ(160, 5, 0), RigidBody3D({ type: "static" }), Collider3D({ shape: "box", p0: 0.2, p1: 0.2, p2: 0.2 }));
const motB = game.world.spawn(Transform.fromXYZ(160, 5, 0), RigidBody3D({ type: "dynamic" }), Collider3D({ shape: "box", p0: 0.3, p1: 0.3, p2: 0.3, density: 1 }));
const motJ = spatial.createJoint({ type: "motor", bodyA: motA, bodyB: motB, anchorA: [4, 0, 0], maxMotorForce: 500, maxMotorTorque: 500 });

for(let i = 0; i < 45; i++) game.frame(1 / 60);
spatial.destroyJoint(motJ);

const moveRes = spatial.moveCharacter({ x: 3.0, y: 1.5, z: 0, radius: 0.4, halfLength: 0.3, dx: 0.5, dy: -0.6, dz: 0.2 });

const pDistA = game.world.get(distA, Transform)!.position;
const pDistB = game.world.get(distB, Transform)!.position;
const pWeldB = game.world.get(weldB, Transform)!.position;
const pPrisB = game.world.get(prisB, Transform)!.position;
const avRevB = game.world.get(revB, AngularVelocity3D)!.value;
const pMotB = game.world.get(motB, Transform)!.position;

console.log(JSON.stringify({
  backend: spatial.backendName,
  standaloneLandedY: game.world.get(boxOnStatic, Transform)!.position.y,
  hullLandedY: game.world.get(hullDyn, Transform)!.position.y,
  trimeshLandedY: game.world.get(meshDyn, Transform)!.position.y,
  hfLandedY: game.world.get(hfDyn, Transform)!.position.y,
  compoundLandedY: game.world.get(compDyn, Transform)!.position.y,
  distanceDist: Math.hypot(pDistB.x - pDistA.x, pDistB.y - pDistA.y, pDistB.z - pDistA.z),
  weldGap: Math.hypot(pWeldB.x - 116, pWeldB.y - 5, pWeldB.z),
  prismaticY: pPrisB.y,
  prismaticMovedX: pPrisB.x - 130,
  revoluteSpin: Math.hypot(avRevB.x, avRevB.y, avRevB.z),
  motorMovedX: pMotB.x - 160,
  moverGrounded: moveRes.grounded,
  moverCollided: moveRes.collided,
  moverY: moveRes.y,
  debugSegments
}));
`);
    expect(native.backend).toBe("box3d");
    expect(native.standaloneLandedY).toBeGreaterThan(0.5);
    expect(native.standaloneLandedY).toBeLessThan(1.5);
    expect(native.hullLandedY).toBeGreaterThan(0.4);
    expect(native.trimeshLandedY).toBeGreaterThan(0.0);
    expect(native.hfLandedY).toBeGreaterThan(0.0);
    expect(native.compoundLandedY).toBeGreaterThan(0.5);
    expect(native.distanceDist).toBeCloseTo(2.0, 1);
    expect(native.weldGap).toBeLessThan(0.2);
    expect(native.prismaticY).toBeCloseTo(5.0, 1);
    expect(native.prismaticMovedX).toBeGreaterThan(0.5);
    expect(native.revoluteSpin).toBeGreaterThan(0.5);
    expect(native.motorMovedX).toBeGreaterThan(0.5);
    expect(native.moverCollided).toBe(true);
    expect(native.moverGrounded).toBe(true);
    expect(native.moverY).toBeGreaterThan(0.9);
    expect(native.debugSegments).toBeGreaterThan(20);
  });
});
