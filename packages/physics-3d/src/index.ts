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
import { bool, Component, defineResource, f32, i32, managed, mut, not, query, u32, vec3, type Entity } from "partsandpatterns/ecs";
import { Color, Quat, Vec3 } from "partsandpatterns/math";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { FixedTime } from "partsandpatterns/time";
import { Transform, TransformFeature } from "partsandpatterns/transform";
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
  HeadlessPhysics3DBackend,
  NativeBox3DBackend,
  type BodyType3D,
  type JointBackendDesc3D,
  type JointType3D,
  type MoveCharacterOptions3D,
  type MoveCharacterResult3D,
  type Physics3DBackend,
  type RaycastHit3D,
  type ShapeCastShape3D,
  type ShapeDesc3D,
  type ShapeKind3D
} from "./backend.ts";

export type {
  BodyType3D,
  JointType3D,
  MoveCharacterOptions3D,
  MoveCharacterResult3D,
  RaycastHit3D,
  ShapeCastShape3D,
  ShapeDesc3D,
  ShapeKind3D
};

export interface Collider3DSubShape {
  readonly shape: ShapeKind3D,
  readonly p0?: number,
  readonly p1?: number,
  readonly p2?: number,
  readonly offsetX?: number,
  readonly offsetY?: number,
  readonly offsetZ?: number,
  readonly vertices?: Float32Array | null,
  readonly indices?: Uint32Array | null,
  readonly heights?: Float32Array | null,
  readonly countX?: number,
  readonly countZ?: number,
  readonly density?: number,
  readonly friction?: number,
  readonly restitution?: number,
  readonly isSensor?: boolean
}

export interface JointDesc3D {
  readonly type: JointType3D,
  readonly bodyA: Entity,
  readonly bodyB: Entity,
  readonly anchorA?: readonly [number, number, number],
  readonly anchorB?: readonly [number, number, number],
  readonly axis?: readonly [number, number, number],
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
  readonly collideConnected?: boolean
}

export interface PhysicsDebugDraw3DState {
  enabled: boolean
}

export const PhysicsDebugDraw3D = defineResource<PhysicsDebugDraw3DState, PhysicsDebugDraw3DState>(
  "PhysicsDebugDraw3D",
  () => ({ enabled: false })
);

export const RigidBody3D = Component.Struct(
  "RigidBody3D",
  {
    type: managed<BodyType3D>(() => "dynamic"),
    lockRotation: bool(false),
    ccd: bool(false),
    linearDamping: f32(0),
    angularDamping: f32(0),
    gravityScale: f32(1)
  },
  {
    requires: [() => Transform(), () => LinearVelocity3D(), () => AngularVelocity3D()]
  }
);

export const Collider3D = Component.Struct(
  "Collider3D",
  {
    shape: managed<ShapeKind3D>(() => "box"),
    /** Half-width for box, radius for sphere/capsule, or X scale for heightfield. */
    p0: f32(0.5),
    /** Half-height for box/capsule, or Y scale for heightfield. */
    p1: f32(0.5),
    /** Half-depth for box, or Z scale for heightfield. */
    p2: f32(0.5),
    density: f32(1),
    offsetX: f32(0),
    offsetY: f32(0),
    offsetZ: f32(0),
    /** Interleaved [x0, y0, z0, ...] vertices for "convexHull" and "trimesh". */
    vertices: managed<Float32Array | null>(() => null),
    /** Triangle indices for "trimesh". */
    indices: managed<Uint32Array | null>(() => null),
    /** Grid heights (countX * countZ) for "heightfield". */
    heights: managed<Float32Array | null>(() => null),
    countX: i32(0),
    countZ: i32(0),
    /** Optional additional sub-shapes for compound colliders. */
    shapes: managed<readonly Collider3DSubShape[] | null>(() => null)
  },
  {
    requires: [() => Transform(), () => Friction3D(), () => Restitution3D(), () => CollisionLayers3D()]
  }
);

export const LinearVelocity3D = Component.Struct("LinearVelocity3D", {
  value: vec3(0, 0, 0)
});

export const AngularVelocity3D = Component.Struct("AngularVelocity3D", {
  value: vec3(0, 0, 0)
});

export const Friction3D = Component.Struct("Friction3D", {
  value: f32(0.5)
});

export const Restitution3D = Component.Struct("Restitution3D", {
  value: f32(0)
});

export const CollisionLayers3D = Component.Struct("CollisionLayers3D", {
  category: u32(0xffffffff),
  mask: u32(0xffffffff)
});

export const Sensor3D = Component.Tag("Sensor3D");

export interface CollisionEvent3D {
  readonly a: Entity,
  readonly b: Entity,
  readonly point?: { readonly x: number, readonly y: number, readonly z: number },
  readonly normal?: { readonly x: number, readonly y: number, readonly z: number },
  readonly impulse?: number
}

export interface SensorEvent3D {
  readonly sensor: Entity,
  readonly visitor: Entity
}

export const CollisionStarted3D = defineEvent<CollisionEvent3D>("CollisionStarted3D");
export const CollisionEnded3D = defineEvent<CollisionEvent3D>("CollisionEnded3D");
export const SensorEntered3D = defineEvent<SensorEvent3D>("SensorEntered3D");
export const SensorExited3D = defineEvent<SensorEvent3D>("SensorExited3D");

interface BodyRecord3D extends PhysicsBodyRecordBase {
  prevX: number,
  prevY: number,
  prevZ: number,
  prevQ: Quat,
  currX: number,
  currY: number,
  currZ: number,
  currQ: Quat,
  lastSyncedX: number,
  lastSyncedY: number,
  lastSyncedZ: number,
  lastSyncedQ: Quat,
  lastSyncedVx: number,
  lastSyncedVy: number,
  lastSyncedVz: number,
  lastSyncedAvx: number,
  lastSyncedAvy: number,
  lastSyncedAvz: number,
  lockRotation: boolean,
  ccd: boolean,
  linearDamping: number,
  angularDamping: number,
  gravityScale: number,
  shapeKind: ShapeKind3D,
  p0: number,
  p1: number,
  p2: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  vertices: Float32Array | null,
  indices: Uint32Array | null,
  heights: Float32Array | null,
  countX: number,
  countZ: number,
  shapes: readonly Collider3DSubShape[] | null,
  density: number,
  friction: number,
  restitution: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number
}

interface PendingCustomShape3D {
  readonly entity: Entity,
  readonly primary: ShapeDesc3D,
  readonly subShapes: readonly ShapeDesc3D[]
}

interface JointRecord3D {
  readonly id: number,
  readonly desc: JointDesc3D,
  backendHandle: number
}

interface PendingTeleport3D {
  x: number,
  y: number,
  z: number
}

function quatChanged(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  ref: Quat
): boolean {
  if(qx === ref.x && qy === ref.y && qz === ref.z && qw === ref.w) return false;
  const len = Math.hypot(qx, qy, qz, qw);
  const inv = len > 1e-8 ? 1 / len : 1;
  const nx = len > 1e-8 ? qx * inv : 0;
  const ny = len > 1e-8 ? qy * inv : 0;
  const nz = len > 1e-8 ? qz * inv : 0;
  const nw = len > 1e-8 ? qw * inv : 1;
  const dot = Math.abs(nx * ref.x + ny * ref.y + nz * ref.z + nw * ref.w);
  return 1 - dot > 1e-6;
}

type PendingBodyAction3D =
  | { readonly kind: "force", readonly entity: Entity, readonly fx: number, readonly fy: number, readonly fz: number }
  | { readonly kind: "forceAtPoint", readonly entity: Entity, readonly fx: number, readonly fy: number, readonly fz: number, readonly px: number, readonly py: number, readonly pz: number }
  | { readonly kind: "impulseAtPoint", readonly entity: Entity, readonly ix: number, readonly iy: number, readonly iz: number, readonly px: number, readonly py: number, readonly pz: number }
  | { readonly kind: "torque", readonly entity: Entity, readonly tx: number, readonly ty: number, readonly tz: number }
  | { readonly kind: "angularImpulse", readonly entity: Entity, readonly ix: number, readonly iy: number, readonly iz: number }
  | { readonly kind: "awake", readonly entity: Entity, readonly awake: boolean }
  | { readonly kind: "enabled", readonly entity: Entity, readonly enabled: boolean };

export class PhysicsWorld3D {
  readonly backend: Physics3DBackend;
  readonly entityToBody = new Map<Entity, BodyRecord3D>();
  readonly handleToBody = new Map<number, BodyRecord3D>();
  readonly scratch = new PhysicsWorldScratch<BodyRecord3D>();
  readonly pendingTeleports = new Map<Entity, PendingTeleport3D>();
  readonly teleportPool: PendingTeleport3D[] = [];
  readonly impulseEntities: Entity[] = [];
  readonly impulseX: number[] = [];
  readonly impulseY: number[] = [];
  readonly impulseZ: number[] = [];
  impulseCount = 0;
  readonly pendingActions: PendingBodyAction3D[] = [];
  readonly pendingCustomShapes: PendingCustomShape3D[] = [];
  readonly joints = new Map<number, JointRecord3D>();
  private nextJointId = 1;
  readonly interpolate: boolean;
  readonly subSteps: number;
  private destroyed = false;

  constructor(backend: Physics3DBackend, options: { readonly interpolate: boolean, readonly subSteps: number }) {
    this.backend = backend;
    this.interpolate = options.interpolate;
    this.subSteps = options.subSteps;
  }

  get backendName(): "box3d" | "headless" {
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
    origin: Vec3 | readonly [number, number, number],
    direction: Vec3 | readonly [number, number, number],
    maxDist: number,
    maskBits = 0xffffffff,
    includeSensors = false
  ): RaycastHit3D | null {
    this.flushPendingBatch();
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec3).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec3).y;
    const oz = Array.isArray(origin) ? origin[2]! : (origin as Vec3).z;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec3).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec3).y;
    const dz = Array.isArray(direction) ? direction[2]! : (direction as Vec3).z;
    return this.backend.raycast(ox, oy, oz, dx, dy, dz, maxDist, maskBits, includeSensors);
  }

  overlapPoint(point: Vec3 | readonly [number, number, number], maskBits = 0xffffffff, includeSensors = false): Entity[] {
    this.flushPendingBatch();
    const px = Array.isArray(point) ? point[0]! : (point as Vec3).x;
    const py = Array.isArray(point) ? point[1]! : (point as Vec3).y;
    const pz = Array.isArray(point) ? point[2]! : (point as Vec3).z;
    return this.backend.overlapPoint(px, py, pz, maskBits, includeSensors);
  }

  raycastAll(
    origin: Vec3 | readonly [number, number, number],
    direction: Vec3 | readonly [number, number, number],
    maxDist: number,
    maskBits = 0xffffffff,
    includeSensors = false
  ): RaycastHit3D[] {
    this.flushPendingBatch();
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec3).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec3).y;
    const oz = Array.isArray(origin) ? origin[2]! : (origin as Vec3).z;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec3).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec3).y;
    const dz = Array.isArray(direction) ? direction[2]! : (direction as Vec3).z;
    return this.backend.raycastAll(ox, oy, oz, dx, dy, dz, maxDist, maskBits, includeSensors);
  }

  shapeCast(
    shape: ShapeCastShape3D,
    origin: Vec3 | readonly [number, number, number],
    direction: Vec3 | readonly [number, number, number],
    maxDist: number,
    maskBits = 0xffffffff,
    includeSensors = false
  ): RaycastHit3D | null {
    this.flushPendingBatch();
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec3).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec3).y;
    const oz = Array.isArray(origin) ? origin[2]! : (origin as Vec3).z;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec3).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec3).y;
    const dz = Array.isArray(direction) ? direction[2]! : (direction as Vec3).z;
    return this.backend.shapeCast(shape, ox, oy, oz, dx, dy, dz, maxDist, maskBits, includeSensors);
  }

  overlapAABB(
    min: Vec3 | readonly [number, number, number],
    max: Vec3 | readonly [number, number, number],
    maskBits = 0xffffffff,
    includeSensors = false
  ): Entity[] {
    this.flushPendingBatch();
    const minX = Array.isArray(min) ? min[0]! : (min as Vec3).x;
    const minY = Array.isArray(min) ? min[1]! : (min as Vec3).y;
    const minZ = Array.isArray(min) ? min[2]! : (min as Vec3).z;
    const maxX = Array.isArray(max) ? max[0]! : (max as Vec3).x;
    const maxY = Array.isArray(max) ? max[1]! : (max as Vec3).y;
    const maxZ = Array.isArray(max) ? max[2]! : (max as Vec3).z;
    return this.backend.overlapAABB(minX, minY, minZ, maxX, maxY, maxZ, maskBits, includeSensors);
  }

  setGravity(gx: number, gy: number, gz: number): void {
    this.backend.setGravity(gx, gy, gz);
  }

  applyForce(entity: Entity, fx: number, fy: number, fz: number): void {
    this.pendingActions.push({ kind: "force", entity, fx, fy, fz });
  }

  applyForceAtPoint(entity: Entity, fx: number, fy: number, fz: number, px: number, py: number, pz: number): void {
    this.pendingActions.push({ kind: "forceAtPoint", entity, fx, fy, fz, px, py, pz });
  }

  applyImpulse(entity: Entity, ix: number, iy: number, iz: number): void {
    const idx = this.impulseCount++;
    this.impulseEntities[idx] = entity;
    this.impulseX[idx] = ix;
    this.impulseY[idx] = iy;
    this.impulseZ[idx] = iz;
  }

  applyImpulseAtPoint(entity: Entity, ix: number, iy: number, iz: number, px: number, py: number, pz: number): void {
    this.pendingActions.push({ kind: "impulseAtPoint", entity, ix, iy, iz, px, py, pz });
  }

  applyTorque(entity: Entity, tx: number, ty: number, tz: number): void {
    this.pendingActions.push({ kind: "torque", entity, tx, ty, tz });
  }

  applyAngularImpulse(entity: Entity, ix: number, iy: number, iz: number): void {
    this.pendingActions.push({ kind: "angularImpulse", entity, ix, iy, iz });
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

  createJoint(desc: JointDesc3D): number {
    const id = this.nextJointId++;
    const rec: JointRecord3D = { id, desc, backendHandle: 0 };
    this.joints.set(id, rec);
    const bodyA = this.entityToBody.get(desc.bodyA);
    const bodyB = this.entityToBody.get(desc.bodyB);
    if(bodyA && bodyB && bodyA.handle !== 0 && bodyB.handle !== 0) {
      rec.backendHandle = this.backend.createJoint(toBackendJointDesc3D(desc, bodyA.handle, bodyB.handle));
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

  moveCharacter(options: MoveCharacterOptions3D): MoveCharacterResult3D {
    this.flushPendingBatch();
    return this.backend.moveCharacter(options);
  }

  /** Move a body on the next physics step using its ECS rotation and velocities. */
  teleport(entity: Entity, x: number, y: number, z: number): void {
    let entry = this.pendingTeleports.get(entity);
    if(!entry) {
      entry = this.teleportPool.pop() ?? { x: 0, y: 0, z: 0 };
      this.pendingTeleports.set(entity, entry);
    }
    entry.x = x;
    entry.y = y;
    entry.z = z;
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
    this.impulseZ.length = 0;
    this.pendingActions.length = 0;
    this.pendingCustomShapes.length = 0;
    this.joints.clear();
    this.clearPendingTeleports();
    this.teleportPool.length = 0;
    this.backend.destroy();
  }
}

export const SpatialQuery3D = defineResource<PhysicsWorld3D, PhysicsWorld3D>("SpatialQuery3D");
export type SpatialQuery3D = PhysicsWorld3D;

export const Physics3DSet = defineSystemSet("Physics3DSet");

export interface Physics3DFeatureOptions {
  readonly gravity?: readonly [number, number, number],
  readonly subSteps?: number,
  readonly interpolate?: boolean,
  readonly forceHeadless?: boolean,
  readonly debugDraw?: boolean
}

function toBackendJointDesc3D(desc: JointDesc3D, handleA: number, handleB: number): JointBackendDesc3D {
  return {
    type: desc.type,
    handleA,
    handleB,
    anchorAX: desc.anchorA?.[0],
    anchorAY: desc.anchorA?.[1],
    anchorAZ: desc.anchorA?.[2],
    anchorBX: desc.anchorB?.[0],
    anchorBY: desc.anchorB?.[1],
    anchorBZ: desc.anchorB?.[2],
    axisX: desc.axis?.[0],
    axisY: desc.axis?.[1],
    axisZ: desc.axis?.[2],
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
    collideConnected: desc.collideConnected
  };
}

function needsCustomShapes3D(
  shapeKind: ShapeKind3D,
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  shapes: readonly Collider3DSubShape[] | null
): boolean {
  return (
    shapeKind === "convexHull" ||
    shapeKind === "trimesh" ||
    shapeKind === "heightfield" ||
    Math.abs(offsetX) > 1e-5 ||
    Math.abs(offsetY) > 1e-5 ||
    Math.abs(offsetZ) > 1e-5 ||
    (shapes !== null && shapes.length > 0)
  );
}

function buildPendingCustomShape3D(
  entity: Entity,
  shapeKind: ShapeKind3D,
  p0: number,
  p1: number,
  p2: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  vertices: Float32Array | null,
  indices: Uint32Array | null,
  heights: Float32Array | null,
  countX: number,
  countZ: number,
  shapes: readonly Collider3DSubShape[] | null,
  friction: number,
  restitution: number,
  density: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number
): PendingCustomShape3D {
  const primary: ShapeDesc3D = {
    shapeKind,
    p0,
    p1,
    p2,
    offsetX,
    offsetY,
    offsetZ,
    vertices,
    indices,
    heights,
    countX,
    countZ,
    friction,
    restitution,
    density,
    isSensor,
    categoryBits,
    maskBits
  };
  const subShapes: ShapeDesc3D[] = [];
  if(shapes) {
    for(let i = 0; i < shapes.length; i++) {
      const s = shapes[i]!;
      subShapes.push({
        shapeKind: s.shape,
        p0: s.p0 ?? 0.5,
        p1: s.p1 ?? 0.5,
        p2: s.p2 ?? 0.5,
        offsetX: s.offsetX ?? 0,
        offsetY: s.offsetY ?? 0,
        offsetZ: s.offsetZ ?? 0,
        vertices: s.vertices ?? null,
        indices: s.indices ?? null,
        heights: s.heights ?? null,
        countX: s.countX ?? 0,
        countZ: s.countZ ?? 0,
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

export class Physics3DFeature extends Feature {
  static override readonly requires = [TransformFeature];
  private readonly options: Physics3DFeatureOptions;

  constructor(options: Physics3DFeatureOptions = {}) {
    super();
    this.options = options;
  }

  build(game: Game): void {
    const [gx, gy, gz] = this.options.gravity ?? [0, -9.81, 0];
    const host = getNativeHostGlobal();
    const backend: Physics3DBackend =
      !this.options.forceHeadless && host?.addons?.has("physics3d")
        ? new NativeBox3DBackend(host.addons, gx, gy, gz)
        : new HeadlessPhysics3DBackend(gx, gy, gz);

    const physicsWorld = new PhysicsWorld3D(backend, {
      interpolate: this.options.interpolate ?? true,
      subSteps: this.options.subSteps ?? 4
    });

    game.insertResource(SpatialQuery3D, physicsWorld);
    registerPhysicsFeatureEvents(
      game,
      {
        contactStart: CollisionStarted3D,
        contactEnd: CollisionEnded3D,
        sensorEnter: SensorEntered3D,
        sensorExit: SensorExited3D
      },
      () => {
        physicsWorld.destroy();
      }
    );

    game.insertResource(PhysicsDebugDraw3D, { enabled: this.options.debugDraw ?? false });

    const ecsWorld = game.world;
    const scratchLoc = createScratchEntityLocation();
    const scratchQuat = new Quat();
    const scratchCreateDesc = {
      entity: 0 as Entity,
      type: "dynamic" as BodyType3D,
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
      ccd: false,
      linearDamping: 0,
      angularDamping: 0,
      gravityScale: 1,
      shapeKind: "box" as ShapeKind3D,
      p0: 0.5,
      p1: 0.5,
      p2: 0.5,
      friction: 0.5,
      restitution: 0,
      density: 1,
      isSensor: false,
      categoryBits: 0xffffffff,
      maskBits: 0xffffffff
    };
    const scratchUpdateDesc = {
      type: "dynamic" as BodyType3D,
      lockRotation: false,
      ccd: false,
      linearDamping: 0,
      angularDamping: 0,
      gravityScale: 1,
      shapeKind: "box" as ShapeKind3D,
      p0: 0.5,
      p1: 0.5,
      p2: 0.5,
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
        physics: mut(SpatialQuery3D),
        bodies: query({
          tf: Transform,
          rb: RigidBody3D,
          col: Collider3D,
          vel: LinearVelocity3D,
          avel: AngularVelocity3D,
          fric: Friction3D,
          rest: Restitution3D,
          layers: CollisionLayers3D
        }),
        staticColliders: query({
          tf: Transform,
          col: Collider3D,
          fric: Friction3D,
          rest: Restitution3D,
          layers: CollisionLayers3D
        }).where(not(RigidBody3D)),
        sensors: query({}).where(Sensor3D)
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
          const rbTypes = rbCols.type as BodyType3D[];
          const rbLockRot = rbCols.lockRotation as Uint8Array;
          const rbCcd = rbCols.ccd as Uint8Array;
          const rbLinDamp = rbCols.linearDamping as Float32Array;
          const rbAngDamp = rbCols.angularDamping as Float32Array;
          const rbGrav = rbCols.gravityScale as Float32Array;
          const colShapes = colCols.shape as ShapeKind3D[];
          const colP0 = colCols.p0 as Float32Array;
          const colP1 = colCols.p1 as Float32Array;
          const colP2 = colCols.p2 as Float32Array;
          const colDensity = colCols.density as Float32Array;
          const colOffX = colCols.offsetX as Float32Array;
          const colOffY = colCols.offsetY as Float32Array;
          const colOffZ = colCols.offsetZ as Float32Array;
          const colVerts = colCols.vertices as Array<Float32Array | null>;
          const colIdx = colCols.indices as Array<Uint32Array | null>;
          const colHeights = colCols.heights as Array<Float32Array | null>;
          const colCountX = colCols.countX as Int32Array;
          const colCountZ = colCols.countZ as Int32Array;
          const colSubShapes = colCols.shapes as Array<readonly Collider3DSubShape[] | null>;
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

            const rbType = rbTypes[i]!;
            const lockRotation = rbLockRot[i] !== 0;
            const ccd = rbCcd[i] !== 0;
            const linearDamping = rbLinDamp[i]!;
            const angularDamping = rbAngDamp[i]!;
            const gravityScale = rbGrav[i]!;
            const shapeKind = colShapes[i]!;
            const p0 = colP0[i]!;
            const p1 = colP1[i]!;
            const p2 = colP2[i]!;
            const density = colDensity[i]!;
            const offsetX = colOffX[i]!;
            const offsetY = colOffY[i]!;
            const offsetZ = colOffZ[i]!;
            const vertices = colVerts[i] ?? null;
            const indices = colIdx[i] ?? null;
            const heights = colHeights[i] ?? null;
            const countX = colCountX[i]!;
            const countZ = colCountZ[i]!;
            const subShapes = colSubShapes[i] ?? null;
            const vx = velBuf[pOff]!;
            const vy = velBuf[pOff + 1]!;
            const vz = velBuf[pOff + 2]!;
            const avx = avelBuf[pOff]!;
            const avy = avelBuf[pOff + 1]!;
            const avz = avelBuf[pOff + 2]!;
            const friction = fricBuf[i]!;
            const restitution = restBuf[i]!;
            const category = catBuf[i]!;
            const mask = maskBuf[i]!;

            let rec = physics.entityToBody.get(entity);
            if(!rec) {
              const px = teleport ? teleport.x : posBuf[pOff]!;
              const py = teleport ? teleport.y : posBuf[pOff + 1]!;
              const pz = teleport ? teleport.z : posBuf[pOff + 2]!;
              const q = new Quat(rotBuf[rOff]!, rotBuf[rOff + 1]!, rotBuf[rOff + 2]!, rotBuf[rOff + 3]!);
              const qLen = Math.hypot(q.x, q.y, q.z, q.w);
              if(qLen > 1e-8) {
                q.set(q.x / qLen, q.y / qLen, q.z / qLen, q.w / qLen);
              } else {
                q.set(0, 0, 0, 1);
              }
              scratchCreateDesc.entity = entity;
              scratchCreateDesc.type = rbType;
              scratchCreateDesc.px = px;
              scratchCreateDesc.py = py;
              scratchCreateDesc.pz = pz;
              scratchCreateDesc.qx = q.x;
              scratchCreateDesc.qy = q.y;
              scratchCreateDesc.qz = q.z;
              scratchCreateDesc.qw = q.w;
              scratchCreateDesc.vx = vx;
              scratchCreateDesc.vy = vy;
              scratchCreateDesc.vz = vz;
              scratchCreateDesc.avx = avx;
              scratchCreateDesc.avy = avy;
              scratchCreateDesc.avz = avz;
              scratchCreateDesc.lockRotation = lockRotation;
              scratchCreateDesc.ccd = ccd;
              scratchCreateDesc.linearDamping = linearDamping;
              scratchCreateDesc.angularDamping = angularDamping;
              scratchCreateDesc.gravityScale = gravityScale;
              scratchCreateDesc.shapeKind = shapeKind;
              scratchCreateDesc.p0 = p0;
              scratchCreateDesc.p1 = p1;
              scratchCreateDesc.p2 = p2;
              scratchCreateDesc.friction = friction;
              scratchCreateDesc.restitution = restitution;
              scratchCreateDesc.density = density;
              scratchCreateDesc.isSensor = isSensor;
              scratchCreateDesc.categoryBits = category;
              scratchCreateDesc.maskBits = mask;

              const createIdx = physics.backend.queueCreateBody(scratchCreateDesc);
              rec = {
                handle: 0,
                entity,
                pendingCreateIndex: createIdx,
                bodyType: rbType,
                movedLastStep: false,
                prevX: px,
                prevY: py,
                prevZ: pz,
                prevQ: q.clone(),
                currX: px,
                currY: py,
                currZ: pz,
                currQ: q.clone(),
                lastSyncedX: px,
                lastSyncedY: py,
                lastSyncedZ: pz,
                lastSyncedQ: q,
                lastSyncedVx: vx,
                lastSyncedVy: vy,
                lastSyncedVz: vz,
                lastSyncedAvx: avx,
                lastSyncedAvy: avy,
                lastSyncedAvz: avz,
                lockRotation,
                ccd,
                linearDamping,
                angularDamping,
                gravityScale,
                shapeKind,
                p0,
                p1,
                p2,
                offsetX,
                offsetY,
                offsetZ,
                vertices,
                indices,
                heights,
                countX,
                countZ,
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
              if(needsCustomShapes3D(shapeKind, offsetX, offsetY, offsetZ, subShapes)) {
                physics.pendingCustomShapes.push(
                  buildPendingCustomShape3D(
                    entity, shapeKind, p0, p1, p2, offsetX, offsetY, offsetZ,
                    vertices, indices, heights, countX, countZ, subShapes,
                    friction, restitution, density, isSensor, category, mask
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
                Math.abs(p2 - rec.p2) > 1e-5 ||
                Math.abs(offsetX - rec.offsetX) > 1e-5 ||
                Math.abs(offsetY - rec.offsetY) > 1e-5 ||
                Math.abs(offsetZ - rec.offsetZ) > 1e-5 ||
                vertices !== rec.vertices ||
                indices !== rec.indices ||
                heights !== rec.heights ||
                countX !== rec.countX ||
                countZ !== rec.countZ ||
                subShapes !== rec.shapes ||
                isSensor !== rec.isSensor;
              const propsChanged =
                shapeChanged ||
                rbType !== rec.bodyType ||
                lockRotation !== rec.lockRotation ||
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
                scratchUpdateDesc.lockRotation = lockRotation;
                scratchUpdateDesc.ccd = ccd;
                scratchUpdateDesc.linearDamping = linearDamping;
                scratchUpdateDesc.angularDamping = angularDamping;
                scratchUpdateDesc.gravityScale = gravityScale;
                scratchUpdateDesc.shapeKind = shapeKind;
                scratchUpdateDesc.p0 = p0;
                scratchUpdateDesc.p1 = p1;
                scratchUpdateDesc.p2 = p2;
                scratchUpdateDesc.friction = friction;
                scratchUpdateDesc.restitution = restitution;
                scratchUpdateDesc.density = density;
                scratchUpdateDesc.isSensor = isSensor;
                scratchUpdateDesc.categoryBits = category;
                scratchUpdateDesc.maskBits = mask;
                scratchUpdateDesc.recreateShape = shapeChanged;
                physics.backend.queueUpdateBody(rec.handle, scratchUpdateDesc);
                rec.bodyType = rbType;
                rec.lockRotation = lockRotation;
                rec.ccd = ccd;
                rec.linearDamping = linearDamping;
                rec.angularDamping = angularDamping;
                rec.gravityScale = gravityScale;
                rec.shapeKind = shapeKind;
                rec.p0 = p0;
                rec.p1 = p1;
                rec.p2 = p2;
                rec.offsetX = offsetX;
                rec.offsetY = offsetY;
                rec.offsetZ = offsetZ;
                rec.vertices = vertices;
                rec.indices = indices;
                rec.heights = heights;
                rec.countX = countX;
                rec.countZ = countZ;
                rec.shapes = subShapes;
                rec.density = density;
                rec.friction = friction;
                rec.restitution = restitution;
                rec.isSensor = isSensor;
                rec.categoryBits = category >>> 0;
                rec.maskBits = mask >>> 0;
                if(shapeChanged && needsCustomShapes3D(shapeKind, offsetX, offsetY, offsetZ, subShapes)) {
                  physics.pendingCustomShapes.push(
                    buildPendingCustomShape3D(
                      entity, shapeKind, p0, p1, p2, offsetX, offsetY, offsetZ,
                      vertices, indices, heights, countX, countZ, subShapes,
                      friction, restitution, density, isSensor, category, mask
                    )
                  );
                }
              }

              const velChanged =
                Math.abs(vx - rec.lastSyncedVx) > 1e-5 ||
                Math.abs(vy - rec.lastSyncedVy) > 1e-5 ||
                Math.abs(vz - rec.lastSyncedVz) > 1e-5;
              const avelChanged =
                Math.abs(avx - rec.lastSyncedAvx) > 1e-5 ||
                Math.abs(avy - rec.lastSyncedAvy) > 1e-5 ||
                Math.abs(avz - rec.lastSyncedAvz) > 1e-5;
              const isTransformDriven = rbType === "kinematic" || rbType === "static";
              const tfX = posBuf[pOff]!;
              const tfY = posBuf[pOff + 1]!;
              const tfZ = posBuf[pOff + 2]!;
              const posChanged =
                teleport !== undefined ||
                (isTransformDriven &&
                  (Math.abs(tfX - rec.lastSyncedX) > 1e-5 ||
                    Math.abs(tfY - rec.lastSyncedY) > 1e-5 ||
                    Math.abs(tfZ - rec.lastSyncedZ) > 1e-5));
              const rotChanged =
                isTransformDriven &&
                quatChanged(rotBuf[rOff]!, rotBuf[rOff + 1]!, rotBuf[rOff + 2]!, rotBuf[rOff + 3]!, rec.lastSyncedQ);

              if(velChanged || avelChanged || posChanged || rotChanged) {
                const px = teleport ? teleport.x : (posChanged ? tfX : rec.currX);
                const py = teleport ? teleport.y : (posChanged ? tfY : rec.currY);
                const pz = teleport ? teleport.z : (posChanged ? tfZ : rec.currZ);
                let qx = posChanged || rotChanged ? rotBuf[rOff]! : rec.currQ.x;
                let qy = posChanged || rotChanged ? rotBuf[rOff + 1]! : rec.currQ.y;
                let qz = posChanged || rotChanged ? rotBuf[rOff + 2]! : rec.currQ.z;
                let qw = posChanged || rotChanged ? rotBuf[rOff + 3]! : rec.currQ.w;
                const qLen = Math.hypot(qx, qy, qz, qw);
                if(qLen > 1e-8) {
                  qx /= qLen;
                  qy /= qLen;
                  qz /= qLen;
                  qw /= qLen;
                } else {
                  qx = 0;
                  qy = 0;
                  qz = 0;
                  qw = 1;
                }
                physics.backend.queueSetBodyState(
                  rec.handle,
                  px,
                  py,
                  pz,
                  qx,
                  qy,
                  qz,
                  qw,
                  vx,
                  vy,
                  vz,
                  avx,
                  avy,
                  avz
                );
                if(teleport !== undefined) {
                  rec.prevX = px;
                  rec.prevY = py;
                  rec.prevZ = pz;
                  rec.prevQ.set(qx, qy, qz, qw);
                  scratch.teleportedRecords.push(rec);
                }
                rec.currX = px;
                rec.currY = py;
                rec.currZ = pz;
                rec.currQ.set(qx, qy, qz, qw);
                rec.lastSyncedX = px;
                rec.lastSyncedY = py;
                rec.lastSyncedZ = pz;
                rec.lastSyncedQ.set(qx, qy, qz, qw);
                rec.lastSyncedVx = vx;
                rec.lastSyncedVy = vy;
                rec.lastSyncedVz = vz;
                rec.lastSyncedAvx = avx;
                rec.lastSyncedAvy = avy;
                rec.lastSyncedAvz = avz;
              }
            }
          }
        }

        // Sync standalone static colliders (Collider3D without RigidBody3D)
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
          const colShapes = colCols.shape as ShapeKind3D[];
          const colP0 = colCols.p0 as Float32Array;
          const colP1 = colCols.p1 as Float32Array;
          const colP2 = colCols.p2 as Float32Array;
          const colDensity = colCols.density as Float32Array;
          const colOffX = colCols.offsetX as Float32Array;
          const colOffY = colCols.offsetY as Float32Array;
          const colOffZ = colCols.offsetZ as Float32Array;
          const colVerts = colCols.vertices as Array<Float32Array | null>;
          const colIdx = colCols.indices as Array<Uint32Array | null>;
          const colHeights = colCols.heights as Array<Float32Array | null>;
          const colCountX = colCols.countX as Int32Array;
          const colCountZ = colCols.countZ as Int32Array;
          const colSubShapes = colCols.shapes as Array<readonly Collider3DSubShape[] | null>;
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
            const p2 = colP2[i]!;
            const density = colDensity[i]!;
            const offsetX = colOffX[i]!;
            const offsetY = colOffY[i]!;
            const offsetZ = colOffZ[i]!;
            const vertices = colVerts[i] ?? null;
            const indices = colIdx[i] ?? null;
            const heights = colHeights[i] ?? null;
            const countX = colCountX[i]!;
            const countZ = colCountZ[i]!;
            const subShapes = colSubShapes[i] ?? null;
            const friction = fricBuf[i]!;
            const restitution = restBuf[i]!;
            const category = catBuf[i]!;
            const mask = maskBuf[i]!;

            let rec = physics.entityToBody.get(entity);
            if(!rec) {
              const px = teleport ? teleport.x : posBuf[pOff]!;
              const py = teleport ? teleport.y : posBuf[pOff + 1]!;
              const pz = teleport ? teleport.z : posBuf[pOff + 2]!;
              const qx = rotBuf[rOff]!;
              const qy = rotBuf[rOff + 1]!;
              const qz = rotBuf[rOff + 2]!;
              const qw = rotBuf[rOff + 3]!;
              scratchCreateDesc.entity = entity;
              scratchCreateDesc.type = "static";
              scratchCreateDesc.px = px;
              scratchCreateDesc.py = py;
              scratchCreateDesc.pz = pz;
              scratchCreateDesc.qx = qx;
              scratchCreateDesc.qy = qy;
              scratchCreateDesc.qz = qz;
              scratchCreateDesc.qw = qw;
              scratchCreateDesc.vx = 0;
              scratchCreateDesc.vy = 0;
              scratchCreateDesc.vz = 0;
              scratchCreateDesc.avx = 0;
              scratchCreateDesc.avy = 0;
              scratchCreateDesc.avz = 0;
              scratchCreateDesc.lockRotation = true;
              scratchCreateDesc.ccd = false;
              scratchCreateDesc.linearDamping = 0;
              scratchCreateDesc.angularDamping = 0;
              scratchCreateDesc.gravityScale = 0;
              scratchCreateDesc.shapeKind = shapeKind;
              scratchCreateDesc.p0 = p0;
              scratchCreateDesc.p1 = p1;
              scratchCreateDesc.p2 = p2;
              scratchCreateDesc.friction = friction;
              scratchCreateDesc.restitution = restitution;
              scratchCreateDesc.density = density;
              scratchCreateDesc.isSensor = isSensor;
              scratchCreateDesc.categoryBits = category;
              scratchCreateDesc.maskBits = mask;

              const createIdx = physics.backend.queueCreateBody(scratchCreateDesc);
              rec = {
                handle: 0,
                entity,
                pendingCreateIndex: createIdx,
                bodyType: "static",
                movedLastStep: false,
                prevX: px,
                prevY: py,
                prevZ: pz,
                prevQ: new Quat(qx, qy, qz, qw),
                currX: px,
                currY: py,
                currZ: pz,
                currQ: new Quat(qx, qy, qz, qw),
                lastSyncedX: px,
                lastSyncedY: py,
                lastSyncedZ: pz,
                lastSyncedQ: new Quat(qx, qy, qz, qw),
                lastSyncedVx: 0,
                lastSyncedVy: 0,
                lastSyncedVz: 0,
                lastSyncedAvx: 0,
                lastSyncedAvy: 0,
                lastSyncedAvz: 0,
                lockRotation: true,
                ccd: false,
                linearDamping: 0,
                angularDamping: 0,
                gravityScale: 0,
                shapeKind,
                p0,
                p1,
                p2,
                offsetX,
                offsetY,
                offsetZ,
                vertices,
                indices,
                heights,
                countX,
                countZ,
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
              if(needsCustomShapes3D(shapeKind, offsetX, offsetY, offsetZ, subShapes)) {
                physics.pendingCustomShapes.push(
                  buildPendingCustomShape3D(
                    entity, shapeKind, p0, p1, p2, offsetX, offsetY, offsetZ,
                    vertices, indices, heights, countX, countZ, subShapes,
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
                Math.abs(p2 - rec.p2) > 1e-5 ||
                Math.abs(offsetX - rec.offsetX) > 1e-5 ||
                Math.abs(offsetY - rec.offsetY) > 1e-5 ||
                Math.abs(offsetZ - rec.offsetZ) > 1e-5 ||
                vertices !== rec.vertices ||
                indices !== rec.indices ||
                heights !== rec.heights ||
                countX !== rec.countX ||
                countZ !== rec.countZ ||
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
                scratchUpdateDesc.lockRotation = true;
                scratchUpdateDesc.ccd = false;
                scratchUpdateDesc.linearDamping = 0;
                scratchUpdateDesc.angularDamping = 0;
                scratchUpdateDesc.gravityScale = 0;
                scratchUpdateDesc.shapeKind = shapeKind;
                scratchUpdateDesc.p0 = p0;
                scratchUpdateDesc.p1 = p1;
                scratchUpdateDesc.p2 = p2;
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
                rec.p2 = p2;
                rec.offsetX = offsetX;
                rec.offsetY = offsetY;
                rec.offsetZ = offsetZ;
                rec.vertices = vertices;
                rec.indices = indices;
                rec.heights = heights;
                rec.countX = countX;
                rec.countZ = countZ;
                rec.shapes = subShapes;
                rec.friction = friction;
                rec.restitution = restitution;
                rec.isSensor = isSensor;
                rec.categoryBits = category >>> 0;
                rec.maskBits = mask >>> 0;
                if(shapeChanged && needsCustomShapes3D(shapeKind, offsetX, offsetY, offsetZ, subShapes)) {
                  physics.pendingCustomShapes.push(
                    buildPendingCustomShape3D(
                      entity, shapeKind, p0, p1, p2, offsetX, offsetY, offsetZ,
                      vertices, indices, heights, countX, countZ, subShapes,
                      friction, restitution, density, isSensor, category, mask
                    )
                  );
                }
              }
              const tfX = posBuf[pOff]!;
              const tfY = posBuf[pOff + 1]!;
              const tfZ = posBuf[pOff + 2]!;
              const posChanged =
                teleport !== undefined ||
                Math.abs(tfX - rec.lastSyncedX) > 1e-5 ||
                Math.abs(tfY - rec.lastSyncedY) > 1e-5 ||
                Math.abs(tfZ - rec.lastSyncedZ) > 1e-5;
              if(posChanged) {
                const px = teleport ? teleport.x : tfX;
                const py = teleport ? teleport.y : tfY;
                const pz = teleport ? teleport.z : tfZ;
                physics.backend.queueSetBodyState(
                  rec.handle, px, py, pz,
                  rec.currQ.x, rec.currQ.y, rec.currQ.z, rec.currQ.w,
                  0, 0, 0, 0, 0, 0
                );
                rec.currX = px;
                rec.currY = py;
                rec.currZ = pz;
                rec.lastSyncedX = px;
                rec.lastSyncedY = py;
                rec.lastSyncedZ = pz;
              }
            }
          }
        }
        physics.clearPendingTeleports();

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
            const iz = physics.impulseZ[i]!;
            if(rec.handle !== 0) {
              physics.backend.queueApplyImpulse(rec.handle, ix, iy, iz);
            } else if(rec.pendingCreateIndex >= 0) {
              physics.backend.queueApplyImpulseCreated(rec.pendingCreateIndex, ix, iy, iz);
            }
          }
          physics.impulseCount = 0;
        }

        // Flush custom shapes (convex hulls, trimeshes, heightfields, offsets, compound sub-shapes)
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
              j.backendHandle = physics.backend.createJoint(toBackendJointDesc3D(j.desc, a.handle, b.handle));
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
                physics.backend.applyForce(rec.handle, act.fx, act.fy, act.fz);
                break;
              case "forceAtPoint":
                physics.backend.applyForceAtPoint(rec.handle, act.fx, act.fy, act.fz, act.px, act.py, act.pz);
                break;
              case "impulseAtPoint":
                physics.backend.applyImpulseAtPoint(rec.handle, act.ix, act.iy, act.iz, act.px, act.py, act.pz);
                break;
              case "torque":
                physics.backend.applyTorque(rec.handle, act.tx, act.ty, act.tz);
                break;
              case "angularImpulse":
                physics.backend.applyAngularImpulse(rec.handle, act.ix, act.iy, act.iz);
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
    ).named("Physics3DFeature::syncToPhysics").inSet(Physics3DSet);

    const stepAndSyncBack = system(
      {
        fixed: FixedTime,
        physics: mut(SpatialQuery3D),
        bodies: query({
          tf: mut(Transform),
          vel: mut(LinearVelocity3D),
          avel: mut(AngularVelocity3D)
        }).where(RigidBody3D),
        onContactStart: emit(CollisionStarted3D),
        onContactEnd: emit(CollisionEnded3D),
        onSensorEnter: emit(SensorEntered3D),
        onSensorExit: emit(SensorExited3D)
      },
      ({ fixed, physics, onContactStart, onContactEnd, onSensorEnter, onSensorExit }) => {
        const scratch = physics.scratch;
        const prevMoved = scratch.movedDynamicRecords;
        for(let i = 0; i < prevMoved.length; i++) {
          const rec = prevMoved[i]!;
          rec.prevX = rec.currX;
          rec.prevY = rec.currY;
          rec.prevZ = rec.currZ;
          rec.prevQ.copy(rec.currQ);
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
          rec.currX = b.px;
          rec.currY = b.py;
          rec.currZ = b.pz;
          rec.currQ.set(b.qx, b.qy, b.qz, b.qw);
          rec.lastSyncedX = b.px;
          rec.lastSyncedY = b.py;
          rec.lastSyncedZ = b.pz;
          rec.lastSyncedQ.set(b.qx, b.qy, b.qz, b.qw);
          rec.lastSyncedVx = b.vx;
          rec.lastSyncedVy = b.vy;
          rec.lastSyncedVz = b.vz;
          rec.lastSyncedAvx = b.avx;
          rec.lastSyncedAvy = b.avy;
          rec.lastSyncedAvz = b.avz;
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
            const velCols = arch.columns.get(LinearVelocity3D.id);
            const avelCols = arch.columns.get(AngularVelocity3D.id);
            if(!tfCols || !velCols || !avelCols) continue;

            const posBuf = tfCols.position as Float32Array;
            const rotBuf = tfCols.rotation as Float32Array;
            const pOff = row * 3;
            const rOff = row * 4;
            posBuf[pOff] = rec.currX;
            posBuf[pOff + 1] = rec.currY;
            posBuf[pOff + 2] = rec.currZ;
            rotBuf[rOff] = rec.currQ.x;
            rotBuf[rOff + 1] = rec.currQ.y;
            rotBuf[rOff + 2] = rec.currQ.z;
            rotBuf[rOff + 3] = rec.currQ.w;
            arch.markChanged(Transform.id, row, tick);

            const velBuf = velCols.value as Float32Array;
            velBuf[pOff] = rec.lastSyncedVx;
            velBuf[pOff + 1] = rec.lastSyncedVy;
            velBuf[pOff + 2] = rec.lastSyncedVz;
            arch.markChanged(LinearVelocity3D.id, row, tick);

            const avelBuf = avelCols.value as Float32Array;
            avelBuf[pOff] = rec.lastSyncedAvx;
            avelBuf[pOff + 1] = rec.lastSyncedAvy;
            avelBuf[pOff + 2] = rec.lastSyncedAvz;
            arch.markChanged(AngularVelocity3D.id, row, tick);
          }
        }

        emitPhysicsStepEvents(step, onContactStart, onContactEnd, onSensorEnter, onSensorExit);
      }
    ).named("Physics3DFeature::stepAndSyncBack").inSet(Physics3DSet).after(syncToPhysics);

    const interpolateTransforms = system(
      {
        fixed: FixedTime,
        physics: SpatialQuery3D,
        bodies: query({ tf: mut(Transform), rb: RigidBody3D })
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
          const rbCols = arch.columns.get(RigidBody3D.id);
          if(!tfCols || !rbCols || (rbCols.type as BodyType3D[])[row] !== "dynamic") continue;

          const posBuf = tfCols.position as Float32Array;
          const rotBuf = tfCols.rotation as Float32Array;
          const pOff = row * 3;
          const rOff = row * 4;
          posBuf[pOff] = rec.prevX + (rec.currX - rec.prevX) * alpha;
          posBuf[pOff + 1] = rec.prevY + (rec.currY - rec.prevY) * alpha;
          posBuf[pOff + 2] = rec.prevZ + (rec.currZ - rec.prevZ) * alpha;
          rec.prevQ.slerpInto(rec.currQ, alpha, scratchQuat);
          rotBuf[rOff] = scratchQuat.x;
          rotBuf[rOff + 1] = scratchQuat.y;
          rotBuf[rOff + 2] = scratchQuat.z;
          rotBuf[rOff + 3] = scratchQuat.w;
          arch.markChanged(Transform.id, row, tick);
        }
      }
    ).named("Physics3DFeature::interpolate");

    const debugDraw3D = system(
      {
        debug: PhysicsDebugDraw3D,
        physics: SpatialQuery3D
      },
      ({ debug, physics }) => {
        if(!debug.enabled || !ecsWorld.hasResource(Gizmos)) return;
        const gizmos = ecsWorld.requireResource(Gizmos);
        const sensorColor = Color.srgb(0.2, 0.85, 1.0);
        const dynamicColor = Color.srgb(0.2, 0.95, 0.35);
        const staticColor = Color.srgb(0.65, 0.72, 0.85);
        const jointColor = Color.srgb(1.0, 0.85, 0.2);

        function drawShape3D(
          cx: number,
          cy: number,
          cz: number,
          kind: ShapeKind3D,
          p0: number,
          p1: number,
          p2: number,
          ox: number,
          oy: number,
          oz: number,
          vertices: Float32Array | null,
          indices: Uint32Array | null,
          heights: Float32Array | null,
          countX: number,
          countZ: number,
          color: Color
        ): void {
          const wx = cx + ox;
          const wy = cy + oy;
          const wz = cz + oz;
          if(kind === "sphere") {
            gizmos.sphere({ x: wx, y: wy, z: wz }, p0, color);
          } else if(kind === "capsule") {
            const r = Math.max(0.01, p0);
            const hh = Math.max(0.01, p1);
            gizmos.sphere({ x: wx, y: wy + hh, z: wz }, r, color, 12);
            gizmos.sphere({ x: wx, y: wy - hh, z: wz }, r, color, 12);
            gizmos.box({ x: wx, y: wy, z: wz }, { x: r, y: hh, z: r }, color);
          } else if(kind === "trimesh" && vertices && indices && indices.length >= 3) {
            for(let t = 0; t + 2 < indices.length; t += 3) {
              const i0 = indices[t]! * 3;
              const i1 = indices[t + 1]! * 3;
              const i2 = indices[t + 2]! * 3;
              const a = { x: wx + vertices[i0]!, y: wy + vertices[i0 + 1]!, z: wz + vertices[i0 + 2]! };
              const b = { x: wx + vertices[i1]!, y: wy + vertices[i1 + 1]!, z: wz + vertices[i1 + 2]! };
              const c = { x: wx + vertices[i2]!, y: wy + vertices[i2 + 1]!, z: wz + vertices[i2 + 2]! };
              gizmos.line(a, b, color);
              gizmos.line(b, c, color);
              gizmos.line(c, a, color);
            }
          } else if(kind === "convexHull" && vertices && vertices.length >= 3) {
            let minX = Infinity, minY = Infinity, minZ = Infinity;
            let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
            for(let k = 0; k + 2 < vertices.length; k += 3) {
              const vx = vertices[k]!;
              const vy = vertices[k + 1]!;
              const vz = vertices[k + 2]!;
              if(vx < minX) minX = vx;
              if(vx > maxX) maxX = vx;
              if(vy < minY) minY = vy;
              if(vy > maxY) maxY = vy;
              if(vz < minZ) minZ = vz;
              if(vz > maxZ) maxZ = vz;
            }
            gizmos.box(
              { x: wx + (minX + maxX) * 0.5, y: wy + (minY + maxY) * 0.5, z: wz + (minZ + maxZ) * 0.5 },
              { x: Math.max(0.01, (maxX - minX) * 0.5), y: Math.max(0.01, (maxY - minY) * 0.5), z: Math.max(0.01, (maxZ - minZ) * 0.5) },
              color
            );
          } else if(kind === "heightfield" && heights && countX >= 2 && countZ >= 2) {
            const sx = Math.max(0.01, p0);
            const sy = Math.max(0.01, p1);
            const sz = Math.max(0.01, p2);
            for(let z = 0; z < countZ; z++) {
              for(let x = 0; x < countX; x++) {
                const h = heights[z * countX + x]! * sy;
                const p = { x: wx + x * sx, y: wy + h, z: wz + z * sz };
                if(x + 1 < countX) {
                  const h2 = heights[z * countX + (x + 1)]! * sy;
                  gizmos.line(p, { x: wx + (x + 1) * sx, y: wy + h2, z: wz + z * sz }, color);
                }
                if(z + 1 < countZ) {
                  const h2 = heights[(z + 1) * countX + x]! * sy;
                  gizmos.line(p, { x: wx + x * sx, y: wy + h2, z: wz + (z + 1) * sz }, color);
                }
              }
            }
          } else {
            gizmos.box({ x: wx, y: wy, z: wz }, { x: p0, y: p1, z: p2 }, color);
          }
        }

        for(const rec of physics.entityToBody.values()) {
          const color = rec.isSensor ? sensorColor : rec.bodyType === "dynamic" ? dynamicColor : staticColor;
          drawShape3D(
            rec.currX, rec.currY, rec.currZ,
            rec.shapeKind, rec.p0, rec.p1, rec.p2, rec.offsetX, rec.offsetY, rec.offsetZ,
            rec.vertices, rec.indices, rec.heights, rec.countX, rec.countZ,
            color
          );
          if(rec.shapes) {
            for(let i = 0; i < rec.shapes.length; i++) {
              const s = rec.shapes[i]!;
              drawShape3D(
                rec.currX, rec.currY, rec.currZ,
                s.shape, s.p0 ?? 0.5, s.p1 ?? 0.5, s.p2 ?? 0.5, s.offsetX ?? 0, s.offsetY ?? 0, s.offsetZ ?? 0,
                s.vertices ?? null, s.indices ?? null, s.heights ?? null, s.countX ?? 0, s.countZ ?? 0,
                s.isSensor ? sensorColor : color
              );
            }
          }
        }

        for(const j of physics.joints.values()) {
          const a = physics.entityToBody.get(j.desc.bodyA);
          const b = physics.entityToBody.get(j.desc.bodyB);
          if(a && b) {
            gizmos.line({ x: a.currX, y: a.currY, z: a.currZ }, { x: b.currX, y: b.currY, z: b.currZ }, jointColor);
          }
        }
      }
    ).named("Physics3DFeature::debugDraw");

    game
      .addSystem(FixedPostUpdate, syncToPhysics)
      .addSystem(FixedPostUpdate, stepAndSyncBack)
      .addSystem(Update, interpolateTransforms)
      .addSystem(Update, debugDraw3D.after(interpolateTransforms));
  }
}
