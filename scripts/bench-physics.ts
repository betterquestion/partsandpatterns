import { resolve } from "node:path";
import { runNativePhysicsScript } from "../packages/physics-shared/test/native-runner.ts";

interface SceneMetrics {
  readonly scene: string,
  readonly dimension: "2d" | "3d",
  readonly runtime: "native",
  readonly steps: number,
  readonly spawnFfiCalls: number,
  readonly stepFfiCalls: number,
  readonly ffiCallsPerStep: number,
  readonly bodyRecordsTransferred: number,
  readonly bodyRecordsPerStep: number,
  readonly ffiBytesIn: number,
  readonly ffiBytesOut: number,
  readonly staticWritebacks: number,
  readonly sleepingWritebacks: number,
  readonly totalMs: number,
  readonly msPerStep: number
}

async function runNativeBench(dimension: "2d" | "3d") {
  const pkgDir = resolve(import.meta.dir, "../packages/physics-" + dimension);
  const pkgIndex = "__PHYSICS" + dimension.toUpperCase() + "_INDEX__";
  const is2d = dimension === "2d";
  const featureImport = is2d ? "Physics2DFeature" : "Physics3DFeature";
  const rbImport = is2d ? "RigidBody2D" : "RigidBody3D";
  const colImport = is2d ? "Collider2D" : "Collider3D";
  const velImport = is2d ? "LinearVelocity2D" : "LinearVelocity3D";
  const sqImport = is2d ? "SpatialQuery2D" : "SpatialQuery3D";
  const gravityExpr = is2d ? "[0, -9.81]" : "[0, -9.81, 0]";
  const boxCol = is2d ? "{ shape: \"box\", p0: 0.4, p1: 0.4 }" : "{ shape: \"box\", p0: 0.4, p1: 0.4, p2: 0.4 }";
  const floorCol = is2d ? "{ shape: \"box\", p0: 200, p1: 0.5 }" : "{ shape: \"box\", p0: 200, p1: 0.5, p2: 200 }";
  const ballCol = is2d ? "{ shape: \"circle\", p0: 0.4 }" : "{ shape: \"sphere\", p0: 0.4 }";
  const kinCol = is2d ? "{ shape: \"box\", p0: 0.8, p1: 0.3 }" : "{ shape: \"box\", p0: 0.8, p1: 0.3, p2: 0.8 }";
  const smallCol = is2d ? "{ shape: \"box\", p0: 0.3, p1: 0.3 }" : "{ shape: \"box\", p0: 0.3, p1: 0.3, p2: 0.3 }";
  const velInit = is2d ? "[2, 0]" : "[2, 0, 0]";
  const impulseCall = is2d ? "physics.applyImpulse(e, 0, 0.25);" : "physics.applyImpulse(e, 0, 0.25, 0);";

  const script = `
import { createGame, FixedUpdate, Startup, system, Update } from "partsandpatterns/app";
import { changed, Commands, mut, query } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  ${colImport} as Collider,
  ${velImport} as LinearVelocity,
  ${featureImport} as PhysicsFeature,
  ${rbImport} as RigidBody,
  ${sqImport} as SpatialQuery
} from "${pkgIndex}";

const host = getNativeHostGlobal();
const rawInvoke = host.addons.invoke.bind(host.addons);
const stats = {
  active: false,
  calls: 0,
  bytesIn: 0,
  bytesOut: 0,
  bodyRecords: 0,
  lastStepOp: 7
};

host.addons.invoke = function wrappedInvoke(name, op, inBuf, outBuf) {
  const rc = rawInvoke(name, op, inBuf, outBuf);
  if(stats.active) {
    stats.calls++;
    if(inBuf && typeof inBuf.byteLength === "number") {
      if(op === 12 || op === 13) {
        const dv = inBuf instanceof ArrayBuffer
          ? new DataView(inBuf)
          : new DataView(inBuf.buffer, inBuf.byteOffset, inBuf.byteLength);
        stats.bytesIn += inBuf.byteLength >= 16 ? dv.getUint32(12, true) : inBuf.byteLength;
      } else {
        stats.bytesIn += inBuf.byteLength;
      }
    }
    if(rc > 0) {
      stats.bytesOut += rc;
    }
    if(op === 7 || op === 12) {
      stats.lastStepOp = op;
    }
    if((op === 7 || op === 12 || op === 11) && rc >= 20 && outBuf) {
      const dv = outBuf instanceof ArrayBuffer
        ? new DataView(outBuf)
        : new DataView(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength);
      const effectiveOp = op === 11 ? stats.lastStepOp : op;
      if(effectiveOp === 12 && rc >= 24) {
        stats.bodyRecords += dv.getUint32(4, true);
      } else if(effectiveOp === 7) {
        stats.bodyRecords += dv.getUint32(0, true);
      }
    }
  }
  return rc;
};

function resetStats(active) {
  stats.active = active;
  stats.calls = 0;
  stats.bytesIn = 0;
  stats.bytesOut = 0;
  stats.bodyRecords = 0;
}

function runManyStaticSleeping() {
  const staticEntities = new Set();
  const sleepingEntities = new Set();
  let staticWritebacks = 0;
  let sleepingWritebacks = 0;
  let measureWritebacks = false;

  resetStats(true);
  const game = createGame({ mode: "release", fixedDt: 1 / 60 })
    .use(TransformFeature)
    .use(new PhysicsFeature({ gravity: ${gravityExpr}, interpolate: true }))
    .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
      staticEntities.add(commands.spawn(
        Transform.fromXYZ(0, 0, 0),
        RigidBody({ type: "static" }),
        Collider(${floorCol})
      ));
      for(let i = 0; i < 1000; i++) {
        const col = i % 40;
        const row = Math.floor(i / 40);
        staticEntities.add(commands.spawn(
          Transform.fromXYZ(-80 + col * 4, 20 + row * 3, 0),
          RigidBody({ type: "static" }),
          Collider(${boxCol})
        ));
      }
      for(let i = 0; i < 200; i++) {
        sleepingEntities.add(commands.spawn(
          Transform.fromXYZ(-180 + i * 1.8, 0.92, 0),
          RigidBody({ type: "dynamic" }),
          Collider(${boxCol})
        ));
      }
      for(let i = 0; i < 10; i++) {
        commands.spawn(
          Transform.fromXYZ(-20 + i * 4, -10, 0),
          RigidBody({ type: "dynamic", gravityScale: 0 }),
          Collider(${ballCol}),
          LinearVelocity({ value: ${velInit} })
        );
      }
    }))
    .addSystem(Update, system({
      changedBodies: query({}).where(RigidBody, changed(Transform))
    }, ({ changedBodies }) => {
      if(!measureWritebacks) return;
      for(const { $entity: e } of changedBodies) {
        if(staticEntities.has(e)) staticWritebacks++;
        if(sleepingEntities.has(e)) sleepingWritebacks++;
      }
    }))
    .start();

  // First step spawns all 1211 bodies
  game.frame(1 / 60);
  const spawnFfiCalls = stats.calls;

  // Settle for 180 steps so the 200 dynamic boxes go to sleep
  resetStats(false);
  for(let i = 0; i < 180; i++) game.frame(1 / 60);

  const steps = 120;
  measureWritebacks = true;
  resetStats(true);
  const t0 = Date.now();
  for(let i = 0; i < steps; i++) {
    game.frame(1 / 60);
  }
  const totalMs = Date.now() - t0;
  stats.active = false;
  game.destroy();

  return {
    scene: "many-static-sleeping",
    dimension: "${dimension}",
    runtime: "native",
    steps,
    spawnFfiCalls,
    stepFfiCalls: stats.calls,
    ffiCallsPerStep: stats.calls / steps,
    bodyRecordsTransferred: stats.bodyRecords,
    bodyRecordsPerStep: stats.bodyRecords / steps,
    ffiBytesIn: stats.bytesIn,
    ffiBytesOut: stats.bytesOut,
    staticWritebacks,
    sleepingWritebacks,
    totalMs,
    msPerStep: totalMs / steps
  };
}

function runDynamicChurn() {
  const dynEntities = [];
  const kinEntities = [];
  const transient = [];
  let stepIndex = 0;

  resetStats(true);
  const game = createGame({ mode: "release", fixedDt: 1 / 60 })
    .use(TransformFeature)
    .use(new PhysicsFeature({ gravity: ${gravityExpr}, interpolate: true }))
    .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
      commands.spawn(
        Transform.fromXYZ(0, 0, 0),
        RigidBody({ type: "static" }),
        Collider(${floorCol})
      );
      for(let i = 0; i < 80; i++) {
        dynEntities.push(commands.spawn(
          Transform.fromXYZ(-80 + i * 2, 4 + (i % 4), 0),
          RigidBody({ type: "dynamic" }),
          Collider(${ballCol})
        ));
      }
      for(let i = 0; i < 20; i++) {
        kinEntities.push(commands.spawn(
          Transform.fromXYZ(-40 + i * 4, 12, 0),
          RigidBody({ type: "kinematic" }),
          Collider(${kinCol})
        ));
      }
    }))
    .addSystem(FixedUpdate, system({
      commands: Commands,
      physics: mut(SpatialQuery),
      q: query({ tf: mut(Transform), vel: mut(LinearVelocity) })
    }, ({ commands, physics, q }) => {
      stepIndex++;
      for(const { $entity: e, tf, vel } of q) {
        if(kinEntities.includes(e)) {
          tf.position.x += 0.05;
        } else if(dynEntities.includes(e) && stepIndex % 2 === 0) {
          vel.value.x = ((stepIndex % 20) - 10) * 0.2;
        }
      }
      for(let i = 0; i < 20; i++) {
        const e = dynEntities[(stepIndex + i) % dynEntities.length];
        ${impulseCall}
      }
      while(transient.length > 0) {
        commands.despawn(transient.pop());
      }
      for(let i = 0; i < 10; i++) {
        transient.push(commands.spawn(
          Transform.fromXYZ(50 + i * 2, 6, 0),
          RigidBody({ type: "dynamic" }),
          Collider(${smallCol})
        ));
      }
    }))
    .start();

  game.frame(1 / 60);
  const spawnFfiCalls = stats.calls;

  resetStats(false);
  for(let i = 0; i < 10; i++) game.frame(1 / 60);

  const steps = 120;
  resetStats(true);
  const t0 = Date.now();
  for(let i = 0; i < steps; i++) {
    game.frame(1 / 60);
  }
  const totalMs = Date.now() - t0;
  stats.active = false;
  game.destroy();

  return {
    scene: "dynamic-churn",
    dimension: "${dimension}",
    runtime: "native",
    steps,
    spawnFfiCalls,
    stepFfiCalls: stats.calls,
    ffiCallsPerStep: stats.calls / steps,
    bodyRecordsTransferred: stats.bodyRecords,
    bodyRecordsPerStep: stats.bodyRecords / steps,
    ffiBytesIn: stats.bytesIn,
    ffiBytesOut: stats.bytesOut,
    staticWritebacks: 0,
    sleepingWritebacks: 0,
    totalMs,
    msPerStep: totalMs / steps
  };
}

console.log(JSON.stringify([runManyStaticSleeping(), runDynamicChurn()]));
`;

  return runNativePhysicsScript<SceneMetrics[]>(pkgDir, dimension, script);
}

const results = [...await runNativeBench("2d"), ...await runNativeBench("3d")];
console.log(JSON.stringify(results, null, 2));
