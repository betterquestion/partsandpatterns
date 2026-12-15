import type { Entity } from "partsandpatterns/ecs";
import type { NativeHostAddonsBinding } from "partsandpatterns/platform";
import {
  BATCH_CMD_APPLY_IMPULSE,
  BATCH_CMD_APPLY_IMPULSE_CREATED,
  BATCH_CMD_CREATE_BODY,
  BATCH_CMD_DESTROY_BODY,
  BATCH_CMD_SET_BODY_STATE,
  BATCH_CMD_UPDATE_BODY,
  encodeBodyType,
  EntityPairPool,
  ERR_BUFFER_TOO_SMALL,
  HeadlessHandleAllocator,
  HeadlessPairTracker,
  OP_ADD_SHAPE,
  OP_APPLY_ANGULAR_IMPULSE,
  OP_APPLY_FORCE,
  OP_APPLY_FORCE_AT_POINT,
  OP_APPLY_IMPULSE,
  OP_APPLY_IMPULSE_AT_POINT,
  OP_APPLY_TORQUE,
  OP_CLEAR_BODY_SHAPES,
  OP_CREATE_BODY,
  OP_CREATE_JOINT,
  OP_CREATE_WORLD,
  OP_DESTROY_BODY,
  OP_DESTROY_JOINT,
  OP_MOVE_CHARACTER,
  OP_OVERLAP_AABB,
  OP_RAYCAST,
  OP_RAYCAST_ALL,
  OP_SET_BODY_AWAKE,
  OP_SET_BODY_ENABLED,
  OP_SET_BODY_STATE,
  OP_SET_GRAVITY,
  OP_SHAPE_CAST,
  OP_UPDATE_BODY,
  PhysicsNativeChannel,
  SyncedBodyPool,
  type PhysicsBodyType,
  type PhysicsEntityPair,
  type PhysicsStepResult
} from "../../physics-shared/src/protocol.ts";

export type BodyType3D = PhysicsBodyType;
export type ShapeKind3D = "box" | "sphere" | "capsule" | "convexHull" | "trimesh" | "heightfield";

export interface ShapeDesc3D {
  readonly shapeKind: ShapeKind3D,
  readonly p0: number,
  readonly p1: number,
  readonly p2: number,
  readonly offsetX?: number,
  readonly offsetY?: number,
  readonly offsetZ?: number,
  readonly vertices?: Float32Array | null,
  readonly indices?: Uint32Array | null,
  readonly heights?: Float32Array | null,
  readonly countX?: number,
  readonly countZ?: number,
  readonly friction: number,
  readonly restitution: number,
  readonly density: number,
  readonly isSensor: boolean,
  readonly categoryBits: number,
  readonly maskBits: number
}

export type JointType3D = "distance" | "revolute" | "prismatic" | "weld" | "motor";

export interface JointBackendDesc3D {
  readonly type: JointType3D,
  readonly handleA: number,
  readonly handleB: number,
  readonly anchorAX?: number,
  readonly anchorAY?: number,
  readonly anchorAZ?: number,
  readonly anchorBX?: number,
  readonly anchorBY?: number,
  readonly anchorBZ?: number,
  readonly axisX?: number,
  readonly axisY?: number,
  readonly axisZ?: number,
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

export interface MoveCharacterOptions3D {
  readonly x: number,
  readonly y: number,
  readonly z: number,
  readonly radius: number,
  readonly halfLength?: number,
  readonly dx: number,
  readonly dy: number,
  readonly dz: number,
  readonly maxIterations?: number,
  readonly maskBits?: number,
  readonly excludeEntity?: Entity
}

export interface MoveCharacterResult3D {
  readonly x: number,
  readonly y: number,
  readonly z: number,
  readonly collided: boolean,
  readonly grounded: boolean,
  readonly hitNormalX: number,
  readonly hitNormalY: number,
  readonly hitNormalZ: number,
  readonly hitEntity: Entity | null
}

export interface BodyCreateDesc3D {
  readonly entity: Entity,
  readonly type: BodyType3D,
  readonly px: number,
  readonly py: number,
  readonly pz: number,
  readonly qx: number,
  readonly qy: number,
  readonly qz: number,
  readonly qw: number,
  readonly vx: number,
  readonly vy: number,
  readonly vz: number,
  readonly avx: number,
  readonly avy: number,
  readonly avz: number,
  readonly lockRotation: boolean,
  readonly ccd?: boolean,
  readonly linearDamping: number,
  readonly angularDamping: number,
  readonly gravityScale: number,
  readonly shapeKind: ShapeKind3D,
  readonly p0: number,
  readonly p1: number,
  readonly p2: number,
  readonly friction: number,
  readonly restitution: number,
  readonly density: number,
  readonly isSensor: boolean,
  readonly categoryBits: number,
  readonly maskBits: number
}

export interface BodyUpdateDesc3D {
  readonly type: BodyType3D,
  readonly lockRotation: boolean,
  readonly ccd?: boolean,
  readonly linearDamping: number,
  readonly angularDamping: number,
  readonly gravityScale: number,
  readonly shapeKind: ShapeKind3D,
  readonly p0: number,
  readonly p1: number,
  readonly p2: number,
  readonly friction: number,
  readonly restitution: number,
  readonly density: number,
  readonly isSensor: boolean,
  readonly categoryBits: number,
  readonly maskBits: number,
  readonly recreateShape: boolean
}

export interface SyncedBody3D {
  readonly handle: number,
  readonly px: number,
  readonly py: number,
  readonly pz: number,
  readonly qx: number,
  readonly qy: number,
  readonly qz: number,
  readonly qw: number,
  readonly vx: number,
  readonly vy: number,
  readonly vz: number,
  readonly avx: number,
  readonly avy: number,
  readonly avz: number
}

interface MutableSyncedBody3D {
  handle: number,
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  vx: number,
  vy: number,
  vz: number,
  avx: number,
  avy: number,
  avz: number
}

export type EntityPair3D = PhysicsEntityPair;
export type StepResult3D = PhysicsStepResult<SyncedBody3D>;

export interface RaycastHit3D {
  readonly entity: Entity,
  readonly x: number,
  readonly y: number,
  readonly z: number,
  readonly nx: number,
  readonly ny: number,
  readonly nz: number,
  readonly fraction: number
}

export type ShapeCastShape3D =
  | { readonly kind: "sphere", readonly radius: number }
  | { readonly kind: "box", readonly halfWidth: number, readonly halfHeight: number, readonly halfDepth: number };

export interface Physics3DBackend {
  readonly kind: "box3d" | "headless",
  createBody(desc: BodyCreateDesc3D): number,
  updateBody(handle: number, desc: BodyUpdateDesc3D): void,
  destroyBody(handle: number): void,
  setBodyState(
    handle: number,
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    vx: number,
    vy: number,
    vz: number,
    avx: number,
    avy: number,
    avz: number
  ): void,
  setGravity(gx: number, gy: number, gz: number): void,
  applyForce(handle: number, fx: number, fy: number, fz: number): void,
  applyForceAtPoint(handle: number, fx: number, fy: number, fz: number, px: number, py: number, pz: number): void,
  applyImpulse(handle: number, ix: number, iy: number, iz: number): void,
  applyImpulseAtPoint(handle: number, ix: number, iy: number, iz: number, px: number, py: number, pz: number): void,
  applyTorque(handle: number, tx: number, ty: number, tz: number): void,
  applyAngularImpulse(handle: number, ix: number, iy: number, iz: number): void,
  setBodyAwake(handle: number, awake: boolean): void,
  setBodyEnabled(handle: number, enabled: boolean): void,
  queueCreateBody(desc: BodyCreateDesc3D): number,
  queueUpdateBody(handle: number, desc: BodyUpdateDesc3D): void,
  queueDestroyBody(handle: number): void,
  queueSetBodyState(
    handle: number,
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    vx: number,
    vy: number,
    vz: number,
    avx: number,
    avy: number,
    avz: number
  ): void,
  queueApplyImpulse(handle: number, ix: number, iy: number, iz: number): void,
  queueApplyImpulseCreated(createIndex: number, ix: number, iy: number, iz: number): void,
  hasQueuedBatch(): boolean,
  flushBatch(): readonly number[],
  stepAndSync(dt: number, subSteps: number): StepResult3D,
  raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors?: boolean
  ): RaycastHit3D | null,
  raycastAll(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors?: boolean
  ): RaycastHit3D[],
  shapeCast(
    shape: ShapeCastShape3D,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors?: boolean
  ): RaycastHit3D | null,
  overlapPoint(px: number, py: number, pz: number, maskBits: number, includeSensors?: boolean): Entity[],
  overlapAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    maskBits: number,
    includeSensors?: boolean
  ): Entity[],
  clearBodyShapes(handle: number): void,
  addShape(handle: number, shape: ShapeDesc3D): void,
  createJoint(desc: JointBackendDesc3D): number,
  destroyJoint(jointHandle: number): void,
  moveCharacter(options: MoveCharacterOptions3D): MoveCharacterResult3D,
  destroy(): void
}

function encodeShapeKind3D(kind: ShapeKind3D): number {
  return kind === "sphere" ? 1 : kind === "capsule" ? 2 : 0;
}

function writeCreatePayload3D(v: DataView, base: number, desc: BodyCreateDesc3D): void {
  v.setFloat64(base + 0, desc.entity as unknown as number, true);
  v.setUint32(base + 8, encodeBodyType(desc.type), true);
  v.setFloat32(base + 12, desc.px, true);
  v.setFloat32(base + 16, desc.py, true);
  v.setFloat32(base + 20, desc.pz, true);
  v.setFloat32(base + 24, desc.qx, true);
  v.setFloat32(base + 28, desc.qy, true);
  v.setFloat32(base + 32, desc.qz, true);
  v.setFloat32(base + 36, desc.qw, true);
  v.setFloat32(base + 40, desc.vx, true);
  v.setFloat32(base + 44, desc.vy, true);
  v.setFloat32(base + 48, desc.vz, true);
  v.setFloat32(base + 52, desc.avx, true);
  v.setFloat32(base + 56, desc.avy, true);
  v.setFloat32(base + 60, desc.avz, true);
  v.setUint32(base + 64, (desc.lockRotation ? 1 : 0) | (desc.ccd ? 2 : 0), true);
  v.setFloat32(base + 68, desc.linearDamping, true);
  v.setFloat32(base + 72, desc.angularDamping, true);
  v.setFloat32(base + 76, desc.gravityScale, true);
  v.setUint32(base + 80, encodeShapeKind3D(desc.shapeKind), true);
  v.setFloat32(base + 84, desc.p0, true);
  v.setFloat32(base + 88, desc.p1, true);
  v.setFloat32(base + 92, desc.p2, true);
  v.setFloat32(base + 96, desc.friction, true);
  v.setFloat32(base + 100, desc.restitution, true);
  v.setFloat32(base + 104, desc.density, true);
  v.setUint32(base + 108, desc.isSensor ? 1 : 0, true);
  v.setUint32(base + 112, desc.categoryBits >>> 0, true);
  v.setUint32(base + 116, desc.maskBits >>> 0, true);
}

function writeUpdatePayload3D(v: DataView, base: number, handle: number, desc: BodyUpdateDesc3D): void {
  v.setUint32(base + 0, handle, true);
  v.setUint32(base + 4, encodeBodyType(desc.type), true);
  v.setUint32(base + 8, (desc.lockRotation ? 1 : 0) | (desc.ccd ? 2 : 0), true);
  v.setFloat32(base + 12, desc.linearDamping, true);
  v.setFloat32(base + 16, desc.angularDamping, true);
  v.setFloat32(base + 20, desc.gravityScale, true);
  v.setUint32(base + 24, encodeShapeKind3D(desc.shapeKind), true);
  v.setFloat32(base + 28, desc.p0, true);
  v.setFloat32(base + 32, desc.p1, true);
  v.setFloat32(base + 36, desc.p2, true);
  v.setFloat32(base + 40, desc.friction, true);
  v.setFloat32(base + 44, desc.restitution, true);
  v.setFloat32(base + 48, desc.density, true);
  v.setUint32(base + 52, desc.isSensor ? 1 : 0, true);
  v.setUint32(base + 56, desc.categoryBits >>> 0, true);
  v.setUint32(base + 60, desc.maskBits >>> 0, true);
  v.setUint32(base + 64, desc.recreateShape ? 1 : 0, true);
}

function createSyncedBody3D(): MutableSyncedBody3D {
  return {
    handle: 0,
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
    avz: 0
  };
}

export class NativeBox3DBackend implements Physics3DBackend {
  readonly kind = "box3d" as const;
  private readonly channel: PhysicsNativeChannel;
  private readonly worldId: number;
  private readonly createdHandles: number[] = [];
  private readonly bodyPool = new SyncedBodyPool<MutableSyncedBody3D>(createSyncedBody3D);
  private readonly contactBegins = new EntityPairPool();
  private readonly contactEnds = new EntityPairPool();
  private readonly sensorBegins = new EntityPairPool();
  private readonly sensorEnds = new EntityPairPool();
  private readonly stepResult: StepResult3D;
  private destroyed = false;

  constructor(
    addons: NativeHostAddonsBinding,
    gx: number,
    gy: number,
    gz: number,
    initialOutBufBytes = 512 * 1024
  ) {
    this.channel = new PhysicsNativeChannel("physics3d", "Box3D", addons, initialOutBufBytes);
    this.stepResult = {
      createdHandles: this.createdHandles,
      bodies: this.bodyPool.items,
      contactBegins: this.contactBegins.items,
      contactEnds: this.contactEnds.items,
      sensorBegins: this.sensorBegins.items,
      sensorEnds: this.sensorEnds.items
    };
    this.channel.cmdView.setFloat32(0, gx, true);
    this.channel.cmdView.setFloat32(4, gy, true);
    this.channel.cmdView.setFloat32(8, gz, true);
    const n = addons.invoke("physics3d", OP_CREATE_WORLD, this.channel.cmdU8_12, this.channel.outBuf);
    if(n < 4) {
      throw new Error(`Box3D OP_CREATE_WORLD failed (code ${n})`);
    }
    this.worldId = this.channel.outView.getUint32(0, true);
  }

  createBody(desc: BodyCreateDesc3D): number {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    writeCreatePayload3D(v, 4, desc);
    const n = this.channel.addons.invoke("physics3d", OP_CREATE_BODY, this.channel.cmdU8_124, this.channel.outBuf);
    if(n < 4) {
      throw new Error(`Box3D OP_CREATE_BODY failed (code ${n})`);
    }
    return this.channel.outView.getUint32(0, true);
  }

  updateBody(handle: number, desc: BodyUpdateDesc3D): void {
    this.channel.cmdView.setUint32(0, this.worldId, true);
    writeUpdatePayload3D(this.channel.cmdView, 4, handle, desc);
    const rc = this.channel.addons.invoke("physics3d", OP_UPDATE_BODY, this.channel.cmdU8_72, null);
    this.channel.assertOk("OP_UPDATE_BODY", rc);
  }

  destroyBody(handle: number): void {
    this.channel.cmdView.setUint32(0, this.worldId, true);
    this.channel.cmdView.setUint32(4, handle, true);
    const rc = this.channel.addons.invoke("physics3d", OP_DESTROY_BODY, this.channel.cmdU8_8, null);
    this.channel.assertOk("OP_DESTROY_BODY", rc);
  }

  setBodyState(
    handle: number,
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    vx: number,
    vy: number,
    vz: number,
    avx: number,
    avy: number,
    avz: number
  ): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, px, true);
    v.setFloat32(12, py, true);
    v.setFloat32(16, pz, true);
    v.setFloat32(20, qx, true);
    v.setFloat32(24, qy, true);
    v.setFloat32(28, qz, true);
    v.setFloat32(32, qw, true);
    v.setFloat32(36, vx, true);
    v.setFloat32(40, vy, true);
    v.setFloat32(44, vz, true);
    v.setFloat32(48, avx, true);
    v.setFloat32(52, avy, true);
    v.setFloat32(56, avz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_SET_BODY_STATE, this.channel.cmdU8_60, null);
    this.channel.assertOk("OP_SET_BODY_STATE", rc);
  }

  applyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, ix, true);
    v.setFloat32(12, iy, true);
    v.setFloat32(16, iz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_APPLY_IMPULSE, this.channel.cmdU8_20, null);
    this.channel.assertOk("OP_APPLY_IMPULSE", rc);
  }

  queueCreateBody(desc: BodyCreateDesc3D): number {
    const createIndex = this.channel.batchCreateCount++;
    const off = this.channel.ensureBatchSpace(124);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_CREATE_BODY, true);
    writeCreatePayload3D(v, off + 4, desc);
    return createIndex;
  }

  queueUpdateBody(handle: number, desc: BodyUpdateDesc3D): void {
    const off = this.channel.ensureBatchSpace(72);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_UPDATE_BODY, true);
    writeUpdatePayload3D(v, off + 4, handle, desc);
  }

  queueDestroyBody(handle: number): void {
    const off = this.channel.ensureBatchSpace(8);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_DESTROY_BODY, true);
    v.setUint32(off + 4, handle, true);
  }

  queueSetBodyState(
    handle: number,
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    vx: number,
    vy: number,
    vz: number,
    avx: number,
    avy: number,
    avz: number
  ): void {
    const off = this.channel.ensureBatchSpace(60);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_SET_BODY_STATE, true);
    v.setUint32(off + 4, handle, true);
    v.setFloat32(off + 8, px, true);
    v.setFloat32(off + 12, py, true);
    v.setFloat32(off + 16, pz, true);
    v.setFloat32(off + 20, qx, true);
    v.setFloat32(off + 24, qy, true);
    v.setFloat32(off + 28, qz, true);
    v.setFloat32(off + 32, qw, true);
    v.setFloat32(off + 36, vx, true);
    v.setFloat32(off + 40, vy, true);
    v.setFloat32(off + 44, vz, true);
    v.setFloat32(off + 48, avx, true);
    v.setFloat32(off + 52, avy, true);
    v.setFloat32(off + 56, avz, true);
  }

  queueApplyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const off = this.channel.ensureBatchSpace(20);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_APPLY_IMPULSE, true);
    v.setUint32(off + 4, handle, true);
    v.setFloat32(off + 8, ix, true);
    v.setFloat32(off + 12, iy, true);
    v.setFloat32(off + 16, iz, true);
  }

  queueApplyImpulseCreated(createIndex: number, ix: number, iy: number, iz: number): void {
    const off = this.channel.ensureBatchSpace(20);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_APPLY_IMPULSE_CREATED, true);
    v.setUint32(off + 4, createIndex, true);
    v.setFloat32(off + 8, ix, true);
    v.setFloat32(off + 12, iy, true);
    v.setFloat32(off + 16, iz, true);
  }

  hasQueuedBatch(): boolean {
    return this.channel.batchCmdCount > 0;
  }

  flushBatch(): readonly number[] {
    return this.channel.flushCommands(this.worldId, this.createdHandles);
  }

  stepAndSync(dt: number, subSteps: number): StepResult3D {
    this.channel.invokeBatchStep(this.worldId, dt, subSteps);
    const o = this.channel.outView;
    const createdCount = o.getUint32(0, true);
    const bodyCount = o.getUint32(4, true);
    const cbCount = o.getUint32(8, true);
    const ceCount = o.getUint32(12, true);
    const sbCount = o.getUint32(16, true);
    const seCount = o.getUint32(20, true);

    let cursor = 24;
    this.createdHandles.length = 0;
    for(let i = 0; i < createdCount; i++) {
      this.createdHandles.push(o.getUint32(cursor, true));
      cursor += 4;
    }

    this.bodyPool.reset();
    for(let i = 0; i < bodyCount; i++) {
      const slot = this.bodyPool.acquire();
      slot.handle = o.getUint32(cursor, true);
      slot.px = o.getFloat32(cursor + 4, true);
      slot.py = o.getFloat32(cursor + 8, true);
      slot.pz = o.getFloat32(cursor + 12, true);
      slot.qx = o.getFloat32(cursor + 16, true);
      slot.qy = o.getFloat32(cursor + 20, true);
      slot.qz = o.getFloat32(cursor + 24, true);
      slot.qw = o.getFloat32(cursor + 28, true);
      slot.vx = o.getFloat32(cursor + 32, true);
      slot.vy = o.getFloat32(cursor + 36, true);
      slot.vz = o.getFloat32(cursor + 40, true);
      slot.avx = o.getFloat32(cursor + 44, true);
      slot.avy = o.getFloat32(cursor + 48, true);
      slot.avz = o.getFloat32(cursor + 52, true);
      cursor += 56;
    }

    cursor = this.channel.readContactBegins3D(cursor, cbCount, this.contactBegins);
    cursor = this.channel.readPairs(cursor, ceCount, this.contactEnds);
    cursor = this.channel.readPairs(cursor, sbCount, this.sensorBegins);
    this.channel.readPairs(cursor, seCount, this.sensorEnds);
    return this.stepResult;
  }

  setGravity(gx: number, gy: number, gz: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, gx, true);
    v.setFloat32(8, gy, true);
    v.setFloat32(12, gz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_SET_GRAVITY, this.channel.cmdU8_16, null);
    this.channel.assertOk("OP_SET_GRAVITY", rc);
  }

  applyForce(handle: number, fx: number, fy: number, fz: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, fx, true);
    v.setFloat32(12, fy, true);
    v.setFloat32(16, fz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_APPLY_FORCE, this.channel.cmdU8_20, null);
    this.channel.assertOk("OP_APPLY_FORCE", rc);
  }

  applyForceAtPoint(handle: number, fx: number, fy: number, fz: number, px: number, py: number, pz: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, fx, true);
    v.setFloat32(12, fy, true);
    v.setFloat32(16, fz, true);
    v.setFloat32(20, px, true);
    v.setFloat32(24, py, true);
    v.setFloat32(28, pz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_APPLY_FORCE_AT_POINT, this.channel.cmdU8_32, null);
    this.channel.assertOk("OP_APPLY_FORCE_AT_POINT", rc);
  }

  applyImpulseAtPoint(handle: number, ix: number, iy: number, iz: number, px: number, py: number, pz: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, ix, true);
    v.setFloat32(12, iy, true);
    v.setFloat32(16, iz, true);
    v.setFloat32(20, px, true);
    v.setFloat32(24, py, true);
    v.setFloat32(28, pz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_APPLY_IMPULSE_AT_POINT, this.channel.cmdU8_32, null);
    this.channel.assertOk("OP_APPLY_IMPULSE_AT_POINT", rc);
  }

  applyTorque(handle: number, tx: number, ty: number, tz: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, tx, true);
    v.setFloat32(12, ty, true);
    v.setFloat32(16, tz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_APPLY_TORQUE, this.channel.cmdU8_20, null);
    this.channel.assertOk("OP_APPLY_TORQUE", rc);
  }

  applyAngularImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, ix, true);
    v.setFloat32(12, iy, true);
    v.setFloat32(16, iz, true);
    const rc = this.channel.addons.invoke("physics3d", OP_APPLY_ANGULAR_IMPULSE, this.channel.cmdU8_20, null);
    this.channel.assertOk("OP_APPLY_ANGULAR_IMPULSE", rc);
  }

  setBodyAwake(handle: number, awake: boolean): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setUint32(8, awake ? 1 : 0, true);
    const rc = this.channel.addons.invoke("physics3d", OP_SET_BODY_AWAKE, this.channel.cmdU8_12, null);
    this.channel.assertOk("OP_SET_BODY_AWAKE", rc);
  }

  setBodyEnabled(handle: number, enabled: boolean): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setUint32(8, enabled ? 1 : 0, true);
    const rc = this.channel.addons.invoke("physics3d", OP_SET_BODY_ENABLED, this.channel.cmdU8_12, null);
    this.channel.assertOk("OP_SET_BODY_ENABLED", rc);
  }

  raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit3D | null {
    const len = Math.hypot(dx, dy, dz);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, ox, true);
    v.setFloat32(8, oy, true);
    v.setFloat32(12, oz, true);
    v.setFloat32(16, ndx * maxDist, true);
    v.setFloat32(20, ndy * maxDist, true);
    v.setFloat32(24, ndz * maxDist, true);
    v.setUint32(28, maskBits >>> 0, true);
    v.setUint32(32, includeSensors ? 1 : 0, true);
    const n = this.channel.addons.invoke("physics3d", OP_RAYCAST, this.channel.cmdU8_36, this.channel.outBuf);
    this.channel.assertOk("OP_RAYCAST", n);
    if(n < 4 || this.channel.outView.getUint32(0, true) === 0) return null;
    const o = this.channel.outView;
    return {
      entity: o.getFloat64(4, true) as unknown as Entity,
      x: o.getFloat32(12, true),
      y: o.getFloat32(16, true),
      z: o.getFloat32(20, true),
      nx: o.getFloat32(24, true),
      ny: o.getFloat32(28, true),
      nz: o.getFloat32(32, true),
      fraction: o.getFloat32(36, true)
    };
  }

  overlapPoint(px: number, py: number, pz: number, maskBits: number, includeSensors = false): Entity[] {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, px, true);
    v.setFloat32(8, py, true);
    v.setFloat32(12, pz, true);
    v.setUint32(16, maskBits >>> 0, true);
    v.setUint32(20, includeSensors ? 1 : 0, true);
    return this.channel.readOverlapEntities(this.worldId, this.channel.cmdU8_24);
  }

  raycastAll(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit3D[] {
    const len = Math.hypot(dx, dy, dz);
    if(len < 1e-8 || maxDist <= 0) return [];
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, ox, true);
    v.setFloat32(8, oy, true);
    v.setFloat32(12, oz, true);
    v.setFloat32(16, ndx * maxDist, true);
    v.setFloat32(20, ndy * maxDist, true);
    v.setFloat32(24, ndz * maxDist, true);
    v.setUint32(28, maskBits >>> 0, true);
    v.setUint32(32, includeSensors ? 1 : 0, true);
    let n = this.channel.addons.invoke("physics3d", OP_RAYCAST_ALL, this.channel.cmdU8_36, this.channel.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      this.channel.growOutBuf(this.channel.outView.getUint32(0, true));
      n = this.channel.addons.invoke("physics3d", OP_RAYCAST_ALL, this.channel.cmdU8_36, this.channel.outBuf);
    }
    this.channel.assertOk("OP_RAYCAST_ALL", n);
    if(n < 4) return [];
    const o = this.channel.outView;
    const count = o.getUint32(0, true);
    const hits: RaycastHit3D[] = [];
    let off = 4;
    for(let i = 0; i < count; i++) {
      hits.push({
        entity: o.getFloat64(off, true) as unknown as Entity,
        x: o.getFloat32(off + 8, true),
        y: o.getFloat32(off + 12, true),
        z: o.getFloat32(off + 16, true),
        nx: o.getFloat32(off + 20, true),
        ny: o.getFloat32(off + 24, true),
        nz: o.getFloat32(off + 28, true),
        fraction: o.getFloat32(off + 32, true)
      });
      off += 36;
    }
    return hits;
  }

  shapeCast(
    shape: ShapeCastShape3D,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit3D | null {
    const len = Math.hypot(dx, dy, dz);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, shape.kind === "sphere" ? 1 : 0, true);
    v.setFloat32(8, shape.kind === "sphere" ? shape.radius : shape.halfWidth, true);
    v.setFloat32(12, shape.kind === "sphere" ? 0 : shape.halfHeight, true);
    v.setFloat32(16, shape.kind === "sphere" ? 0 : shape.halfDepth, true);
    v.setFloat32(20, ox, true);
    v.setFloat32(24, oy, true);
    v.setFloat32(28, oz, true);
    v.setFloat32(32, ndx * maxDist, true);
    v.setFloat32(36, ndy * maxDist, true);
    v.setFloat32(40, ndz * maxDist, true);
    v.setUint32(44, maskBits >>> 0, true);
    v.setUint32(48, includeSensors ? 1 : 0, true);
    const n = this.channel.addons.invoke("physics3d", OP_SHAPE_CAST, this.channel.cmdU8_52, this.channel.outBuf);
    this.channel.assertOk("OP_SHAPE_CAST", n);
    if(n < 4 || this.channel.outView.getUint32(0, true) === 0) return null;
    const o = this.channel.outView;
    return {
      entity: o.getFloat64(4, true) as unknown as Entity,
      x: o.getFloat32(12, true),
      y: o.getFloat32(16, true),
      z: o.getFloat32(20, true),
      nx: o.getFloat32(24, true),
      ny: o.getFloat32(28, true),
      nz: o.getFloat32(32, true),
      fraction: o.getFloat32(36, true)
    };
  }

  overlapAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    maskBits: number,
    includeSensors = false
  ): Entity[] {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, Math.min(minX, maxX), true);
    v.setFloat32(8, Math.min(minY, maxY), true);
    v.setFloat32(12, Math.min(minZ, maxZ), true);
    v.setFloat32(16, Math.max(minX, maxX), true);
    v.setFloat32(20, Math.max(minY, maxY), true);
    v.setFloat32(24, Math.max(minZ, maxZ), true);
    v.setUint32(28, maskBits >>> 0, true);
    v.setUint32(32, includeSensors ? 1 : 0, true);
    return this.channel.readOverlapEntities(this.worldId, this.channel.cmdU8_36, OP_OVERLAP_AABB, "OP_OVERLAP_AABB");
  }

  clearBodyShapes(handle: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle >>> 0, true);
    const n = this.channel.addons.invoke("physics3d", OP_CLEAR_BODY_SHAPES, this.channel.cmdU8_8, this.channel.outBuf);
    this.channel.assertOk("OP_CLEAR_BODY_SHAPES", n);
  }

  addShape(handle: number, shape: ShapeDesc3D): void {
    const kindCode =
      shape.shapeKind === "sphere" ? 1
        : shape.shapeKind === "capsule" ? 2
          : shape.shapeKind === "convexHull" ? 3
            : shape.shapeKind === "trimesh" ? 4
              : shape.shapeKind === "heightfield" ? 5
                : 0;
    let countA = 0;
    let countB = 0;
    let extraBytes = 0;
    if(kindCode === 3 && shape.vertices) {
      countA = Math.floor(shape.vertices.length / 3);
      extraBytes = countA * 12;
    } else if(kindCode === 4 && shape.vertices && shape.indices) {
      countA = Math.floor(shape.vertices.length / 3);
      countB = shape.indices.length;
      extraBytes = countA * 12 + countB * 4;
    } else if(kindCode === 5 && shape.heights) {
      countA = shape.countX ?? 0;
      countB = shape.countZ ?? 0;
      extraBytes = countA * countB * 4;
    }

    const buf = new ArrayBuffer(68 + extraBytes);
    const v = new DataView(buf);
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle >>> 0, true);
    v.setUint32(8, kindCode, true);
    v.setFloat32(12, shape.p0, true);
    v.setFloat32(16, shape.p1, true);
    v.setFloat32(20, shape.p2, true);
    v.setFloat32(24, shape.offsetX ?? 0, true);
    v.setFloat32(28, shape.offsetY ?? 0, true);
    v.setFloat32(32, shape.offsetZ ?? 0, true);
    v.setFloat32(36, shape.friction, true);
    v.setFloat32(40, shape.restitution, true);
    v.setFloat32(44, shape.density, true);
    v.setUint32(48, shape.isSensor ? 1 : 0, true);
    v.setUint32(52, shape.categoryBits >>> 0, true);
    v.setUint32(56, shape.maskBits >>> 0, true);
    v.setUint32(60, countA >>> 0, true);
    v.setUint32(64, countB >>> 0, true);

    let off = 68;
    if((kindCode === 3 || kindCode === 4) && shape.vertices) {
      for(let i = 0; i < countA * 3; i++) {
        v.setFloat32(off, shape.vertices[i]!, true);
        off += 4;
      }
      if(kindCode === 4 && shape.indices) {
        for(let i = 0; i < countB; i++) {
          v.setUint32(off, shape.indices[i]! >>> 0, true);
          off += 4;
        }
      }
    } else if(kindCode === 5 && shape.heights) {
      const total = countA * countB;
      for(let i = 0; i < total; i++) {
        v.setFloat32(off, shape.heights[i]!, true);
        off += 4;
      }
    }

    const n = this.channel.addons.invoke("physics3d", OP_ADD_SHAPE, new Uint8Array(buf), this.channel.outBuf);
    this.channel.assertOk("OP_ADD_SHAPE", n);
  }

  createJoint(desc: JointBackendDesc3D): number {
    const buf = new ArrayBuffer(76);
    const v = new DataView(buf);
    const jtype =
      desc.type === "distance" ? 0
        : desc.type === "revolute" ? 1
          : desc.type === "prismatic" ? 2
            : desc.type === "weld" ? 3
              : 4;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, jtype, true);
    v.setUint32(8, desc.handleA >>> 0, true);
    v.setUint32(12, desc.handleB >>> 0, true);
    v.setFloat32(16, desc.anchorAX ?? 0, true);
    v.setFloat32(20, desc.anchorAY ?? 0, true);
    v.setFloat32(24, desc.anchorAZ ?? 0, true);
    v.setFloat32(28, desc.anchorBX ?? 0, true);
    v.setFloat32(32, desc.anchorBY ?? 0, true);
    v.setFloat32(36, desc.anchorBZ ?? 0, true);
    v.setFloat32(40, desc.axisX ?? 1, true);
    v.setFloat32(44, desc.axisY ?? 0, true);
    v.setFloat32(48, desc.axisZ ?? 0, true);
    if(desc.type === "distance") {
      v.setFloat32(52, desc.length ?? 1, true);
      v.setFloat32(56, desc.minLength ?? 0.01, true);
      v.setFloat32(60, desc.maxLength ?? (desc.length ?? 1), true);
      v.setFloat32(64, desc.hertz ?? 0, true);
      v.setFloat32(68, desc.dampingRatio ?? 0.5, true);
    } else if(desc.type === "revolute") {
      v.setFloat32(52, desc.lowerLimit ?? 0, true);
      v.setFloat32(56, desc.upperLimit ?? 0, true);
      v.setFloat32(60, desc.motorSpeed ?? 0, true);
      v.setFloat32(64, desc.maxMotorTorque ?? 100, true);
      v.setFloat32(68, 0, true);
    } else if(desc.type === "prismatic") {
      v.setFloat32(52, desc.lowerLimit ?? 0, true);
      v.setFloat32(56, desc.upperLimit ?? 0, true);
      v.setFloat32(60, desc.motorSpeed ?? 0, true);
      v.setFloat32(64, desc.maxMotorForce ?? 100, true);
      v.setFloat32(68, 0, true);
    } else if(desc.type === "weld") {
      v.setFloat32(52, desc.hertz ?? 0, true);
      v.setFloat32(56, desc.angularHertz ?? 0, true);
      v.setFloat32(60, desc.dampingRatio ?? 1, true);
      v.setFloat32(64, desc.angularDampingRatio ?? 1, true);
      v.setFloat32(68, 0, true);
    } else {
      v.setFloat32(52, 0, true);
      v.setFloat32(56, desc.maxMotorForce ?? 100, true);
      v.setFloat32(60, desc.maxMotorTorque ?? 100, true);
      v.setFloat32(64, 0, true);
      v.setFloat32(68, 0, true);
    }
    const flags =
      (desc.collideConnected ? 1 : 0) |
      (desc.enableLimit ? 2 : 0) |
      (desc.enableMotor ? 4 : 0) |
      (desc.enableSpring ? 8 : 0);
    v.setUint32(72, flags, true);
    const n = this.channel.addons.invoke("physics3d", OP_CREATE_JOINT, new Uint8Array(buf), this.channel.outBuf);
    this.channel.assertOk("OP_CREATE_JOINT", n);
    return this.channel.outView.getUint32(0, true);
  }

  destroyJoint(jointHandle: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, jointHandle >>> 0, true);
    const n = this.channel.addons.invoke("physics3d", OP_DESTROY_JOINT, this.channel.cmdU8_8, this.channel.outBuf);
    this.channel.assertOk("OP_DESTROY_JOINT", n);
  }

  moveCharacter(options: MoveCharacterOptions3D): MoveCharacterResult3D {
    const buf = new ArrayBuffer(52);
    const v = new DataView(buf);
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, options.x, true);
    v.setFloat32(8, options.y, true);
    v.setFloat32(12, options.z, true);
    v.setFloat32(16, options.radius, true);
    v.setFloat32(20, options.halfLength ?? 0, true);
    v.setFloat32(24, options.dx, true);
    v.setFloat32(28, options.dy, true);
    v.setFloat32(32, options.dz, true);
    v.setUint32(36, (options.maxIterations ?? 4) >>> 0, true);
    v.setUint32(40, (options.maskBits ?? 0xffffffff) >>> 0, true);
    v.setFloat64(44, options.excludeEntity ? (options.excludeEntity as unknown as number) : 0, true);
    const n = this.channel.addons.invoke("physics3d", OP_MOVE_CHARACTER, new Uint8Array(buf), this.channel.outBuf);
    this.channel.assertOk("OP_MOVE_CHARACTER", n);
    const o = this.channel.outView;
    const outFlags = o.getUint32(12, true);
    const hitEnt = o.getFloat64(28, true);
    return {
      x: o.getFloat32(0, true),
      y: o.getFloat32(4, true),
      z: o.getFloat32(8, true),
      collided: (outFlags & 1) !== 0,
      grounded: (outFlags & 2) !== 0,
      hitNormalX: o.getFloat32(16, true),
      hitNormalY: o.getFloat32(20, true),
      hitNormalZ: o.getFloat32(24, true),
      hitEntity: hitEnt > 0 ? (hitEnt as unknown as Entity) : null
    };
  }

  destroy(): void {
    if(this.destroyed) return;
    this.destroyed = true;
    this.channel.destroyWorld(this.worldId);
  }
}

interface HeadlessBody3D {
  handle: number,
  listIndex: number,
  entity: Entity,
  type: BodyType3D,
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  vx: number,
  vy: number,
  vz: number,
  avx: number,
  avy: number,
  avz: number,
  lockRotation: boolean,
  ccd: boolean,
  awake: boolean,
  enabled: boolean,
  fx: number,
  fy: number,
  fz: number,
  tx: number,
  ty: number,
  tz: number,
  invInertia: number,
  linearDamping: number,
  angularDamping: number,
  gravityScale: number,
  hx: number,
  hy: number,
  hz: number,
  friction: number,
  restitution: number,
  invMass: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number,
  dirty: boolean
}

type HeadlessBatchOp3D =
  | { readonly kind: "create", readonly desc: BodyCreateDesc3D }
  | { readonly kind: "destroy", readonly handle: number }
  | { readonly kind: "update", readonly handle: number, readonly desc: BodyUpdateDesc3D }
  | {
    readonly kind: "setState",
    readonly handle: number,
    readonly px: number,
    readonly py: number,
    readonly pz: number,
    readonly qx: number,
    readonly qy: number,
    readonly qz: number,
    readonly qw: number,
    readonly vx: number,
    readonly vy: number,
    readonly vz: number,
    readonly avx: number,
    readonly avy: number,
    readonly avz: number
  }
  | { readonly kind: "impulse", readonly handle: number, readonly ix: number, readonly iy: number, readonly iz: number }
  | { readonly kind: "impulseCreated", readonly createIndex: number, readonly ix: number, readonly iy: number, readonly iz: number };

const scratchNormQuat = { qx: 0, qy: 0, qz: 0, qw: 1 };
const scratchRotVec = { x: 0, y: 0, z: 0 };

function normalizeQuat3DInto(qx: number, qy: number, qz: number, qw: number): void {
  if(!Number.isFinite(qx) || !Number.isFinite(qy) || !Number.isFinite(qz) || !Number.isFinite(qw)) {
    scratchNormQuat.qx = 0;
    scratchNormQuat.qy = 0;
    scratchNormQuat.qz = 0;
    scratchNormQuat.qw = 1;
    return;
  }
  const len = Math.hypot(qx, qy, qz, qw);
  if(len < 1e-8) {
    scratchNormQuat.qx = 0;
    scratchNormQuat.qy = 0;
    scratchNormQuat.qz = 0;
    scratchNormQuat.qw = 1;
    return;
  }
  const inv = 1 / len;
  scratchNormQuat.qx = qx * inv;
  scratchNormQuat.qy = qy * inv;
  scratchNormQuat.qz = qz * inv;
  scratchNormQuat.qw = qw * inv;
}

function rotateVecByQuatInto(
  vx: number,
  vy: number,
  vz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number
): void {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  scratchRotVec.x = vx + qw * tx + (qy * tz - qz * ty);
  scratchRotVec.y = vy + qw * ty + (qz * tx - qx * tz);
  scratchRotVec.z = vz + qw * tz + (qx * ty - qy * tx);
}

function computeExtents3D(shapeKind: ShapeKind3D, p0: number, p1: number, p2: number): { hx: number, hy: number, hz: number } {
  const hx = Math.max(0.001, p0);
  const hy = shapeKind === "sphere"
    ? hx
    : shapeKind === "capsule"
      ? Math.max(0.001, p0 + p1)
      : Math.max(0.001, p1);
  const hz = shapeKind === "box" ? Math.max(0.001, p2) : hx;
  return { hx, hy, hz };
}

/** Deterministic pure-TS 3D physics backend for headless unit tests without the native host. */
export class HeadlessPhysics3DBackend implements Physics3DBackend {
  readonly kind = "headless" as const;
  private gx: number;
  private gy: number;
  private gz: number;
  private readonly bodies = new Map<number, HeadlessBody3D>();
  private readonly bodyList: HeadlessBody3D[] = [];
  private readonly joints = new Map<number, JointBackendDesc3D>();
  private nextJointHandle = 1;
  private readonly handleAlloc = new HeadlessHandleAllocator();
  private readonly pairTracker = new HeadlessPairTracker();
  private readonly batchQueue: HeadlessBatchOp3D[] = [];
  private batchCreateCount = 0;
  private readonly createdHandles: number[] = [];
  private readonly bodyPool = new SyncedBodyPool<MutableSyncedBody3D>(createSyncedBody3D);
  private readonly contactBegins = new EntityPairPool();
  private readonly contactEnds = new EntityPairPool();
  private readonly sensorBegins = new EntityPairPool();
  private readonly sensorEnds = new EntityPairPool();
  private readonly stepResult: StepResult3D;
  private readonly prevPx: number[] = [];
  private readonly prevPy: number[] = [];
  private readonly prevPz: number[] = [];
  private readonly prevQx: number[] = [];
  private readonly prevQy: number[] = [];
  private readonly prevQz: number[] = [];
  private readonly prevQw: number[] = [];
  private readonly prevVx: number[] = [];
  private readonly prevVy: number[] = [];
  private readonly prevVz: number[] = [];
  private readonly prevAvx: number[] = [];
  private readonly prevAvy: number[] = [];
  private readonly prevAvz: number[] = [];

  constructor(gx: number, gy: number, gz: number) {
    this.gx = gx;
    this.gy = gy;
    this.gz = gz;
    this.stepResult = {
      createdHandles: this.createdHandles,
      bodies: this.bodyPool.items,
      contactBegins: this.contactBegins.items,
      contactEnds: this.contactEnds.items,
      sensorBegins: this.sensorBegins.items,
      sensorEnds: this.sensorEnds.items
    };
  }

  createBody(desc: BodyCreateDesc3D): number {
    const handle = this.handleAlloc.alloc();
    const { hx, hy, hz } = computeExtents3D(desc.shapeKind, desc.p0, desc.p1, desc.p2);
    const vol = 8 * hx * hy * hz;
    const mass = desc.type === "dynamic" ? Math.max(0.01, vol * Math.max(0.01, desc.density)) : 0;
    normalizeQuat3DInto(desc.qx, desc.qy, desc.qz, desc.qw);
    const body: HeadlessBody3D = {
      handle,
      listIndex: this.bodyList.length,
      entity: desc.entity,
      type: desc.type,
      px: desc.px,
      py: desc.py,
      pz: desc.pz,
      qx: scratchNormQuat.qx,
      qy: scratchNormQuat.qy,
      qz: scratchNormQuat.qz,
      qw: scratchNormQuat.qw,
      vx: desc.vx,
      vy: desc.vy,
      vz: desc.vz,
      avx: desc.avx,
      avy: desc.avy,
      avz: desc.avz,
      lockRotation: desc.lockRotation,
      ccd: desc.ccd ?? false,
      awake: true,
      enabled: true,
      fx: 0,
      fy: 0,
      fz: 0,
      tx: 0,
      ty: 0,
      tz: 0,
      invInertia: mass > 0 && !desc.lockRotation ? 1 / Math.max(0.01, mass * (hx * hx + hy * hy + hz * hz) / 3) : 0,
      linearDamping: desc.linearDamping,
      angularDamping: desc.angularDamping,
      gravityScale: desc.gravityScale,
      hx,
      hy,
      hz,
      friction: desc.friction,
      restitution: desc.restitution,
      invMass: mass > 0 ? 1 / mass : 0,
      isSensor: desc.isSensor,
      categoryBits: desc.categoryBits >>> 0,
      maskBits: desc.maskBits >>> 0,
      dirty: desc.type !== "static"
    };
    this.bodies.set(handle, body);
    this.bodyList.push(body);
    return handle;
  }

  updateBody(handle: number, desc: BodyUpdateDesc3D): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    const { hx, hy, hz } = computeExtents3D(desc.shapeKind, desc.p0, desc.p1, desc.p2);
    const vol = 8 * hx * hy * hz;
    const mass = desc.type === "dynamic" ? Math.max(0.01, vol * Math.max(0.01, desc.density)) : 0;
    b.type = desc.type;
    b.lockRotation = desc.lockRotation;
    b.ccd = desc.ccd ?? false;
    b.invInertia = mass > 0 && !desc.lockRotation ? 1 / Math.max(0.01, mass * (hx * hx + hy * hy + hz * hz) / 3) : 0;
    b.linearDamping = desc.linearDamping;
    b.angularDamping = desc.angularDamping;
    b.gravityScale = desc.gravityScale;
    b.hx = hx;
    b.hy = hy;
    b.hz = hz;
    b.friction = desc.friction;
    b.restitution = desc.restitution;
    b.invMass = mass > 0 ? 1 / mass : 0;
    b.isSensor = desc.isSensor;
    b.categoryBits = desc.categoryBits >>> 0;
    b.maskBits = desc.maskBits >>> 0;
    if(desc.type !== "static") b.dirty = true;
  }

  destroyBody(handle: number): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    this.bodies.delete(handle);
    for(const [jid, j] of this.joints) {
      if(j.handleA === handle || j.handleB === handle) {
        this.joints.delete(jid);
      }
    }
    const last = this.bodyList.pop()!;
    if(last !== b) {
      last.listIndex = b.listIndex;
      this.bodyList[b.listIndex] = last;
    }
    this.handleAlloc.free(handle);
  }

  setBodyState(
    handle: number,
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    vx: number,
    vy: number,
    vz: number,
    avx: number,
    avy: number,
    avz: number
  ): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    normalizeQuat3DInto(qx, qy, qz, qw);
    b.px = px;
    b.py = py;
    b.pz = pz;
    b.qx = scratchNormQuat.qx;
    b.qy = scratchNormQuat.qy;
    b.qz = scratchNormQuat.qz;
    b.qw = scratchNormQuat.qw;
    b.vx = vx;
    b.vy = vy;
    b.vz = vz;
    b.avx = avx;
    b.avy = avy;
    b.avz = avz;
    if(b.type !== "static") {
      b.awake = true;
      b.dirty = true;
    }
  }

  setGravity(gx: number, gy: number, gz: number): void {
    this.gx = gx;
    this.gy = gy;
    this.gz = gz;
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(b.type === "dynamic" && b.enabled) b.awake = true;
    }
  }

  applyForce(handle: number, fx: number, fy: number, fz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.fx += fx;
    b.fy += fy;
    b.fz += fz;
    b.awake = true;
    b.dirty = true;
  }

  applyForceAtPoint(handle: number, fx: number, fy: number, fz: number, px: number, py: number, pz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.fx += fx;
    b.fy += fy;
    b.fz += fz;
    if(!b.lockRotation) {
      const rx = px - b.px;
      const ry = py - b.py;
      const rz = pz - b.pz;
      b.tx += ry * fz - rz * fy;
      b.ty += rz * fx - rx * fz;
      b.tz += rx * fy - ry * fx;
    }
    b.awake = true;
    b.dirty = true;
  }

  applyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
    b.vz += iz * b.invMass;
    b.awake = true;
    b.dirty = true;
  }

  applyImpulseAtPoint(handle: number, ix: number, iy: number, iz: number, px: number, py: number, pz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
    b.vz += iz * b.invMass;
    if(!b.lockRotation && b.invInertia > 0) {
      const rx = px - b.px;
      const ry = py - b.py;
      const rz = pz - b.pz;
      b.avx += (ry * iz - rz * iy) * b.invInertia;
      b.avy += (rz * ix - rx * iz) * b.invInertia;
      b.avz += (rx * iy - ry * ix) * b.invInertia;
    }
    b.awake = true;
    b.dirty = true;
  }

  applyTorque(handle: number, tx: number, ty: number, tz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || b.lockRotation || !b.enabled) return;
    b.tx += tx;
    b.ty += ty;
    b.tz += tz;
    b.awake = true;
    b.dirty = true;
  }

  applyAngularImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || b.lockRotation || b.invInertia === 0 || !b.enabled) return;
    b.avx += ix * b.invInertia;
    b.avy += iy * b.invInertia;
    b.avz += iz * b.invInertia;
    b.awake = true;
    b.dirty = true;
  }

  setBodyAwake(handle: number, awake: boolean): void {
    const b = this.bodies.get(handle);
    if(!b || b.type === "static") return;
    b.awake = awake;
    if(!awake) {
      b.vx = 0;
      b.vy = 0;
      b.vz = 0;
      b.avx = 0;
      b.avy = 0;
      b.avz = 0;
      b.fx = 0;
      b.fy = 0;
      b.fz = 0;
      b.tx = 0;
      b.ty = 0;
      b.tz = 0;
    }
    b.dirty = true;
  }

  setBodyEnabled(handle: number, enabled: boolean): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    b.enabled = enabled;
    if(enabled && b.type !== "static") b.awake = true;
    b.dirty = true;
  }

  queueCreateBody(desc: BodyCreateDesc3D): number {
    const idx = this.batchCreateCount++;
    this.batchQueue.push({ kind: "create", desc: { ...desc } });
    return idx;
  }

  queueUpdateBody(handle: number, desc: BodyUpdateDesc3D): void {
    this.batchQueue.push({ kind: "update", handle, desc: { ...desc } });
  }

  queueDestroyBody(handle: number): void {
    this.batchQueue.push({ kind: "destroy", handle });
  }

  queueSetBodyState(
    handle: number,
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    vx: number,
    vy: number,
    vz: number,
    avx: number,
    avy: number,
    avz: number
  ): void {
    this.batchQueue.push({
      kind: "setState",
      handle,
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
    });
  }

  queueApplyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    this.batchQueue.push({ kind: "impulse", handle, ix, iy, iz });
  }

  queueApplyImpulseCreated(createIndex: number, ix: number, iy: number, iz: number): void {
    this.batchQueue.push({ kind: "impulseCreated", createIndex, ix, iy, iz });
  }

  hasQueuedBatch(): boolean {
    return this.batchQueue.length > 0;
  }

  flushBatch(): readonly number[] {
    this.createdHandles.length = 0;
    if(this.batchQueue.length === 0) return this.createdHandles;
    try {
      for(let i = 0; i < this.batchQueue.length; i++) {
        const op = this.batchQueue[i]!;
        switch(op.kind) {
          case "create":
            this.createdHandles.push(this.createBody(op.desc));
            break;
          case "destroy":
            this.destroyBody(op.handle);
            break;
          case "update":
            this.updateBody(op.handle, op.desc);
            break;
          case "setState":
            this.setBodyState(
              op.handle,
              op.px,
              op.py,
              op.pz,
              op.qx,
              op.qy,
              op.qz,
              op.qw,
              op.vx,
              op.vy,
              op.vz,
              op.avx,
              op.avy,
              op.avz
            );
            break;
          case "impulse":
            this.applyImpulse(op.handle, op.ix, op.iy, op.iz);
            break;
          case "impulseCreated": {
            const h = this.createdHandles[op.createIndex];
            if(h !== undefined) this.applyImpulse(h, op.ix, op.iy, op.iz);
            break;
          }
        }
      }
      return this.createdHandles;
    } finally {
      this.batchQueue.length = 0;
      this.batchCreateCount = 0;
    }
  }

  stepAndSync(dt: number, subSteps: number): StepResult3D {
    this.flushBatch();

    const list = this.bodyList;
    const n = list.length;
    for(let i = 0; i < n; i++) {
      const b = list[i]!;
      this.prevPx[i] = b.px;
      this.prevPy[i] = b.py;
      this.prevPz[i] = b.pz;
      this.prevQx[i] = b.qx;
      this.prevQy[i] = b.qy;
      this.prevQz[i] = b.qz;
      this.prevQw[i] = b.qw;
      this.prevVx[i] = b.vx;
      this.prevVy[i] = b.vy;
      this.prevVz[i] = b.vz;
      this.prevAvx[i] = b.avx;
      this.prevAvy[i] = b.avy;
      this.prevAvz[i] = b.avz;
    }

    const steps = Math.max(1, subSteps);
    const stepDt = dt / steps;
    this.pairTracker.beginStep();

    for(let s = 0; s < steps; s++) {
      for(let i = 0; i < n; i++) {
        const b = list[i]!;
        if(!b.enabled) continue;
        if(b.type === "dynamic") {
          if(!b.awake) continue;
          b.vx += (this.gx * b.gravityScale + b.fx * b.invMass) * stepDt;
          b.vy += (this.gy * b.gravityScale + b.fy * b.invMass) * stepDt;
          b.vz += (this.gz * b.gravityScale + b.fz * b.invMass) * stepDt;
          if(!b.lockRotation && b.invInertia > 0) {
            b.avx += b.tx * b.invInertia * stepDt;
            b.avy += b.ty * b.invInertia * stepDt;
            b.avz += b.tz * b.invInertia * stepDt;
          }
          const damp = Math.max(0, 1 - b.linearDamping * stepDt);
          b.vx *= damp;
          b.vy *= damp;
          b.vz *= damp;
          const angDamp = Math.max(0, 1 - b.angularDamping * stepDt);
          b.avx *= angDamp;
          b.avy *= angDamp;
          b.avz *= angDamp;
          const dxStep = b.vx * stepDt;
          const dyStep = b.vy * stepDt;
          const dzStep = b.vz * stepDt;
          const distStep = Math.hypot(dxStep, dyStep, dzStep);
          if(b.ccd && distStep > Math.min(b.hx, b.hy, b.hz) * 0.5 && !b.isSensor) {
            const hit = this.shapeCast(
              { kind: "box", halfWidth: b.hx, halfHeight: b.hy, halfDepth: b.hz },
              b.px,
              b.py,
              b.pz,
              dxStep,
              dyStep,
              dzStep,
              distStep,
              b.maskBits,
              false,
              b.handle
            );
            if(hit) {
              b.px += dxStep * Math.max(0, hit.fraction - 1e-3);
              b.py += dyStep * Math.max(0, hit.fraction - 1e-3);
              b.pz += dzStep * Math.max(0, hit.fraction - 1e-3);
              const vn = b.vx * hit.nx + b.vy * hit.ny + b.vz * hit.nz;
              if(vn < 0) {
                b.vx -= (1 + b.restitution) * vn * hit.nx;
                b.vy -= (1 + b.restitution) * vn * hit.ny;
                b.vz -= (1 + b.restitution) * vn * hit.nz;
              }
              continue;
            }
          }
          b.px += dxStep;
          b.py += dyStep;
          b.pz += dzStep;
          if(!b.lockRotation) {
            const halfDt = 0.5 * stepDt;
            const dqx = (b.avx * b.qw + b.avy * b.qz - b.avz * b.qy) * halfDt;
            const dqy = (b.avy * b.qw + b.avz * b.qx - b.avx * b.qz) * halfDt;
            const dqz = (b.avz * b.qw + b.avx * b.qy - b.avy * b.qx) * halfDt;
            const dqw = (-b.avx * b.qx - b.avy * b.qy - b.avz * b.qz) * halfDt;
            normalizeQuat3DInto(b.qx + dqx, b.qy + dqy, b.qz + dqz, b.qw + dqw);
            b.qx = scratchNormQuat.qx;
            b.qy = scratchNormQuat.qy;
            b.qz = scratchNormQuat.qz;
            b.qw = scratchNormQuat.qw;
          }
        } else if(b.type === "kinematic") {
          b.px += b.vx * stepDt;
          b.py += b.vy * stepDt;
          b.pz += b.vz * stepDt;
          const halfDt = 0.5 * stepDt;
          const dqx = (b.avx * b.qw + b.avy * b.qz - b.avz * b.qy) * halfDt;
          const dqy = (b.avy * b.qw + b.avz * b.qx - b.avx * b.qz) * halfDt;
          const dqz = (b.avz * b.qw + b.avx * b.qy - b.avy * b.qx) * halfDt;
          const dqw = (-b.avx * b.qx - b.avy * b.qy - b.avz * b.qz) * halfDt;
          normalizeQuat3DInto(b.qx + dqx, b.qy + dqy, b.qz + dqz, b.qw + dqw);
          b.qx = scratchNormQuat.qx;
          b.qy = scratchNormQuat.qy;
          b.qz = scratchNormQuat.qz;
          b.qw = scratchNormQuat.qw;
        }
      }

      for(let i = 0; i < n; i++) {
        const a = list[i]!;
        if(!a.enabled) continue;
        for(let j = i + 1; j < n; j++) {
          const b = list[j]!;
          if(!b.enabled) continue;
          if(a.isSensor && b.isSensor) continue;
          if(a.invMass === 0 && b.invMass === 0 && !a.isSensor && !b.isSensor) continue;
          if((a.categoryBits & b.maskBits) === 0 || (b.categoryBits & a.maskBits) === 0) continue;

          const dx = b.px - a.px;
          const dy = b.py - a.py;
          const dz = b.pz - a.pz;
          const ox = a.hx + b.hx - Math.abs(dx);
          const oy = a.hy + b.hy - Math.abs(dy);
          const oz = a.hz + b.hz - Math.abs(dz);
          if(ox <= 0 || oy <= 0 || oz <= 0) continue;

          if(a.isSensor || b.isSensor) {
            const sensor = a.isSensor ? a : b;
            const visitor = a.isSensor ? b : a;
            this.pairTracker.recordSensor(sensor.handle, visitor.handle, sensor.entity, visitor.entity);
            continue;
          }

          if(a.type === "dynamic") a.awake = true;
          if(b.type === "dynamic") b.awake = true;

          const totalInvMass = a.invMass + b.invMass;
          if(totalInvMass <= 0) {
            this.pairTracker.recordContact(a.handle, b.handle, a.entity, b.entity);
            continue;
          }

          let nx = 0;
          let ny = 0;
          let nz = 0;
          let pen = ox;
          if(ox <= oy && ox <= oz) {
            nx = dx < 0 ? -1 : 1;
            pen = ox;
          } else if(oy <= oz) {
            ny = dy < 0 ? -1 : 1;
            pen = oy;
          } else {
            nz = dz < 0 ? -1 : 1;
            pen = oz;
          }

          const cpx = 0.5 * (a.px + nx * a.hx + b.px - nx * b.hx);
          const cpy = 0.5 * (a.py + ny * a.hy + b.py - ny * b.hy);
          const cpz = 0.5 * (a.pz + nz * a.hz + b.pz - nz * b.hz);

          const corr = pen / totalInvMass;
          a.px -= nx * corr * a.invMass;
          a.py -= ny * corr * a.invMass;
          a.pz -= nz * corr * a.invMass;
          b.px += nx * corr * b.invMass;
          b.py += ny * corr * b.invMass;
          b.pz += nz * corr * b.invMass;

          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const rvz = b.vz - a.vz;
          const vn = rvx * nx + rvy * ny + rvz * nz;
          let jImp = 0;
          if(vn < 0) {
            const e = Math.max(a.restitution, b.restitution);
            jImp = (-(1 + e) * vn) / totalInvMass;
            a.vx -= nx * jImp * a.invMass;
            a.vy -= ny * jImp * a.invMass;
            a.vz -= nz * jImp * a.invMass;
            b.vx += nx * jImp * b.invMass;
            b.vy += ny * jImp * b.invMass;
            b.vz += nz * jImp * b.invMass;

            // Tangential Coulomb friction
            const tx = rvx - vn * nx;
            const ty = rvy - vn * ny;
            const tz = rvz - vn * nz;
            const tLen = Math.hypot(tx, ty, tz);
            if(tLen > 1e-6) {
              const tnx = tx / tLen;
              const tny = ty / tLen;
              const tnz = tz / tLen;
              const mu = Math.sqrt(Math.max(0, a.friction) * Math.max(0, b.friction));
              const maxJt = mu * jImp;
              const jt = Math.max(-maxJt, Math.min(maxJt, -tLen / totalInvMass));
              a.vx -= tnx * jt * a.invMass;
              a.vy -= tny * jt * a.invMass;
              a.vz -= tnz * jt * a.invMass;
              b.vx += tnx * jt * b.invMass;
              b.vy += tny * jt * b.invMass;
              b.vz += tnz * jt * b.invMass;
            }
          }
          this.pairTracker.recordContact(
            a.handle,
            b.handle,
            a.entity,
            b.entity,
            { x: cpx, y: cpy, z: cpz },
            { x: nx, y: ny, z: nz },
            jImp
          );
        }
      }

      // Solve active 3D joints
      for(const j of this.joints.values()) {
        const a = this.bodies.get(j.handleA);
        const b = this.bodies.get(j.handleB);
        if(!a || !b || !a.enabled || !b.enabled) continue;
        const totalInv = a.invMass + b.invMass;
        if(totalInv <= 0) continue;

        if(j.type === "distance") {
          const dx = (b.px + (j.anchorBX ?? 0)) - (a.px + (j.anchorAX ?? 0));
          const dy = (b.py + (j.anchorBY ?? 0)) - (a.py + (j.anchorAY ?? 0));
          const dz = (b.pz + (j.anchorBZ ?? 0)) - (a.pz + (j.anchorAZ ?? 0));
          const dist = Math.hypot(dx, dy, dz);
          if(dist > 1e-6) {
            let target = j.length ?? 1;
            if(j.enableLimit) {
              const minL = j.minLength ?? 0.01;
              const maxL = j.maxLength ?? target;
              if(dist >= minL && dist <= maxL) continue;
              target = dist < minL ? minL : maxL;
            }
            const err = dist - target;
            const nx = dx / dist;
            const ny = dy / dist;
            const nz = dz / dist;
            const corr = err / totalInv;
            a.px += nx * corr * a.invMass;
            a.py += ny * corr * a.invMass;
            a.pz += nz * corr * a.invMass;
            b.px -= nx * corr * b.invMass;
            b.py -= ny * corr * b.invMass;
            b.pz -= nz * corr * b.invMass;
            const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
            const imp = vn / totalInv;
            a.vx += nx * imp * a.invMass;
            a.vy += ny * imp * a.invMass;
            a.vz += nz * imp * a.invMass;
            b.vx -= nx * imp * b.invMass;
            b.vy -= ny * imp * b.invMass;
            b.vz -= nz * imp * b.invMass;
          }
        } else if(j.type === "revolute" || j.type === "weld") {
          const dx = (b.px + (j.anchorBX ?? 0)) - (a.px + (j.anchorAX ?? 0));
          const dy = (b.py + (j.anchorBY ?? 0)) - (a.py + (j.anchorAY ?? 0));
          const dz = (b.pz + (j.anchorBZ ?? 0)) - (a.pz + (j.anchorAZ ?? 0));
          a.px += (dx / totalInv) * a.invMass;
          a.py += (dy / totalInv) * a.invMass;
          a.pz += (dz / totalInv) * a.invMass;
          b.px -= (dx / totalInv) * b.invMass;
          b.py -= (dy / totalInv) * b.invMass;
          b.pz -= (dz / totalInv) * b.invMass;
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const rvz = b.vz - a.vz;
          a.vx += (rvx / totalInv) * a.invMass;
          a.vy += (rvy / totalInv) * a.invMass;
          a.vz += (rvz / totalInv) * a.invMass;
          b.vx -= (rvx / totalInv) * b.invMass;
          b.vy -= (rvy / totalInv) * b.invMass;
          b.vz -= (rvz / totalInv) * b.invMass;
          if(j.type === "weld" && b.type === "dynamic" && !b.lockRotation) {
            b.qx = a.qx;
            b.qy = a.qy;
            b.qz = a.qz;
            b.qw = a.qw;
            b.avx = a.avx;
            b.avy = a.avy;
            b.avz = a.avz;
          } else if(j.type === "revolute" && j.enableMotor && b.type === "dynamic" && !b.lockRotation) {
            const alen = Math.hypot(j.axisX ?? 1, j.axisY ?? 0, j.axisZ ?? 0) || 1;
            const spd = j.motorSpeed ?? 0;
            b.avx = ((j.axisX ?? 1) / alen) * spd;
            b.avy = ((j.axisY ?? 0) / alen) * spd;
            b.avz = ((j.axisZ ?? 0) / alen) * spd;
          }
        } else if(j.type === "prismatic") {
          const alen = Math.hypot(j.axisX ?? 1, j.axisY ?? 0, j.axisZ ?? 0) || 1;
          const ux = (j.axisX ?? 1) / alen;
          const uy = (j.axisY ?? 0) / alen;
          const uz = (j.axisZ ?? 0) / alen;
          const dx = (b.px + (j.anchorBX ?? 0)) - (a.px + (j.anchorAX ?? 0));
          const dy = (b.py + (j.anchorBY ?? 0)) - (a.py + (j.anchorAY ?? 0));
          const dz = (b.pz + (j.anchorBZ ?? 0)) - (a.pz + (j.anchorAZ ?? 0));
          const along = dx * ux + dy * uy + dz * uz;
          const px = dx - ux * along;
          const py = dy - uy * along;
          const pz = dz - uz * along;
          a.px += (px / totalInv) * a.invMass;
          a.py += (py / totalInv) * a.invMass;
          a.pz += (pz / totalInv) * a.invMass;
          b.px -= (px / totalInv) * b.invMass;
          b.py -= (py / totalInv) * b.invMass;
          b.pz -= (pz / totalInv) * b.invMass;
          if(j.enableLimit) {
            const lo = j.lowerLimit ?? 0;
            const hi = j.upperLimit ?? 0;
            if(along < lo || along > hi) {
              const err = along < lo ? along - lo : along - hi;
              a.px += (ux * err / totalInv) * a.invMass;
              a.py += (uy * err / totalInv) * a.invMass;
              a.pz += (uz * err / totalInv) * a.invMass;
              b.px -= (ux * err / totalInv) * b.invMass;
              b.py -= (uy * err / totalInv) * b.invMass;
              b.pz -= (uz * err / totalInv) * b.invMass;
            }
          }
          if(j.enableMotor && b.type === "dynamic") {
            const spd = j.motorSpeed ?? 0;
            b.vx = a.vx + ux * spd;
            b.vy = a.vy + uy * spd;
            b.vz = a.vz + uz * spd;
          }
        } else if(j.type === "motor" && b.type === "dynamic") {
          b.vx = a.vx + (j.anchorAX ?? 0);
          b.vy = a.vy + (j.anchorAY ?? 0);
          b.vz = a.vz + (j.anchorAZ ?? 0);
          if(!b.lockRotation) {
            b.avx = a.avx + (j.anchorBX ?? 0);
            b.avy = a.avy + (j.anchorBY ?? 0);
            b.avz = a.avz + (j.anchorBZ ?? 0);
          }
        }
      }
    }

    for(let i = 0; i < n; i++) {
      const b = list[i]!;
      b.fx = 0;
      b.fy = 0;
      b.fz = 0;
      b.tx = 0;
      b.ty = 0;
      b.tz = 0;
    }

    this.pairTracker.finishStep(this.contactBegins, this.contactEnds, this.sensorBegins, this.sensorEnds);

    this.bodyPool.reset();
    for(let i = 0; i < n; i++) {
      const b = list[i]!;
      if(b.type === "static") {
        b.dirty = false;
        continue;
      }
      const moved =
        b.dirty ||
        Math.abs(b.px - this.prevPx[i]!) > 1e-6 ||
        Math.abs(b.py - this.prevPy[i]!) > 1e-6 ||
        Math.abs(b.pz - this.prevPz[i]!) > 1e-6 ||
        Math.abs(b.qx - this.prevQx[i]!) > 1e-6 ||
        Math.abs(b.qy - this.prevQy[i]!) > 1e-6 ||
        Math.abs(b.qz - this.prevQz[i]!) > 1e-6 ||
        Math.abs(b.qw - this.prevQw[i]!) > 1e-6 ||
        Math.abs(b.vx - this.prevVx[i]!) > 1e-6 ||
        Math.abs(b.vy - this.prevVy[i]!) > 1e-6 ||
        Math.abs(b.vz - this.prevVz[i]!) > 1e-6 ||
        Math.abs(b.avx - this.prevAvx[i]!) > 1e-6 ||
        Math.abs(b.avy - this.prevAvy[i]!) > 1e-6 ||
        Math.abs(b.avz - this.prevAvz[i]!) > 1e-6;
      b.dirty = false;
      if(!moved) continue;
      const slot = this.bodyPool.acquire();
      slot.handle = b.handle;
      slot.px = b.px;
      slot.py = b.py;
      slot.pz = b.pz;
      slot.qx = b.qx;
      slot.qy = b.qy;
      slot.qz = b.qz;
      slot.qw = b.qw;
      slot.vx = b.vx;
      slot.vy = b.vy;
      slot.vz = b.vz;
      slot.avx = b.avx;
      slot.avy = b.avy;
      slot.avz = b.avz;
    }

    return this.stepResult;
  }

  raycast(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit3D | null {
    const len = Math.hypot(dx, dy, dz);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    let bestT = maxDist;
    let bestHit: RaycastHit3D | null = null;

    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;

      rotateVecByQuatInto(ox - b.px, oy - b.py, oz - b.pz, -b.qx, -b.qy, -b.qz, b.qw);
      const lox = scratchRotVec.x;
      const loy = scratchRotVec.y;
      const loz = scratchRotVec.z;

      rotateVecByQuatInto(ndx, ndy, ndz, -b.qx, -b.qy, -b.qz, b.qw);
      const ldx = scratchRotVec.x;
      const ldy = scratchRotVec.y;
      const ldz = scratchRotVec.z;

      if(ldx === 0 && (lox < -b.hx || lox > b.hx)) continue;
      if(ldy === 0 && (loy < -b.hy || loy > b.hy)) continue;
      if(ldz === 0 && (loz < -b.hz || loz > b.hz)) continue;
      const tx1 = ldx !== 0 ? (-b.hx - lox) / ldx : -Infinity;
      const tx2 = ldx !== 0 ? (b.hx - lox) / ldx : Infinity;
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);

      const ty1 = ldy !== 0 ? (-b.hy - loy) / ldy : -Infinity;
      const ty2 = ldy !== 0 ? (b.hy - loy) / ldy : Infinity;
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);

      const tz1 = ldz !== 0 ? (-b.hz - loz) / ldz : -Infinity;
      const tz2 = ldz !== 0 ? (b.hz - loz) / ldz : Infinity;
      const tminZ = Math.min(tz1, tz2);
      const tmaxZ = Math.max(tz1, tz2);

      const tEnter = Math.max(tminX, tminY, tminZ);
      const tExit = Math.min(tmaxX, tmaxY, tmaxZ);
      if(tExit >= Math.max(0, tEnter) && tEnter >= 0 && tEnter <= bestT) {
        bestT = tEnter;
        let lnx = 0;
        let lny = 0;
        let lnz = 0;
        if(tminX >= tminY && tminX >= tminZ) lnx = ldx > 0 ? -1 : 1;
        else if(tminY >= tminZ) lny = ldy > 0 ? -1 : 1;
        else lnz = ldz > 0 ? -1 : 1;
        rotateVecByQuatInto(lnx, lny, lnz, b.qx, b.qy, b.qz, b.qw);
        bestHit = {
          entity: b.entity,
          x: ox + ndx * tEnter,
          y: oy + ndy * tEnter,
          z: oz + ndz * tEnter,
          nx: scratchRotVec.x,
          ny: scratchRotVec.y,
          nz: scratchRotVec.z,
          fraction: maxDist > 0 ? tEnter / maxDist : 0
        };
      }
    }
    return bestHit;
  }

  overlapPoint(px: number, py: number, pz: number, maskBits: number, includeSensors = false): Entity[] {
    const hits: Entity[] = [];
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      rotateVecByQuatInto(px - b.px, py - b.py, pz - b.pz, -b.qx, -b.qy, -b.qz, b.qw);
      if(
        Math.abs(scratchRotVec.x) <= b.hx &&
        Math.abs(scratchRotVec.y) <= b.hy &&
        Math.abs(scratchRotVec.z) <= b.hz
      ) {
        hits.push(b.entity);
      }
    }
    return hits;
  }

  raycastAll(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit3D[] {
    const len = Math.hypot(dx, dy, dz);
    if(len < 1e-8 || maxDist <= 0) return [];
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    const hits: RaycastHit3D[] = [];
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      rotateVecByQuatInto(ox - b.px, oy - b.py, oz - b.pz, -b.qx, -b.qy, -b.qz, b.qw);
      const lox = scratchRotVec.x;
      const loy = scratchRotVec.y;
      const loz = scratchRotVec.z;
      rotateVecByQuatInto(ndx, ndy, ndz, -b.qx, -b.qy, -b.qz, b.qw);
      const ldx = scratchRotVec.x;
      const ldy = scratchRotVec.y;
      const ldz = scratchRotVec.z;
      if(ldx === 0 && (lox < -b.hx || lox > b.hx)) continue;
      if(ldy === 0 && (loy < -b.hy || loy > b.hy)) continue;
      if(ldz === 0 && (loz < -b.hz || loz > b.hz)) continue;
      const tx1 = ldx !== 0 ? (-b.hx - lox) / ldx : -Infinity;
      const tx2 = ldx !== 0 ? (b.hx - lox) / ldx : Infinity;
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);
      const ty1 = ldy !== 0 ? (-b.hy - loy) / ldy : -Infinity;
      const ty2 = ldy !== 0 ? (b.hy - loy) / ldy : Infinity;
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);
      const tz1 = ldz !== 0 ? (-b.hz - loz) / ldz : -Infinity;
      const tz2 = ldz !== 0 ? (b.hz - loz) / ldz : Infinity;
      const tminZ = Math.min(tz1, tz2);
      const tmaxZ = Math.max(tz1, tz2);
      const tEnter = Math.max(tminX, tminY, tminZ);
      const tExit = Math.min(tmaxX, tmaxY, tmaxZ);
      if(tExit >= Math.max(0, tEnter) && tEnter >= 0 && tEnter <= maxDist) {
        let lnx = 0;
        let lny = 0;
        let lnz = 0;
        if(tminX >= tminY && tminX >= tminZ) lnx = ldx > 0 ? -1 : 1;
        else if(tminY >= tminZ) lny = ldy > 0 ? -1 : 1;
        else lnz = ldz > 0 ? -1 : 1;
        rotateVecByQuatInto(lnx, lny, lnz, b.qx, b.qy, b.qz, b.qw);
        hits.push({
          entity: b.entity,
          x: ox + ndx * tEnter,
          y: oy + ndy * tEnter,
          z: oz + ndz * tEnter,
          nx: scratchRotVec.x,
          ny: scratchRotVec.y,
          nz: scratchRotVec.z,
          fraction: tEnter / maxDist
        });
      }
    }
    hits.sort((a, b) => a.fraction - b.fraction);
    return hits;
  }

  shapeCast(
    shape: ShapeCastShape3D,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false,
    ignoreHandle = 0
  ): RaycastHit3D | null {
    const len = Math.hypot(dx, dy, dz);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    const padX = shape.kind === "sphere" ? Math.max(0.001, shape.radius) : Math.max(0.001, shape.halfWidth);
    const padY = shape.kind === "sphere" ? Math.max(0.001, shape.radius) : Math.max(0.001, shape.halfHeight);
    const padZ = shape.kind === "sphere" ? Math.max(0.001, shape.radius) : Math.max(0.001, shape.halfDepth);
    let bestT = maxDist;
    let bestHit: RaycastHit3D | null = null;
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled || b.handle === ignoreHandle) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      const hx = b.hx + padX;
      const hy = b.hy + padY;
      const hz = b.hz + padZ;
      const minX = b.px - hx;
      const maxX = b.px + hx;
      const minY = b.py - hy;
      const maxY = b.py + hy;
      const minZ = b.pz - hz;
      const maxZ = b.pz + hz;
      if(ndx === 0 && (ox < minX || ox > maxX)) continue;
      if(ndy === 0 && (oy < minY || oy > maxY)) continue;
      if(ndz === 0 && (oz < minZ || oz > maxZ)) continue;
      const tx1 = ndx !== 0 ? (minX - ox) / ndx : -Infinity;
      const tx2 = ndx !== 0 ? (maxX - ox) / ndx : Infinity;
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);
      const ty1 = ndy !== 0 ? (minY - oy) / ndy : -Infinity;
      const ty2 = ndy !== 0 ? (maxY - oy) / ndy : Infinity;
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);
      const tz1 = ndz !== 0 ? (minZ - oz) / ndz : -Infinity;
      const tz2 = ndz !== 0 ? (maxZ - oz) / ndz : Infinity;
      const tminZ = Math.min(tz1, tz2);
      const tmaxZ = Math.max(tz1, tz2);
      const tEnter = Math.max(tminX, tminY, tminZ);
      const tExit = Math.min(tmaxX, tmaxY, tmaxZ);
      if(tExit >= Math.max(0, tEnter) && tEnter >= 0 && tEnter <= bestT) {
        bestT = tEnter;
        let nx = 0;
        let ny = 0;
        let nz = 0;
        if(tminX >= tminY && tminX >= tminZ) nx = ndx > 0 ? -1 : 1;
        else if(tminY >= tminZ) ny = ndy > 0 ? -1 : 1;
        else nz = ndz > 0 ? -1 : 1;
        bestHit = {
          entity: b.entity,
          x: ox + ndx * tEnter - nx * padX,
          y: oy + ndy * tEnter - ny * padY,
          z: oz + ndz * tEnter - nz * padZ,
          nx,
          ny,
          nz,
          fraction: tEnter / maxDist
        };
      }
    }
    return bestHit;
  }

  overlapAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    maskBits: number,
    includeSensors = false
  ): Entity[] {
    const loX = Math.min(minX, maxX);
    const hiX = Math.max(minX, maxX);
    const loY = Math.min(minY, maxY);
    const hiY = Math.max(minY, maxY);
    const loZ = Math.min(minZ, maxZ);
    const hiZ = Math.max(minZ, maxZ);
    const hits: Entity[] = [];
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      if(
        b.px + b.hx >= loX && b.px - b.hx <= hiX &&
        b.py + b.hy >= loY && b.py - b.hy <= hiY &&
        b.pz + b.hz >= loZ && b.pz - b.hz <= hiZ
      ) {
        hits.push(b.entity);
      }
    }
    return hits;
  }

  clearBodyShapes(handle: number): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    b.hx = 0.001;
    b.hy = 0.001;
    b.hz = 0.001;
  }

  addShape(handle: number, shape: ShapeDesc3D): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    const ox = Math.abs(shape.offsetX ?? 0);
    const oy = Math.abs(shape.offsetY ?? 0);
    const oz = Math.abs(shape.offsetZ ?? 0);
    let sx = 0.5;
    let sy = 0.5;
    let sz = 0.5;
    if((shape.shapeKind === "convexHull" || shape.shapeKind === "trimesh") && shape.vertices && shape.vertices.length >= 3) {
      let maxX = 0.01;
      let maxY = 0.01;
      let maxZ = 0.01;
      for(let i = 0; i + 2 < shape.vertices.length; i += 3) {
        maxX = Math.max(maxX, Math.abs(shape.vertices[i]! + (shape.offsetX ?? 0)));
        maxY = Math.max(maxY, Math.abs(shape.vertices[i + 1]! + (shape.offsetY ?? 0)));
        maxZ = Math.max(maxZ, Math.abs(shape.vertices[i + 2]! + (shape.offsetZ ?? 0)));
      }
      sx = maxX;
      sy = maxY;
      sz = maxZ;
    } else if(shape.shapeKind === "heightfield" && shape.heights && shape.heights.length > 0) {
      const cx = Math.max(2, shape.countX ?? 2);
      const cz = Math.max(2, shape.countZ ?? 2);
      let maxH = 0.05;
      for(let i = 0; i < shape.heights.length; i++) {
        maxH = Math.max(maxH, Math.abs(shape.heights[i]! * Math.max(0.01, shape.p1)));
      }
      sx = (cx - 1) * Math.max(0.01, shape.p0) * 0.5;
      sy = maxH;
      sz = (cz - 1) * Math.max(0.01, shape.p2) * 0.5;
    } else {
      const ext = computeExtents3D(shape.shapeKind, shape.p0, shape.p1, shape.p2);
      sx = ext.hx + ox;
      sy = ext.hy + oy;
      sz = ext.hz + oz;
    }
    b.hx = Math.max(b.hx, sx);
    b.hy = Math.max(b.hy, sy);
    b.hz = Math.max(b.hz, sz);
    b.friction = shape.friction;
    b.restitution = shape.restitution;
    b.isSensor = shape.isSensor;
    b.categoryBits = shape.categoryBits >>> 0;
    b.maskBits = shape.maskBits >>> 0;
  }

  createJoint(desc: JointBackendDesc3D): number {
    const id = this.nextJointHandle++;
    this.joints.set(id, desc);
    return id;
  }

  destroyJoint(jointHandle: number): void {
    this.joints.delete(jointHandle);
  }

  moveCharacter(options: MoveCharacterOptions3D): MoveCharacterResult3D {
    const r = Math.max(0.01, options.radius);
    const hh = Math.max(0, options.halfLength ?? 0);
    const maskBits = (options.maskBits ?? 0xffffffff) >>> 0;
    const exclude = options.excludeEntity;
    const capHx = r;
    const capHy = r + hh;
    const capHz = r;

    let px = options.x + options.dx;
    let py = options.y + options.dy;
    let pz = options.z + options.dz;
    let collided = false;
    let grounded = false;
    let hitNormalX = 0;
    let hitNormalY = 0;
    let hitNormalZ = 0;
    let hitEntity: Entity | null = null;

    const maxIters = Math.max(1, Math.min(8, options.maxIterations ?? 4));
    for(let iter = 0; iter < maxIters; iter++) {
      let resolvedAny = false;
      for(let i = 0; i < this.bodyList.length; i++) {
        const b = this.bodyList[i]!;
        if(!b.enabled || b.isSensor) continue;
        if((b.categoryBits & maskBits) === 0) continue;
        if(exclude !== undefined && b.entity === exclude) continue;

        const dx = px - b.px;
        const dy = py - b.py;
        const dz = pz - b.pz;
        const ox = capHx + b.hx - Math.abs(dx);
        const oy = capHy + b.hy - Math.abs(dy);
        const oz = capHz + b.hz - Math.abs(dz);
        if(ox > 0 && oy > 0 && oz > 0) {
          resolvedAny = true;
          let nx = 0;
          let ny = 0;
          let nz = 0;
          if(ox <= oy && ox <= oz) {
            nx = dx < 0 ? -1 : 1;
            px += nx * ox;
          } else if(oy <= oz) {
            ny = dy < 0 ? -1 : 1;
            py += ny * oy;
          } else {
            nz = dz < 0 ? -1 : 1;
            pz += nz * oz;
          }
          if(!collided || ny > 0.5) {
            hitNormalX = nx;
            hitNormalY = ny;
            hitNormalZ = nz;
            hitEntity = b.entity;
          }
          collided = true;
          if(ny > 0.5) grounded = true;
        }
      }
      if(!resolvedAny) break;
    }

    return { x: px, y: py, z: pz, collided, grounded, hitNormalX, hitNormalY, hitNormalZ, hitEntity };
  }

  destroy(): void {
    this.bodies.clear();
    this.bodyList.length = 0;
    this.joints.clear();
    this.handleAlloc.clear();
    this.pairTracker.clear();
    this.batchQueue.length = 0;
    this.batchCreateCount = 0;
    this.createdHandles.length = 0;
  }
}
