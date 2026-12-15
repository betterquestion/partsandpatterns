import {
  defineEvent,
  defineSystemSet,
  emit,
  Feature,
  FixedPostUpdate,
  system,
  Update,
  type Game
} from "partsandpatterns/app";
import { Gizmos } from "partsandpatterns/diagnostics";
import { bool, Component, defineResource, f32, managed, mut, not, query, u32, vec2, type Entity, type World } from "partsandpatterns/ecs";
import { Color, Quat, Vec2, Vec3 } from "partsandpatterns/math";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import {
  generateTilemapColliderRects,
  type GenerateTilemapCollidersOptions,
  type TilemapData
} from "partsandpatterns/render";
import { FixedTime } from "partsandpatterns/time";
import { ChildOf, Transform, TransformFeature } from "partsandpatterns/transform";
import {
  bindCreatedBodyHandles,
  createScratchEntityLocation,
  emitPhysicsStepEvents,
  flushPendingBatchIfNeeded,
  PhysicsWorldScratch,
  registerPhysicsFeatureEvents,
  rollbackPendingCreates,
  type PhysicsBodyRecordBase
} from "../../physics-shared/src/feature.ts";
import {
  HeadlessPhysics2DBackend,
  NativeBox2DBackend,
  type BodyType2D,
  type JointBackendDesc2D,
  type JointType2D,
  type MoveCharacterOptions2D,
  type MoveCharacterResult2D,
  type Physics2DBackend,
  type RaycastHit2D,
  type ShapeCastShape2D,
  type ShapeDesc2D,
  type ShapeKind2D
} from "./backend.ts";

export type {
  BodyType2D,
  JointType2D,
  MoveCharacterOptions2D,
  MoveCharacterResult2D,
  RaycastHit2D,
  ShapeCastShape2D,
  ShapeDesc2D,
  ShapeKind2D
};

export interface Collider2DSubShape {
  readonly shape: ShapeKind2D,
  readonly p0?: number,
  readonly p1?: number,
  readonly offsetX?: number,
  readonly offsetY?: number,
  readonly points?: Float32Array | null,
  readonly loop?: boolean,
  readonly density?: number,
  readonly friction?: number,
  readonly restitution?: number,
  readonly isSensor?: boolean
}

export interface JointDesc2D {
  readonly type: JointType2D,
  readonly bodyA: Entity,
  readonly bodyB: Entity,
  readonly anchorA?: readonly [number, number],
  readonly anchorB?: readonly [number, number],
  readonly axis?: readonly [number, number],
  readonly length?: number,
  readonly minLength?: number,
  readonly maxLength?: number,
  readonly lowerLimit?: number,
  readonly upperLimit?: number,
  readonly enableLimit?: boolean,
  readonly enableMotor?: boolean,
  readonly enableSpring?: boolean,
  readonly motorSpeed?: number,
  readonly maxMotorForce?: number,
  readonly maxMotorTorque?: number,
  readonly hertz?: number,
  readonly dampingRatio?: number,
  readonly angularHertz?: number,
  readonly angularDampingRatio?: number,
  readonly angularOffset?: number,
  readonly correctionFactor?: number,
  readonly collideConnected?: boolean
}

export interface PhysicsDebugDraw2DState {
  enabled: boolean
}

export const PhysicsDebugDraw2D = defineResource<PhysicsDebugDraw2DState, PhysicsDebugDraw2DState>(
  "PhysicsDebugDraw2D",
  () => ({ enabled: false })
);

export const RigidBody2D = Component.Struct(
  "RigidBody2D",
  {
    type: managed<BodyType2D>(() => "dynamic"),
    fixedRotation: bool(false),
    ccd: bool(false),
    linearDamping: f32(0),
    angularDamping: f32(0),
    gravityScale: f32(1)
  },
  {
    requires: [() => Transform(), () => LinearVelocity2D(), () => AngularVelocity2D()]
  }
);

export const Collider2D = Component.Struct(
  "Collider2D",
  {
    shape: managed<ShapeKind2D>(() => "box"),
    /** Half-width for box, radius for circle/capsule. */
    p0: f32(0.5),
    /** Half-height for box/capsule (unused for circle). */
    p1: f32(0.5),
    density: f32(1),
    offsetX: f32(0),
    offsetY: f32(0),
    /** Interleaved [x0, y0, x1, y1, ...] local points for "polygon" (3-8 pts) and "chain" (4+ pts). */
    points: managed<Float32Array | null>(() => null),
    /** Closed loop flag for "chain" shapes. */
    loop: bool(false),
    /** Optional additional sub-shapes for compound colliders. */
    shapes: managed<readonly Collider2DSubShape[] | null>(() => null)
  },
  {
    requires: [() => Transform(), () => Friction2D(), () => Restitution2D(), () => CollisionLayers2D()]
  }
);

export const LinearVelocity2D = Component.Struct("LinearVelocity2D", {
  value: vec2(0, 0)
});

export const AngularVelocity2D = Component.Struct("AngularVelocity2D", {
  value: f32(0)
});

export const Friction2D = Component.Struct("Friction2D", {
  value: f32(0.5)
});

export const Restitution2D = Component.Struct("Restitution2D", {
  value: f32(0)
});

export const CollisionLayers2D = Component.Struct("CollisionLayers2D", {
  category: u32(0xffffffff),
  mask: u32(0xffffffff)
});

export const Sensor2D = Component.Tag("Sensor2D");

export interface CollisionEvent2D {
  readonly a: Entity,
  readonly b: Entity,
  readonly point?: { readonly x: number, readonly y: number },
  readonly normal?: { readonly x: number, readonly y: number },
  readonly impulse?: number
}

export interface SensorEvent2D {
  readonly sensor: Entity,
  readonly visitor: Entity
}

export const CollisionStarted2D = defineEvent<CollisionEvent2D>("CollisionStarted2D");
export const CollisionEnded2D = defineEvent<CollisionEvent2D>("CollisionEnded2D");
export const SensorEntered2D = defineEvent<SensorEvent2D>("SensorEntered2D");
export const SensorExited2D = defineEvent<SensorEvent2D>("SensorExited2D");

interface BodyRecord2D extends PhysicsBodyRecordBase {
  prevX: number,
  prevY: number,
  prevAngle: number,
  currX: number,
  currY: number,
  currAngle: number,
  lastSyncedX: number,
  lastSyncedY: number,
  lastSyncedAngle: number,
  lastSyncedQz: number,
  lastSyncedQw: number,
  lastSyncedVx: number,
  lastSyncedVy: number,
  lastSyncedAvel: number,
  fixedRotation: boolean,
  ccd: boolean,
  linearDamping: number,
  angularDamping: number,
  gravityScale: number,
  shapeKind: ShapeKind2D,
  p0: number,
  p1: number,
  offsetX: number,
  offsetY: number,
  points: Float32Array | null,
  loop: boolean,
  shapes: readonly Collider2DSubShape[] | null,
  density: number,
  friction: number,
  restitution: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number
}

interface PendingCustomShape2D {
  readonly entity: Entity,
  readonly primary: ShapeDesc2D,
  readonly subShapes: readonly ShapeDesc2D[]
}

interface JointRecord2D {
  readonly id: number,
  readonly desc: JointDesc2D,
  backendHandle: number
}

interface PendingTeleport2D {
  x: number,
  y: number,
  hasAngle: boolean,
  angle: number
}

type PendingBodyAction2D =
  | { readonly kind: "force", readonly entity: Entity, readonly fx: number, readonly fy: number }
  | { readonly kind: "forceAtPoint", readonly entity: Entity, readonly fx: number, readonly fy: number, readonly px: number, readonly py: number }
  | { readonly kind: "impulseAtPoint", readonly entity: Entity, readonly ix: number, readonly iy: number, readonly px: number, readonly py: number }
  | { readonly kind: "torque", readonly entity: Entity, readonly torque: number }
  | { readonly kind: "angularImpulse", readonly entity: Entity, readonly impulse: number }
  | { readonly kind: "awake", readonly entity: Entity, readonly awake: boolean }
  | { readonly kind: "enabled", readonly entity: Entity, readonly enabled: boolean };

export class PhysicsWorld2D {
  readonly backend: Physics2DBackend;
  readonly entityToBody = new Map<Entity, BodyRecord2D>();
  readonly handleToBody = new Map<number, BodyRecord2D>();
  readonly scratch = new PhysicsWorldScratch<BodyRecord2D>();
  readonly pendingTeleports = new Map<Entity, PendingTeleport2D>();
  readonly teleportPool: PendingTeleport2D[] = [];
  readonly impulseEntities: Entity[] = [];
  readonly impulseX: number[] = [];
  readonly impulseY: number[] = [];
  impulseCount = 0;
  readonly pendingActions: PendingBodyAction2D[] = [];
  readonly pendingCustomShapes: PendingCustomShape2D[] = [];
  readonly joints = new Map<number, JointRecord2D>();
  private nextJointId = 1;
  readonly interpolate: boolean;
  readonly subSteps: number;
  private destroyed = false;

  constructor(backend: Physics2DBackend, options: { readonly interpolate: boolean, readonly subSteps: number }) {
    this.backend = backend;
    this.interpolate = options.interpolate;
    this.subSteps = options.subSteps;
  }

  get backendName(): "box2d" | "headless" {
    return this.backend.kind;
  }

  flushPendingBatch(): void {
    flushPendingBatchIfNeeded(
      this.backend,
      this.scratch,
      this.entityToBody,
      this.handleToBody,
      this.backend.hasQueuedBatch()
    );
  }

  raycast(
    origin: Vec2 | readonly [number, number],
    direction: Vec2 | readonly [number, number],
    maxDist: number,
    maskBits = 0xffffffff,
    includeSensors = false
  ): RaycastHit2D | null {
    this.flushPendingBatch();
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec2).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec2).y;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec2).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec2).y;
    return this.backend.raycast(ox, oy, dx, dy, maxDist, maskBits, includeSensors);
  }

  overlapPoint(point: Vec2 | readonly [number, number], maskBits = 0xffffffff, includeSensors = false): Entity[] {
    this.flushPendingBatch();
    const px = Array.isArray(point) ? point[0]! : (point as Vec2).x;
    const py = Array.isArray(point) ? point[1]! : (point as Vec2).y;
    return this.backend.overlapPoint(px, py, maskBits, includeSensors);
  }

  raycastAll(
    origin: Vec2 | readonly [number, number],
    direction: Vec2 | readonly [number, number],
    maxDist: number,
    maskBits = 0xffffffff,
    includeSensors = false
  ): RaycastHit2D[] {
    this.flushPendingBatch();
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec2).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec2).y;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec2).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec2).y;
    return this.backend.raycastAll(ox, oy, dx, dy, maxDist, maskBits, includeSensors);
  }

  shapeCast(
    shape: ShapeCastShape2D,
    origin: Vec2 | readonly [number, number],
    direction: Vec2 | readonly [number, number],
    maxDist: number,
    maskBits = 0xffffffff,
    includeSensors = false
  ): RaycastHit2D | null {
    this.flushPendingBatch();
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec2).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec2).y;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec2).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec2).y;
    return this.backend.shapeCast(shape, ox, oy, dx, dy, maxDist, maskBits, includeSensors);
  }

  overlapAABB(
    min: Vec2 | readonly [number, number],
    max: Vec2 | readonly [number, number],
    maskBits = 0xffffffff,
    includeSensors = false
  ): Entity[] {
    this.flushPendingBatch();
    const minX = Array.isArray(min) ? min[0]! : (min as Vec2).x;
    const minY = Array.isArray(min) ? min[1]! : (min as Vec2).y;
    const maxX = Array.isArray(max) ? max[0]! : (max as Vec2).x;
    const maxY = Array.isArray(max) ? max[1]! : (max as Vec2).y;
    return this.backend.overlapAABB(minX, minY, maxX, maxY, maskBits, includeSensors);
  }

  setGravity(gx: number, gy: number): void {
    this.backend.setGravity(gx, gy);
  }

  applyForce(entity: Entity, fx: number, fy: number): void {
    this.pendingActions.push({ kind: "force", entity, fx, fy });
  }

  applyForceAtPoint(entity: Entity, fx: number, fy: number, px: number, py: number): void {
    this.pendingActions.push({ kind: "forceAtPoint", entity, fx, fy, px, py });
  }

  applyImpulse(entity: Entity, ix: number, iy: number): void {
    const idx = this.impulseCount++;
    this.impulseEntities[idx] = entity;
    this.impulseX[idx] = ix;
    this.impulseY[idx] = iy;
  }

  applyImpulseAtPoint(entity: Entity, ix: number, iy: number, px: number, py: number): void {
    this.pendingActions.push({ kind: "impulseAtPoint", entity, ix, iy, px, py });
  }

  applyTorque(entity: Entity, torque: number): void {
    this.pendingActions.push({ kind: "torque", entity, torque });
  }

  applyAngularImpulse(entity: Entity, impulse: number): void {
    this.pendingActions.push({ kind: "angularImpulse", entity, impulse });
  }

  wakeBody(entity: Entity): void {
    this.pendingActions.push({ kind: "awake", entity, awake: true });
  }

  sleepBody(entity: Entity): void {
    this.pendingActions.push({ kind: "awake", entity, awake: false });
  }

  setEnabled(entity: Entity, enabled: boolean): void {
    this.pendingActions.push({ kind: "enabled", entity, enabled });
  }

  createJoint(desc: JointDesc2D): number {
    const id = this.nextJointId++;
    const rec: JointRecord2D = { id, desc, backendHandle: 0 };
    this.joints.set(id, rec);
    const bodyA = this.entityToBody.get(desc.bodyA);
    const bodyB = this.entityToBody.get(desc.bodyB);
    if(bodyA && bodyB && bodyA.handle !== 0 && bodyB.handle !== 0) {
      rec.backendHandle = this.backend.createJoint(toBackendJointDesc2D(desc, bodyA.handle, bodyB.handle));
    }
    return id;
  }

  destroyJoint(jointId: number): void {
    const rec = this.joints.get(jointId);
    if(!rec) return;
    if(rec.backendHandle !== 0) {
      this.backend.destroyJoint(rec.backendHandle);
      rec.backendHandle = 0;
    }
    this.joints.delete(jointId);
  }

  removeJointsForEntity(entity: Entity): void {
    for(const [id, rec] of this.joints) {
      if(rec.desc.bodyA === entity || rec.desc.bodyB === entity) {
        if(rec.backendHandle !== 0) {
          this.backend.destroyJoint(rec.backendHandle);
        }
        this.joints.delete(id);
      }
    }
  }

  moveCharacter(options: MoveCharacterOptions2D): MoveCharacterResult2D {
    this.flushPendingBatch();
    return this.backend.moveCharacter(options);
  }

  /** Move a body on the next physics step using its ECS rotation (or optional angle) and velocities. */
  teleport(entity: Entity, x: number, y: number, angle?: number): void {
    let entry = this.pendingTeleports.get(entity);
    if(!entry) {
      entry = this.teleportPool.pop() ?? { x: 0, y: 0, hasAngle: false, angle: 0 };
      this.pendingTeleports.set(entity, entry);
    }
    entry.x = x;
    entry.y = y;
    entry.hasAngle = angle !== undefined;
    entry.angle = angle ?? 0;
  }

  clearPendingTeleports(): void {
    if(this.pendingTeleports.size === 0) return;
    for(const entry of this.pendingTeleports.values()) {
      this.teleportPool.push(entry);
    }
    this.pendingTeleports.clear();
  }

  destroy(): void {
    if(this.destroyed) return;
    this.destroyed = true;
    this.entityToBody.clear();
    this.handleToBody.clear();
    this.scratch.clear();
    this.impulseCount = 0;
    this.impulseEntities.length = 0;
    this.impulseX.length = 0;
    this.impulseY.length = 0;
    this.pendingActions.length = 0;
    this.pendingCustomShapes.length = 0;
    this.joints.clear();
    this.clearPendingTeleports();
    this.teleportPool.length = 0;
    this.backend.destroy();
  }
}

export const SpatialQuery2D = defineResource<PhysicsWorld2D, PhysicsWorld2D>("SpatialQuery2D");
export type SpatialQuery2D = PhysicsWorld2D;

export const Physics2DSet = defineSystemSet("Physics2DSet");

export interface Physics2DFeatureOptions {
  readonly gravity?: readonly [number, number],
  readonly subSteps?: number,
  readonly interpolate?: boolean,
  readonly forceHeadless?: boolean,
  readonly debugDraw?: boolean
}

function toBackendJointDesc2D(desc: JointDesc2D, handleA: number, handleB: number): JointBackendDesc2D {
  return {
    type: desc.type,
    handleA,
    handleB,
    anchorAX: desc.anchorA?.[0],
    anchorAY: desc.anchorA?.[1],
    anchorBX: desc.anchorB?.[0],
    anchorBY: desc.anchorB?.[1],
    axisX: desc.axis?.[0],
    axisY: desc.axis?.[1],
    length: desc.length,
    minLength: desc.minLength,
    maxLength: desc.maxLength,
    lowerLimit: desc.lowerLimit,
    upperLimit: desc.upperLimit,
    enableLimit: desc.enableLimit,
    enableMotor: desc.enableMotor,
    enableSpring: desc.enableSpring,
    motorSpeed: desc.motorSpeed,
    maxMotorForce: desc.maxMotorForce,
    maxMotorTorque: desc.maxMotorTorque,
    hertz: desc.hertz,
    dampingRatio: desc.dampingRatio,
    angularHertz: desc.angularHertz,
    angularDampingRatio: desc.angularDampingRatio,
    angularOffset: desc.angularOffset,
    correctionFactor: desc.correctionFactor,
    collideConnected: desc.collideConnected
  };
}

function needsCustomShapes2D(
  shapeKind: ShapeKind2D,
  offsetX: number,
  offsetY: number,
  shapes: readonly Collider2DSubShape[] | null
): boolean {
  return (
    shapeKind === "polygon" ||
    shapeKind === "chain" ||
    Math.abs(offsetX) > 1e-5 ||
    Math.abs(offsetY) > 1e-5 ||
    (shapes !== null && shapes.length > 0)
  );
}

function buildPendingCustomShape2D(
  entity: Entity,
  shapeKind: ShapeKind2D,
  p0: number,
  p1: number,
  offsetX: number,
  offsetY: number,
  points: Float32Array | null,
  loop: boolean,
  shapes: readonly Collider2DSubShape[] | null,
  friction: number,
  restitution: number,
  density: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number
): PendingCustomShape2D {
  const primary: ShapeDesc2D = {
    shapeKind,
    p0,
    p1,
    offsetX,
    offsetY,
    points,
    loop,
    friction,
    restitution,
    density,
    isSensor,
    categoryBits,
    maskBits
  };
  const subShapes: ShapeDesc2D[] = [];
  if(shapes) {
    for(let i = 0; i < shapes.length; i++) {
      const s = shapes[i]!;
      subShapes.push({
        shapeKind: s.shape,
        p0: s.p0 ?? 0.5,
        p1: s.p1 ?? 0.5,
        offsetX: s.offsetX ?? 0,
        offsetY: s.offsetY ?? 0,
        points: s.points ?? null,
        loop: s.loop ?? false,
        friction: s.friction ?? friction,
        restitution: s.restitution ?? restitution,
        density: s.density ?? density,
        isSensor: s.isSensor ?? isSensor,
        categoryBits,
        maskBits
      });
    }
  }
  return { entity, primary, subShapes };
}

function quatToAngleZ(qx: number, qy: number, qz: number, qw: number): number {
  const sinyCosp = 2 * (qw * qz + qx * qy);
  const cosyCosp = 1 - 2 * (qy * qy + qz * qz);
  return Math.atan2(sinyCosp, cosyCosp);
}

function shortestAngleDelta(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

const zAxis = new Vec3(0, 0, 1);

export class Physics2DFeature extends Feature {
  static override readonly requires = [TransformFeature];
  private readonly options: Physics2DFeatureOptions;

  constructor(options: Physics2DFeatureOptions = {}) {
    super();
    this.options = options;
  }

  build(game: Game): void {
    const [gx, gy] = this.options.gravity ?? [0, -9.81];
    const host = getNativeHostGlobal();
    const backend: Physics2DBackend =
      !this.options.forceHeadless && host?.addons?.has("physics2d")
        ? new NativeBox2DBackend(host.addons, gx, gy)
        : new HeadlessPhysics2DBackend(gx, gy);

    const physicsWorld = new PhysicsWorld2D(backend, {
      interpolate: this.options.interpolate ?? true,
      subSteps: this.options.subSteps ?? 4
    });

    game.insertResource(SpatialQuery2D, physicsWorld);
    registerPhysicsFeatureEvents(
      game,
      {
        contactStart: CollisionStarted2D,
        contactEnd: CollisionEnded2D,
        sensorEnter: SensorEntered2D,
        sensorExit: SensorExited2D
      },
      () => {
        physicsWorld.destroy();
      }
    );

    game.insertResource(PhysicsDebugDraw2D, { enabled: this.options.debugDraw ?? false });

    const ecsWorld = game.world;
    const scratchLoc = createScratchEntityLocation();
    const scratchQuat = new Quat();
    const scratchCreateDesc = {
      entity: 0 as Entity,
      type: "dynamic" as BodyType2D,
      x: 0,
      y: 0,
      angle: 0,
      vx: 0,
      vy: 0,
      angularVelocity: 0,
      fixedRotation: false,
      ccd: false,
      linearDamping: 0,
      angularDamping: 0,
      gravityScale: 1,
      shapeKind: "box" as ShapeKind2D,
      p0: 0.5,
      p1: 0.5,
      friction: 0.5,
      restitution: 0,
      density: 1,
      isSensor: false,
      categoryBits: 0xffffffff,
      maskBits: 0xffffffff
    };
    const scratchUpdateDesc = {
      type: "dynamic" as BodyType2D,
      fixedRotation: false,
      ccd: false,
      linearDamping: 0,
      angularDamping: 0,
      gravityScale: 1,
      shapeKind: "box" as ShapeKind2D,
      p0: 0.5,
      p1: 0.5,
      friction: 0.5,
      restitution: 0,
      density: 1,
      isSensor: false,
      categoryBits: 0xffffffff,
      maskBits: 0xffffffff,
      recreateShape: false
    };

    const syncToPhysics = system(
      {
        physics: mut(SpatialQuery2D),
        bodies: query({
          tf: Transform,
          rb: RigidBody2D,
          col: Collider2D,
          vel: LinearVelocity2D,
          avel: AngularVelocity2D,
          fric: Friction2D,
          rest: Restitution2D,
          layers: CollisionLayers2D
        }),
        staticColliders: query({
          tf: Transform,
          col: Collider2D,
          fric: Friction2D,
          rest: Restitution2D,
          layers: CollisionLayers2D
        }).where(not(RigidBody2D)),
        sensors: query({}).where(Sensor2D)
      },
      ({ physics, bodies, staticColliders, sensors }) => {
        const scratch = physics.scratch;
        const sensorSet = scratch.sensorSet;
        sensorSet.clear();
        scratch.teleportedRecords.length = 0;

        for(const chunk of sensors.chunks()) {
          const ents = chunk.entities;
          for(let i = 0; i < chunk.count; i++) {
            sensorSet.add(ents[i] as Entity);
          }
        }
        const hasSensors = sensorSet.size > 0;
        const hasTeleports = physics.pendingTeleports.size > 0;

        // Pre-destroy dead entities before creates when near body slot capacity so slot recycling succeeds cleanly.
        if(physics.entityToBody.size >= 3800) {
          for(const [entity, rec] of physics.entityToBody) {
            if(!ecsWorld.alive(entity)) {
              if(rec.handle !== 0) {
                physics.backend.queueDestroyBody(rec.handle);
                physics.handleToBody.delete(rec.handle);
              }
              physics.entityToBody.delete(entity);
            }
          }
        }

        const prevEntityCount = physics.entityToBody.size;
        let matchedExisting = 0;

        for(const chunk of bodies.chunks()) {
          const count = chunk.count;
          const ents = chunk.entities;
          const tfCols = chunk.columns.tf!;
          const rbCols = chunk.columns.rb!;
          const colCols = chunk.columns.col!;
          const velCols = chunk.columns.vel!;
          const avelCols = chunk.columns.avel!;
          const fricCols = chunk.columns.fric!;
          const restCols = chunk.columns.rest!;
          const layerCols = chunk.columns.layers!;

          const posBuf = tfCols.position as Float32Array;
          const rotBuf = tfCols.rotation as Float32Array;
          const rbTypes = rbCols.type as BodyType2D[];
          const rbFixed = rbCols.fixedRotation as Uint8Array;
          const rbCcd = rbCols.ccd as Uint8Array;
          const rbLinDamp = rbCols.linearDamping as Float32Array;
          const rbAngDamp = rbCols.angularDamping as Float32Array;
          const rbGrav = rbCols.gravityScale as Float32Array;
          const colShapes = colCols.shape as ShapeKind2D[];
          const colP0 = colCols.p0 as Float32Array;
          const colP1 = colCols.p1 as Float32Array;
          const colDensity = colCols.density as Float32Array;
          const colOffX = colCols.offsetX as Float32Array;
          const colOffY = colCols.offsetY as Float32Array;
          const colPoints = colCols.points as Array<Float32Array | null>;
          const colLoop = colCols.loop as Uint8Array;
          const colSubShapes = colCols.shapes as Array<readonly Collider2DSubShape[] | null>;
          const velBuf = velCols.value as Float32Array;
          const avelBuf = avelCols.value as Float32Array;
          const fricBuf = fricCols.value as Float32Array;
          const restBuf = restCols.value as Float32Array;
          const catBuf = layerCols.category as Uint32Array;
          const maskBuf = layerCols.mask as Uint32Array;

          for(let i = 0; i < count; i++) {
            const entity = ents[i] as Entity;
            const isSensor = hasSensors && sensorSet.has(entity);
            const teleport = hasTeleports ? physics.pendingTeleports.get(entity) : undefined;
            const pOff = i * 3;
            const rOff = i * 4;
            const vOff = i * 2;

            const rbType = rbTypes[i]!;
            const fixedRotation = rbFixed[i] !== 0;
            const ccd = rbCcd[i] !== 0;
            const linearDamping = rbLinDamp[i]!;
            const angularDamping = rbAngDamp[i]!;
            const gravityScale = rbGrav[i]!;
            const shapeKind = colShapes[i]!;
            const p0 = colP0[i]!;
            const p1 = colP1[i]!;
            const density = colDensity[i]!;
            const offsetX = colOffX[i]!;
            const offsetY = colOffY[i]!;
            const points = colPoints[i] ?? null;
            const loop = colLoop[i] !== 0;
            const subShapes = colSubShapes[i] ?? null;
            const vx = velBuf[vOff]!;
            const vy = velBuf[vOff + 1]!;
            const avelVal = avelBuf[i]!;
            const friction = fricBuf[i]!;
            const restitution = restBuf[i]!;
            const category = catBuf[i]!;
            const mask = maskBuf[i]!;

            let rec = physics.entityToBody.get(entity);
            if(!rec) {
              const tfAngle = quatToAngleZ(rotBuf[rOff]!, rotBuf[rOff + 1]!, rotBuf[rOff + 2]!, rotBuf[rOff + 3]!);
              const x = teleport ? teleport.x : posBuf[pOff]!;
              const y = teleport ? teleport.y : posBuf[pOff + 1]!;
              const angle = teleport && teleport.hasAngle ? teleport.angle : tfAngle;
              scratchCreateDesc.entity = entity;
              scratchCreateDesc.type = rbType;
              scratchCreateDesc.x = x;
              scratchCreateDesc.y = y;
              scratchCreateDesc.angle = angle;
              scratchCreateDesc.vx = vx;
              scratchCreateDesc.vy = vy;
              scratchCreateDesc.angularVelocity = avelVal;
              scratchCreateDesc.fixedRotation = fixedRotation;
              scratchCreateDesc.ccd = ccd;
              scratchCreateDesc.linearDamping = linearDamping;
              scratchCreateDesc.angularDamping = angularDamping;
              scratchCreateDesc.gravityScale = gravityScale;
              scratchCreateDesc.shapeKind = shapeKind;
              scratchCreateDesc.p0 = p0;
              scratchCreateDesc.p1 = p1;
              scratchCreateDesc.friction = friction;
              scratchCreateDesc.restitution = restitution;
              scratchCreateDesc.density = density;
              scratchCreateDesc.isSensor = isSensor;
              scratchCreateDesc.categoryBits = category;
              scratchCreateDesc.maskBits = mask;

              const createIdx = physics.backend.queueCreateBody(scratchCreateDesc);
              Quat.fromAxisAngleInto(zAxis, angle, scratchQuat);
              rec = {
                handle: 0,
                entity,
                pendingCreateIndex: createIdx,
                bodyType: rbType,
                movedLastStep: false,
                prevX: x,
                prevY: y,
                prevAngle: angle,
                currX: x,
                currY: y,
                currAngle: angle,
                lastSyncedX: x,
                lastSyncedY: y,
                lastSyncedAngle: angle,
                lastSyncedQz: scratchQuat.z,
                lastSyncedQw: scratchQuat.w,
                lastSyncedVx: vx,
                lastSyncedVy: vy,
                lastSyncedAvel: avelVal,
                fixedRotation,
                ccd,
                linearDamping,
                angularDamping,
                gravityScale,
                shapeKind,
                p0,
                p1,
                offsetX,
                offsetY,
                points,
                loop,
                shapes: subShapes,
                density,
                friction,
                restitution,
                isSensor,
                categoryBits: category >>> 0,
                maskBits: mask >>> 0
              };
              physics.entityToBody.set(entity, rec);
              scratch.pendingCreatedRecords.push(rec);
              if(needsCustomShapes2D(shapeKind, offsetX, offsetY, subShapes)) {
                physics.pendingCustomShapes.push(
                  buildPendingCustomShape2D(
                    entity,
                    shapeKind,
                    p0,
                    p1,
                    offsetX,
                    offsetY,
                    points,
                    loop,
                    subShapes,
                    friction,
                    restitution,
                    density,
                    isSensor,
                    category,
                    mask
                  )
                );
              }
              if(teleport !== undefined) {
                scratch.teleportedRecords.push(rec);
              }
            } else {
              matchedExisting++;

              const shapeChanged =
                shapeKind !== rec.shapeKind ||
                Math.abs(p0 - rec.p0) > 1e-5 ||
                Math.abs(p1 - rec.p1) > 1e-5 ||
                Math.abs(offsetX - rec.offsetX) > 1e-5 ||
                Math.abs(offsetY - rec.offsetY) > 1e-5 ||
                points !== rec.points ||
                loop !== rec.loop ||
                subShapes !== rec.shapes ||
                isSensor !== rec.isSensor;
              const propsChanged =
                shapeChanged ||
                rbType !== rec.bodyType ||
                fixedRotation !== rec.fixedRotation ||
                ccd !== rec.ccd ||
                Math.abs(linearDamping - rec.linearDamping) > 1e-5 ||
                Math.abs(angularDamping - rec.angularDamping) > 1e-5 ||
                Math.abs(gravityScale - rec.gravityScale) > 1e-5 ||
                Math.abs(density - rec.density) > 1e-5 ||
                Math.abs(friction - rec.friction) > 1e-5 ||
                Math.abs(restitution - rec.restitution) > 1e-5 ||
                (category >>> 0) !== rec.categoryBits ||
                (mask >>> 0) !== rec.maskBits;

              if(propsChanged) {
                scratchUpdateDesc.type = rbType;
                scratchUpdateDesc.fixedRotation = fixedRotation;
                scratchUpdateDesc.ccd = ccd;
                scratchUpdateDesc.linearDamping = linearDamping;
                scratchUpdateDesc.angularDamping = angularDamping;
                scratchUpdateDesc.gravityScale = gravityScale;
                scratchUpdateDesc.shapeKind = shapeKind;
                scratchUpdateDesc.p0 = p0;
                scratchUpdateDesc.p1 = p1;
                scratchUpdateDesc.friction = friction;
                scratchUpdateDesc.restitution = restitution;
                scratchUpdateDesc.density = density;
                scratchUpdateDesc.isSensor = isSensor;
                scratchUpdateDesc.categoryBits = category;
                scratchUpdateDesc.maskBits = mask;
                scratchUpdateDesc.recreateShape = shapeChanged;
                physics.backend.queueUpdateBody(rec.handle, scratchUpdateDesc);
                rec.bodyType = rbType;
                rec.fixedRotation = fixedRotation;
                rec.ccd = ccd;
                rec.linearDamping = linearDamping;
                rec.angularDamping = angularDamping;
                rec.gravityScale = gravityScale;
                rec.shapeKind = shapeKind;
                rec.p0 = p0;
                rec.p1 = p1;
                rec.offsetX = offsetX;
                rec.offsetY = offsetY;
                rec.points = points;
                rec.loop = loop;
                rec.shapes = subShapes;
                rec.density = density;
                rec.friction = friction;
                rec.restitution = restitution;
                rec.isSensor = isSensor;
                rec.categoryBits = category >>> 0;
                rec.maskBits = mask >>> 0;
                if(shapeChanged && needsCustomShapes2D(shapeKind, offsetX, offsetY, subShapes)) {
                  physics.pendingCustomShapes.push(
                    buildPendingCustomShape2D(
                      entity,
                      shapeKind,
                      p0,
                      p1,
                      offsetX,
                      offsetY,
                      points,
                      loop,
                      subShapes,
                      friction,
                      restitution,
                      density,
                      isSensor,
                      category,
                      mask
                    )
                  );
                }
              }

              const vxChanged = Math.abs(vx - rec.lastSyncedVx) > 1e-5;
              const vyChanged = Math.abs(vy - rec.lastSyncedVy) > 1e-5;
              const avelChanged = Math.abs(avelVal - rec.lastSyncedAvel) > 1e-5;
              const isTransformDriven = rbType === "kinematic" || rbType === "static";
              const tfX = posBuf[pOff]!;
              const tfY = posBuf[pOff + 1]!;
              const posChanged =
                teleport !== undefined ||
                (isTransformDriven &&
                  (Math.abs(tfX - rec.lastSyncedX) > 1e-5 ||
                    Math.abs(tfY - rec.lastSyncedY) > 1e-5));
              let tfAngle = rec.lastSyncedAngle;
              let rotChanged = teleport !== undefined && teleport.hasAngle;
              if(!rotChanged && isTransformDriven) {
                const qz = rotBuf[rOff + 2]!;
                const qw = rotBuf[rOff + 3]!;
                if(qz !== rec.lastSyncedQz || qw !== rec.lastSyncedQw) {
                  tfAngle = quatToAngleZ(rotBuf[rOff]!, rotBuf[rOff + 1]!, qz, qw);
                  rotChanged = Math.abs(shortestAngleDelta(rec.lastSyncedAngle, tfAngle)) > 1e-5;
                }
              }
              if(posChanged && !rotChanged && !(teleport !== undefined && teleport.hasAngle)) {
                tfAngle = quatToAngleZ(rotBuf[rOff]!, rotBuf[rOff + 1]!, rotBuf[rOff + 2]!, rotBuf[rOff + 3]!);
              }

              if(vxChanged || vyChanged || avelChanged || posChanged || rotChanged) {
                const x = teleport ? teleport.x : (posChanged ? tfX : rec.currX);
                const y = teleport ? teleport.y : (posChanged ? tfY : rec.currY);
                const angle = teleport && teleport.hasAngle
                  ? teleport.angle
                  : (posChanged || rotChanged ? tfAngle : rec.currAngle);
                physics.backend.queueSetBodyState(rec.handle, x, y, angle, vx, vy, avelVal);
                if(teleport !== undefined) {
                  rec.prevX = x;
                  rec.prevY = y;
                  rec.prevAngle = angle;
                  scratch.teleportedRecords.push(rec);
                }
                rec.currX = x;
                rec.currY = y;
                rec.currAngle = angle;
                rec.lastSyncedX = x;
                rec.lastSyncedY = y;
                rec.lastSyncedAngle = angle;
                Quat.fromAxisAngleInto(zAxis, angle, scratchQuat);
                rec.lastSyncedQz = scratchQuat.z;
                rec.lastSyncedQw = scratchQuat.w;
                rec.lastSyncedVx = vx;
                rec.lastSyncedVy = vy;
                rec.lastSyncedAvel = avelVal;
              }
            }
          }
        }

        // Sync standalone static colliders (Collider2D without RigidBody2D)
        for(const chunk of staticColliders.chunks()) {
          const count = chunk.count;
          const ents = chunk.entities;
          const tfCols = chunk.columns.tf!;
          const colCols = chunk.columns.col!;
          const fricCols = chunk.columns.fric!;
          const restCols = chunk.columns.rest!;
          const layerCols = chunk.columns.layers!;

          const posBuf = tfCols.position as Float32Array;
          const rotBuf = tfCols.rotation as Float32Array;
          const colShapes = colCols.shape as ShapeKind2D[];
          const colP0 = colCols.p0 as Float32Array;
          const colP1 = colCols.p1 as Float32Array;
          const colDensity = colCols.density as Float32Array;
          const colOffX = colCols.offsetX as Float32Array;
          const colOffY = colCols.offsetY as Float32Array;
          const colPoints = colCols.points as Array<Float32Array | null>;
          const colLoop = colCols.loop as Uint8Array;
          const colSubShapes = colCols.shapes as Array<readonly Collider2DSubShape[] | null>;
          const fricBuf = fricCols.value as Float32Array;
          const restBuf = restCols.value as Float32Array;
          const catBuf = layerCols.category as Uint32Array;
          const maskBuf = layerCols.mask as Uint32Array;

          for(let i = 0; i < count; i++) {
            const entity = ents[i] as Entity;
            const isSensor = hasSensors && sensorSet.has(entity);
            const teleport = hasTeleports ? physics.pendingTeleports.get(entity) : undefined;
            const pOff = i * 3;
            const rOff = i * 4;
            const shapeKind = colShapes[i]!;
            const p0 = colP0[i]!;
            const p1 = colP1[i]!;
            const density = colDensity[i]!;
            const offsetX = colOffX[i]!;
            const offsetY = colOffY[i]!;
            const points = colPoints[i] ?? null;
            const loop = colLoop[i] !== 0;
            const subShapes = colSubShapes[i] ?? null;
            const friction = fricBuf[i]!;
            const restitution = restBuf[i]!;
            const category = catBuf[i]!;
            const mask = maskBuf[i]!;

            let rec = physics.entityToBody.get(entity);
            if(!rec) {
              const tfAngle = quatToAngleZ(rotBuf[rOff]!, rotBuf[rOff + 1]!, rotBuf[rOff + 2]!, rotBuf[rOff + 3]!);
              const x = teleport ? teleport.x : posBuf[pOff]!;
              const y = teleport ? teleport.y : posBuf[pOff + 1]!;
              const angle = teleport && teleport.hasAngle ? teleport.angle : tfAngle;
              scratchCreateDesc.entity = entity;
              scratchCreateDesc.type = "static";
              scratchCreateDesc.x = x;
              scratchCreateDesc.y = y;
              scratchCreateDesc.angle = angle;
              scratchCreateDesc.vx = 0;
              scratchCreateDesc.vy = 0;
              scratchCreateDesc.angularVelocity = 0;
              scratchCreateDesc.fixedRotation = true;
              scratchCreateDesc.ccd = false;
              scratchCreateDesc.linearDamping = 0;
              scratchCreateDesc.angularDamping = 0;
              scratchCreateDesc.gravityScale = 0;
              scratchCreateDesc.shapeKind = shapeKind;
              scratchCreateDesc.p0 = p0;
              scratchCreateDesc.p1 = p1;
              scratchCreateDesc.friction = friction;
              scratchCreateDesc.restitution = restitution;
              scratchCreateDesc.density = density;
              scratchCreateDesc.isSensor = isSensor;
              scratchCreateDesc.categoryBits = category;
              scratchCreateDesc.maskBits = mask;

              const createIdx = physics.backend.queueCreateBody(scratchCreateDesc);
              Quat.fromAxisAngleInto(zAxis, angle, scratchQuat);
              rec = {
                handle: 0,
                entity,
                pendingCreateIndex: createIdx,
                bodyType: "static",
                movedLastStep: false,
                prevX: x,
                prevY: y,
                prevAngle: angle,
                currX: x,
                currY: y,
                currAngle: angle,
                lastSyncedX: x,
                lastSyncedY: y,
                lastSyncedAngle: angle,
                lastSyncedQz: scratchQuat.z,
                lastSyncedQw: scratchQuat.w,
                lastSyncedVx: 0,
                lastSyncedVy: 0,
                lastSyncedAvel: 0,
                fixedRotation: true,
                ccd: false,
                linearDamping: 0,
                angularDamping: 0,
                gravityScale: 0,
                shapeKind,
                p0,
                p1,
                offsetX,
                offsetY,
                points,
                loop,
                shapes: subShapes,
                density,
                friction,
                restitution,
                isSensor,
                categoryBits: category >>> 0,
                maskBits: mask >>> 0
              };
              physics.entityToBody.set(entity, rec);
              scratch.pendingCreatedRecords.push(rec);
              if(needsCustomShapes2D(shapeKind, offsetX, offsetY, subShapes)) {
                physics.pendingCustomShapes.push(
                  buildPendingCustomShape2D(
                    entity, shapeKind, p0, p1, offsetX, offsetY, points, loop, subShapes,
                    friction, restitution, density, isSensor, category, mask
                  )
                );
              }
            } else {
              matchedExisting++;
              const shapeChanged =
                shapeKind !== rec.shapeKind ||
                Math.abs(p0 - rec.p0) > 1e-5 ||
                Math.abs(p1 - rec.p1) > 1e-5 ||
                Math.abs(offsetX - rec.offsetX) > 1e-5 ||
                Math.abs(offsetY - rec.offsetY) > 1e-5 ||
                points !== rec.points ||
                loop !== rec.loop ||
                subShapes !== rec.shapes ||
                isSensor !== rec.isSensor;
              const propsChanged =
                shapeChanged ||
                rec.bodyType !== "static" ||
                Math.abs(friction - rec.friction) > 1e-5 ||
                Math.abs(restitution - rec.restitution) > 1e-5 ||
                (category >>> 0) !== rec.categoryBits ||
                (mask >>> 0) !== rec.maskBits;
              if(propsChanged) {
                scratchUpdateDesc.type = "static";
                scratchUpdateDesc.fixedRotation = true;
                scratchUpdateDesc.ccd = false;
                scratchUpdateDesc.linearDamping = 0;
                scratchUpdateDesc.angularDamping = 0;
                scratchUpdateDesc.gravityScale = 0;
                scratchUpdateDesc.shapeKind = shapeKind;
                scratchUpdateDesc.p0 = p0;
                scratchUpdateDesc.p1 = p1;
                scratchUpdateDesc.friction = friction;
                scratchUpdateDesc.restitution = restitution;
                scratchUpdateDesc.density = density;
                scratchUpdateDesc.isSensor = isSensor;
                scratchUpdateDesc.categoryBits = category;
                scratchUpdateDesc.maskBits = mask;
                scratchUpdateDesc.recreateShape = shapeChanged;
                physics.backend.queueUpdateBody(rec.handle, scratchUpdateDesc);
                rec.bodyType = "static";
                rec.shapeKind = shapeKind;
                rec.p0 = p0;
                rec.p1 = p1;
                rec.offsetX = offsetX;
                rec.offsetY = offsetY;
                rec.points = points;
                rec.loop = loop;
                rec.shapes = subShapes;
                rec.friction = friction;
                rec.restitution = restitution;
                rec.isSensor = isSensor;
                rec.categoryBits = category >>> 0;
                rec.maskBits = mask >>> 0;
                if(shapeChanged && needsCustomShapes2D(shapeKind, offsetX, offsetY, subShapes)) {
                  physics.pendingCustomShapes.push(
                    buildPendingCustomShape2D(
                      entity, shapeKind, p0, p1, offsetX, offsetY, points, loop, subShapes,
                      friction, restitution, density, isSensor, category, mask
                    )
                  );
                }
              }
              const tfX = posBuf[pOff]!;
              const tfY = posBuf[pOff + 1]!;
              const posChanged =
                teleport !== undefined ||
                Math.abs(tfX - rec.lastSyncedX) > 1e-5 ||
                Math.abs(tfY - rec.lastSyncedY) > 1e-5;
              if(posChanged) {
                const x = teleport ? teleport.x : tfX;
                const y = teleport ? teleport.y : tfY;
                const angle = teleport && teleport.hasAngle ? teleport.angle : rec.currAngle;
                physics.backend.queueSetBodyState(rec.handle, x, y, angle, 0, 0, 0);
                rec.currX = x;
                rec.currY = y;
                rec.currAngle = angle;
                rec.lastSyncedX = x;
                rec.lastSyncedY = y;
                rec.lastSyncedAngle = angle;
              }
            }
          }
        }
        physics.clearPendingTeleports();

        // Only sweep for despawned / component-removed bodies when fewer existing bodies matched than tracked.
        if(matchedExisting < prevEntityCount) {
          const seen = scratch.seen;
          seen.clear();
          for(const chunk of bodies.chunks()) {
            const ents = chunk.entities;
            for(let i = 0; i < chunk.count; i++) {
              seen.add(ents[i] as Entity);
            }
          }
          for(const chunk of staticColliders.chunks()) {
            const ents = chunk.entities;
            for(let i = 0; i < chunk.count; i++) {
              seen.add(ents[i] as Entity);
            }
          }
          for(const [entity, rec] of physics.entityToBody) {
            if(!seen.has(entity)) {
              physics.removeJointsForEntity(entity);
              if(rec.handle !== 0) {
                physics.backend.queueDestroyBody(rec.handle);
                physics.handleToBody.delete(rec.handle);
              }
              physics.entityToBody.delete(entity);
            }
          }
        }

        // Flush impulses after setBodyState so velocity overrides never clobber same-frame impulses
        if(physics.impulseCount > 0) {
          for(let i = 0; i < physics.impulseCount; i++) {
            const rec = physics.entityToBody.get(physics.impulseEntities[i]!);
            if(!rec) continue;
            const ix = physics.impulseX[i]!;
            const iy = physics.impulseY[i]!;
            if(rec.handle !== 0) {
              physics.backend.queueApplyImpulse(rec.handle, ix, iy);
            } else if(rec.pendingCreateIndex >= 0) {
              physics.backend.queueApplyImpulseCreated(rec.pendingCreateIndex, ix, iy);
            }
          }
          physics.impulseCount = 0;
        }

        // Flush custom shapes (polygons, chains, offsets, compound sub-shapes)
        if(physics.pendingCustomShapes.length > 0) {
          physics.flushPendingBatch();
          for(let i = 0; i < physics.pendingCustomShapes.length; i++) {
            const item = physics.pendingCustomShapes[i]!;
            const rec = physics.entityToBody.get(item.entity);
            if(!rec || rec.handle === 0) continue;
            physics.backend.clearBodyShapes(rec.handle);
            physics.backend.addShape(rec.handle, item.primary);
            for(let s = 0; s < item.subShapes.length; s++) {
              physics.backend.addShape(rec.handle, item.subShapes[s]!);
            }
          }
          physics.pendingCustomShapes.length = 0;
        }

        // Flush any pending joints whose bodies were created this tick
        let hasPendingJoints = false;
        for(const j of physics.joints.values()) {
          if(j.backendHandle === 0) {
            hasPendingJoints = true;
            break;
          }
        }
        if(hasPendingJoints) {
          physics.flushPendingBatch();
          for(const j of physics.joints.values()) {
            if(j.backendHandle !== 0) continue;
            const a = physics.entityToBody.get(j.desc.bodyA);
            const b = physics.entityToBody.get(j.desc.bodyB);
            if(a && b && a.handle !== 0 && b.handle !== 0) {
              j.backendHandle = physics.backend.createJoint(toBackendJointDesc2D(j.desc, a.handle, b.handle));
            }
          }
        }

        // Flush force/torque/wake/sleep/enable actions after body creates/state updates
        if(physics.pendingActions.length > 0) {
          physics.flushPendingBatch();
          for(let i = 0; i < physics.pendingActions.length; i++) {
            const act = physics.pendingActions[i]!;
            const rec = physics.entityToBody.get(act.entity);
            if(!rec || rec.handle === 0) continue;
            switch(act.kind) {
              case "force":
                physics.backend.applyForce(rec.handle, act.fx, act.fy);
                break;
              case "forceAtPoint":
                physics.backend.applyForceAtPoint(rec.handle, act.fx, act.fy, act.px, act.py);
                break;
              case "impulseAtPoint":
                physics.backend.applyImpulseAtPoint(rec.handle, act.ix, act.iy, act.px, act.py);
                break;
              case "torque":
                physics.backend.applyTorque(rec.handle, act.torque);
                break;
              case "angularImpulse":
                physics.backend.applyAngularImpulse(rec.handle, act.impulse);
                break;
              case "awake":
                physics.backend.setBodyAwake(rec.handle, act.awake);
                break;
              case "enabled":
                physics.backend.setBodyEnabled(rec.handle, act.enabled);
                break;
            }
          }
          physics.pendingActions.length = 0;
        }
      }
    ).named("Physics2DFeature::syncToPhysics").inSet(Physics2DSet);

    const stepAndSyncBack = system(
      {
        fixed: FixedTime,
        physics: mut(SpatialQuery2D),
        bodies: query({
          tf: mut(Transform),
          vel: mut(LinearVelocity2D),
          avel: mut(AngularVelocity2D)
        }).where(RigidBody2D),
        onContactStart: emit(CollisionStarted2D),
        onContactEnd: emit(CollisionEnded2D),
        onSensorEnter: emit(SensorEntered2D),
        onSensorExit: emit(SensorExited2D)
      },
      ({ fixed, physics, onContactStart, onContactEnd, onSensorEnter, onSensorExit }) => {
        const scratch = physics.scratch;
        const prevMoved = scratch.movedDynamicRecords;
        for(let i = 0; i < prevMoved.length; i++) {
          const rec = prevMoved[i]!;
          rec.prevX = rec.currX;
          rec.prevY = rec.currY;
          rec.prevAngle = rec.currAngle;
          rec.movedLastStep = false;
        }

        let step;
        try {
          step = physics.backend.stepAndSync(fixed.dt, physics.subSteps);
        } catch (err) {
          rollbackPendingCreates(scratch.pendingCreatedRecords, physics.entityToBody);
          throw err;
        }

        if(scratch.pendingCreatedRecords.length > 0) {
          bindCreatedBodyHandles(scratch.pendingCreatedRecords, step.createdHandles, physics.handleToBody);
        }

        const syncedByEntity = scratch.syncedByEntity;
        syncedByEntity.clear();
        scratch.movedDynamicSet.clear();
        scratch.nextMovedDynamicRecords.length = 0;

        for(let i = 0; i < scratch.teleportedRecords.length; i++) {
          const rec = scratch.teleportedRecords[i]!;
          if(physics.entityToBody.get(rec.entity) === rec) {
            syncedByEntity.set(rec.entity, rec);
          }
        }
        scratch.teleportedRecords.length = 0;

        for(let i = 0; i < step.bodies.length; i++) {
          const b = step.bodies[i]!;
          const rec = physics.handleToBody.get(b.handle);
          if(!rec || rec.bodyType === "static") continue;
          rec.currX = b.x;
          rec.currY = b.y;
          rec.currAngle = b.angle;
          rec.lastSyncedX = b.x;
          rec.lastSyncedY = b.y;
          rec.lastSyncedAngle = b.angle;
          Quat.fromAxisAngleInto(zAxis, b.angle, scratchQuat);
          rec.lastSyncedQz = scratchQuat.z;
          rec.lastSyncedQw = scratchQuat.w;
          rec.lastSyncedVx = b.vx;
          rec.lastSyncedVy = b.vy;
          rec.lastSyncedAvel = b.angularVelocity;
          syncedByEntity.set(rec.entity, rec);
          if(rec.bodyType === "dynamic" && !rec.movedLastStep) {
            rec.movedLastStep = true;
            scratch.movedDynamicSet.add(rec.entity);
            scratch.nextMovedDynamicRecords.push(rec);
          }
        }

        // If a previously-interpolated dynamic body went to sleep this step, snap Transform to its final curr pose once.
        if(physics.interpolate) {
          for(let i = 0; i < prevMoved.length; i++) {
            const rec = prevMoved[i]!;
            if(!rec.movedLastStep && rec.bodyType === "dynamic" && physics.entityToBody.get(rec.entity) === rec) {
              syncedByEntity.set(rec.entity, rec);
            }
          }
        }

        prevMoved.length = 0;
        for(let i = 0; i < scratch.nextMovedDynamicRecords.length; i++) {
          prevMoved.push(scratch.nextMovedDynamicRecords[i]!);
        }
        scratch.nextMovedDynamicRecords.length = 0;

        if(syncedByEntity.size > 0) {
          const tick = ecsWorld.changeTick;
          for(const [entity, rec] of syncedByEntity) {
            if(!ecsWorld._locateEntity(entity, scratchLoc) || !scratchLoc.arch) continue;
            const arch = scratchLoc.arch;
            const row = scratchLoc.row;
            const tfCols = arch.columns.get(Transform.id);
            const velCols = arch.columns.get(LinearVelocity2D.id);
            const avelCols = arch.columns.get(AngularVelocity2D.id);
            if(!tfCols || !velCols || !avelCols) continue;

            const posBuf = tfCols.position as Float32Array;
            const rotBuf = tfCols.rotation as Float32Array;
            const pOff = row * 3;
            const rOff = row * 4;
            posBuf[pOff] = rec.currX;
            posBuf[pOff + 1] = rec.currY;
            Quat.fromAxisAngleInto(zAxis, rec.currAngle, scratchQuat);
            rotBuf[rOff] = scratchQuat.x;
            rotBuf[rOff + 1] = scratchQuat.y;
            rotBuf[rOff + 2] = scratchQuat.z;
            rotBuf[rOff + 3] = scratchQuat.w;
            arch.markChanged(Transform.id, row, tick);

            const velBuf = velCols.value as Float32Array;
            const vOff = row * 2;
            velBuf[vOff] = rec.lastSyncedVx;
            velBuf[vOff + 1] = rec.lastSyncedVy;
            arch.markChanged(LinearVelocity2D.id, row, tick);

            (avelCols.value as Float32Array)[row] = rec.lastSyncedAvel;
            arch.markChanged(AngularVelocity2D.id, row, tick);
          }
        }

        emitPhysicsStepEvents(step, onContactStart, onContactEnd, onSensorEnter, onSensorExit);
      }
    ).named("Physics2DFeature::stepAndSyncBack").inSet(Physics2DSet).after(syncToPhysics);

    const interpolateTransforms = system(
      {
        fixed: FixedTime,
        physics: SpatialQuery2D,
        bodies: query({ tf: mut(Transform), rb: RigidBody2D })
      },
      ({ fixed, physics }) => {
        if(!physics.interpolate) return;
        const moved = physics.scratch.movedDynamicRecords;
        if(moved.length === 0) return;
        const alpha = fixed.alpha;
        const tick = ecsWorld.changeTick;
        for(let i = 0; i < moved.length; i++) {
          const rec = moved[i]!;
          if(rec.bodyType !== "dynamic" || physics.pendingTeleports.has(rec.entity)) continue;
          if(!ecsWorld._locateEntity(rec.entity, scratchLoc) || !scratchLoc.arch) continue;
          const arch = scratchLoc.arch;
          const row = scratchLoc.row;
          const tfCols = arch.columns.get(Transform.id);
          const rbCols = arch.columns.get(RigidBody2D.id);
          if(!tfCols || !rbCols || (rbCols.type as BodyType2D[])[row] !== "dynamic") continue;

          const posBuf = tfCols.position as Float32Array;
          const rotBuf = tfCols.rotation as Float32Array;
          const pOff = row * 3;
          const rOff = row * 4;
          posBuf[pOff] = rec.prevX + (rec.currX - rec.prevX) * alpha;
          posBuf[pOff + 1] = rec.prevY + (rec.currY - rec.prevY) * alpha;
          const deltaAngle = shortestAngleDelta(rec.prevAngle, rec.currAngle);
          const ang = rec.prevAngle + deltaAngle * alpha;
          Quat.fromAxisAngleInto(zAxis, ang, scratchQuat);
          rotBuf[rOff] = scratchQuat.x;
          rotBuf[rOff + 1] = scratchQuat.y;
          rotBuf[rOff + 2] = scratchQuat.z;
          rotBuf[rOff + 3] = scratchQuat.w;
          arch.markChanged(Transform.id, row, tick);
        }
      }
    ).named("Physics2DFeature::interpolate");

    const debugDraw2D = system(
      {
        debug: PhysicsDebugDraw2D,
        physics: SpatialQuery2D
      },
      ({ debug, physics }) => {
        if(!debug.enabled || !ecsWorld.hasResource(Gizmos)) return;
        const gizmos = ecsWorld.requireResource(Gizmos);
        const sensorColor = Color.srgb(0.2, 0.85, 1.0);
        const dynamicColor = Color.srgb(0.2, 0.95, 0.35);
        const staticColor = Color.srgb(0.65, 0.72, 0.85);
        const jointColor = Color.srgb(1.0, 0.85, 0.2);

        function drawCircleXY(cx: number, cy: number, radius: number, color: Color, segments = 20): void {
          const r = Math.max(0.01, radius);
          const step = (Math.PI * 2) / segments;
          for(let k = 0; k < segments; k++) {
            const a0 = k * step;
            const a1 = (k + 1) * step;
            gizmos.line(
              { x: cx + Math.cos(a0) * r, y: cy + Math.sin(a0) * r, z: 0 },
              { x: cx + Math.cos(a1) * r, y: cy + Math.sin(a1) * r, z: 0 },
              color
            );
          }
        }

        function drawShape2D(
          cx: number,
          cy: number,
          cosA: number,
          sinA: number,
          kind: ShapeKind2D,
          p0: number,
          p1: number,
          ox: number,
          oy: number,
          pts: Float32Array | null,
          loop: boolean,
          color: Color
        ): void {
          const wx = cx + ox * cosA - oy * sinA;
          const wy = cy + ox * sinA + oy * cosA;
          if(kind === "circle") {
            drawCircleXY(wx, wy, p0, color);
          } else if(kind === "capsule") {
            const r = Math.max(0.01, p0);
            const hh = Math.max(0.01, p1);
            drawCircleXY(wx - hh * sinA, wy + hh * cosA, r, color, 16);
            drawCircleXY(wx + hh * sinA, wy - hh * cosA, r, color, 16);
            gizmos.line(
              { x: wx - r * cosA - hh * sinA, y: wy - r * sinA + hh * cosA, z: 0 },
              { x: wx - r * cosA + hh * sinA, y: wy - r * sinA - hh * cosA, z: 0 },
              color
            );
            gizmos.line(
              { x: wx + r * cosA - hh * sinA, y: wy + r * sinA + hh * cosA, z: 0 },
              { x: wx + r * cosA + hh * sinA, y: wy + r * sinA - hh * cosA, z: 0 },
              color
            );
          } else if((kind === "polygon" || kind === "chain") && pts && pts.length >= 4) {
            const n = Math.floor(pts.length / 2);
            const segs = kind === "polygon" || loop ? n : n - 1;
            for(let k = 0; k < segs; k++) {
              const i0 = k * 2;
              const i1 = ((k + 1) % n) * 2;
              const lx0 = pts[i0]! + ox;
              const ly0 = pts[i0 + 1]! + oy;
              const lx1 = pts[i1]! + ox;
              const ly1 = pts[i1 + 1]! + oy;
              gizmos.line(
                { x: cx + lx0 * cosA - ly0 * sinA, y: cy + lx0 * sinA + ly0 * cosA, z: 0 },
                { x: cx + lx1 * cosA - ly1 * sinA, y: cy + lx1 * sinA + ly1 * cosA, z: 0 },
                color
              );
            }
          } else {
            const hx = Math.max(0.01, p0);
            const hy = Math.max(0.01, p1);
            const corners: ReadonlyArray<[number, number]> = [
              [-hx + ox, -hy + oy],
              [hx + ox, -hy + oy],
              [hx + ox, hy + oy],
              [-hx + ox, hy + oy]
            ];
            for(let k = 0; k < 4; k++) {
              const c0 = corners[k]!;
              const c1 = corners[(k + 1) % 4]!;
              gizmos.line(
                { x: cx + c0[0] * cosA - c0[1] * sinA, y: cy + c0[0] * sinA + c0[1] * cosA, z: 0 },
                { x: cx + c1[0] * cosA - c1[1] * sinA, y: cy + c1[0] * sinA + c1[1] * cosA, z: 0 },
                color
              );
            }
          }
        }

        for(const rec of physics.entityToBody.values()) {
          const color = rec.isSensor ? sensorColor : rec.bodyType === "dynamic" ? dynamicColor : staticColor;
          const cosA = Math.cos(rec.currAngle);
          const sinA = Math.sin(rec.currAngle);
          drawShape2D(
            rec.currX, rec.currY, cosA, sinA,
            rec.shapeKind, rec.p0, rec.p1, rec.offsetX, rec.offsetY, rec.points, rec.loop,
            color
          );
          if(rec.shapes) {
            for(let i = 0; i < rec.shapes.length; i++) {
              const s = rec.shapes[i]!;
              drawShape2D(
                rec.currX, rec.currY, cosA, sinA,
                s.shape, s.p0 ?? 0.5, s.p1 ?? 0.5, s.offsetX ?? 0, s.offsetY ?? 0, s.points ?? null, s.loop ?? false,
                s.isSensor ? sensorColor : color
              );
            }
          }
        }

        for(const j of physics.joints.values()) {
          const a = physics.entityToBody.get(j.desc.bodyA);
          const b = physics.entityToBody.get(j.desc.bodyB);
          if(a && b) {
            gizmos.line({ x: a.currX, y: a.currY, z: 0 }, { x: b.currX, y: b.currY, z: 0 }, jointColor);
          }
        }
      }
    ).named("Physics2DFeature::debugDraw");

    game
      .addSystem(FixedPostUpdate, syncToPhysics)
      .addSystem(FixedPostUpdate, stepAndSyncBack)
      .addSystem(Update, interpolateTransforms)
      .addSystem(Update, debugDraw2D.after(interpolateTransforms));
  }
}

export interface SpawnTilemapColliders2DOptions extends GenerateTilemapCollidersOptions {
  /** Base world offset if not attaching to a parent tilemapEntity with Transform. */
  readonly offsetX?: number,
  readonly offsetY?: number,
  readonly friction?: number,
  readonly restitution?: number,
  readonly isSensor?: boolean
}

/**
 * Generates greedy-merged static 2D box colliders from a TilemapData and attaches them
 * to the world as a single standalone compound Collider2D entity (optionally parented to `tilemapEntity`).
 * Returns the spawned collider entity, or `null` if the tilemap has no solid tiles.
 */
export function spawnTilemapColliders2D(
  world: World,
  tilemap: TilemapData,
  tilemapEntity?: Entity | null,
  options: SpawnTilemapColliders2DOptions = {}
): Entity | null {
  const rects = generateTilemapColliderRects(tilemap, options);
  if(rects.length === 0) return null;

  const baseX = (options.offsetX ?? 0) + (tilemapEntity != null ? (world.get(tilemapEntity, Transform)?.position.x ?? 0) : 0);
  const baseY = (options.offsetY ?? 0) + (tilemapEntity != null ? (world.get(tilemapEntity, Transform)?.position.y ?? 0) : 0);
  const first = rects[0]!;
  const extraShapes: Collider2DSubShape[] | null = rects.length > 1
    ? rects.slice(1).map(r => ({
      shape: "box",
      p0: r.halfWidth,
      p1: r.halfHeight,
      offsetX: r.centerX,
      offsetY: r.centerY,
      friction: options.friction,
      restitution: options.restitution,
      isSensor: options.isSensor
    }))
    : null;

  const components = [
    Transform({ position: new Vec3(baseX, baseY, 0) }),
    Collider2D({
      shape: "box",
      p0: first.halfWidth,
      p1: first.halfHeight,
      offsetX: first.centerX,
      offsetY: first.centerY,
      shapes: extraShapes
    }),
    ...(options.friction !== undefined ? [Friction2D({ value: options.friction })] : []),
    ...(options.restitution !== undefined ? [Restitution2D({ value: options.restitution })] : []),
    ...(options.isSensor ? [Sensor2D()] : [])
  ];
  if(tilemapEntity != null) {
    return world.spawn(ChildOf(tilemapEntity), ...components);
  }
  return world.spawn(...components);
}
