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

export type BodyType2D = PhysicsBodyType;
export type ShapeKind2D = "box" | "circle" | "capsule" | "polygon" | "chain";

export interface ShapeDesc2D {
  readonly shapeKind: ShapeKind2D,
  readonly p0: number,
  readonly p1: number,
  readonly offsetX?: number,
  readonly offsetY?: number,
  readonly points?: Float32Array | null,
  readonly loop?: boolean,
  readonly friction: number,
  readonly restitution: number,
  readonly density: number,
  readonly isSensor: boolean,
  readonly categoryBits: number,
  readonly maskBits: number
}

export type JointType2D = "distance" | "revolute" | "prismatic" | "weld" | "motor";

export interface JointBackendDesc2D {
  readonly type: JointType2D,
  readonly handleA: number,
  readonly handleB: number,
  readonly anchorAX?: number,
  readonly anchorAY?: number,
  readonly anchorBX?: number,
  readonly anchorBY?: number,
  readonly axisX?: number,
  readonly axisY?: number,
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

export interface MoveCharacterOptions2D {
  readonly x: number,
  readonly y: number,
  readonly radius: number,
  readonly halfLength?: number,
  readonly dx: number,
  readonly dy: number,
  readonly maxIterations?: number,
  readonly maskBits?: number,
  readonly excludeEntity?: Entity
}

export interface MoveCharacterResult2D {
  readonly x: number,
  readonly y: number,
  readonly collided: boolean,
  readonly grounded: boolean,
  readonly hitNormalX: number,
  readonly hitNormalY: number,
  readonly hitEntity: Entity | null
}

export interface BodyCreateDesc2D {
  readonly entity: Entity,
  readonly type: BodyType2D,
  readonly x: number,
  readonly y: number,
  readonly angle: number,
  readonly vx: number,
  readonly vy: number,
  readonly angularVelocity: number,
  readonly fixedRotation: boolean,
  readonly ccd?: boolean,
  readonly linearDamping: number,
  readonly angularDamping: number,
  readonly gravityScale: number,
  readonly shapeKind: ShapeKind2D,
  readonly p0: number,
  readonly p1: number,
  readonly friction: number,
  readonly restitution: number,
  readonly density: number,
  readonly isSensor: boolean,
  readonly categoryBits: number,
  readonly maskBits: number
}

export interface BodyUpdateDesc2D {
  readonly type: BodyType2D,
  readonly fixedRotation: boolean,
  readonly ccd?: boolean,
  readonly linearDamping: number,
  readonly angularDamping: number,
  readonly gravityScale: number,
  readonly shapeKind: ShapeKind2D,
  readonly p0: number,
  readonly p1: number,
  readonly friction: number,
  readonly restitution: number,
  readonly density: number,
  readonly isSensor: boolean,
  readonly categoryBits: number,
  readonly maskBits: number,
  readonly recreateShape: boolean
}

export interface SyncedBody2D {
  readonly handle: number,
  readonly x: number,
  readonly y: number,
  readonly angle: number,
  readonly vx: number,
  readonly vy: number,
  readonly angularVelocity: number
}

interface MutableSyncedBody2D {
  handle: number,
  x: number,
  y: number,
  angle: number,
  vx: number,
  vy: number,
  angularVelocity: number
}

export type EntityPair2D = PhysicsEntityPair;
export type StepResult2D = PhysicsStepResult<SyncedBody2D>;

export interface RaycastHit2D {
  readonly entity: Entity,
  readonly x: number,
  readonly y: number,
  readonly nx: number,
  readonly ny: number,
  readonly fraction: number
}

export type ShapeCastShape2D =
  | { readonly kind: "circle", readonly radius: number }
  | { readonly kind: "box", readonly halfWidth: number, readonly halfHeight: number };

export interface Physics2DBackend {
  readonly kind: "box2d" | "headless",
  createBody(desc: BodyCreateDesc2D): number,
  updateBody(handle: number, desc: BodyUpdateDesc2D): void,
  destroyBody(handle: number): void,
  setBodyState(handle: number, x: number, y: number, angle: number, vx: number, vy: number, angularVelocity: number): void,
  setGravity(gx: number, gy: number): void,
  applyForce(handle: number, fx: number, fy: number): void,
  applyForceAtPoint(handle: number, fx: number, fy: number, px: number, py: number): void,
  applyImpulse(handle: number, ix: number, iy: number): void,
  applyImpulseAtPoint(handle: number, ix: number, iy: number, px: number, py: number): void,
  applyTorque(handle: number, torque: number): void,
  applyAngularImpulse(handle: number, impulse: number): void,
  setBodyAwake(handle: number, awake: boolean): void,
  setBodyEnabled(handle: number, enabled: boolean): void,
  queueCreateBody(desc: BodyCreateDesc2D): number,
  queueUpdateBody(handle: number, desc: BodyUpdateDesc2D): void,
  queueDestroyBody(handle: number): void,
  queueSetBodyState(
    handle: number,
    x: number,
    y: number,
    angle: number,
    vx: number,
    vy: number,
    angularVelocity: number
  ): void,
  queueApplyImpulse(handle: number, ix: number, iy: number): void,
  queueApplyImpulseCreated(createIndex: number, ix: number, iy: number): void,
  hasQueuedBatch(): boolean,
  flushBatch(): readonly number[],
  stepAndSync(dt: number, subSteps: number): StepResult2D,
  raycast(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors?: boolean
  ): RaycastHit2D | null,
  raycastAll(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors?: boolean
  ): RaycastHit2D[],
  shapeCast(
    shape: ShapeCastShape2D,
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors?: boolean
  ): RaycastHit2D | null,
  overlapPoint(px: number, py: number, maskBits: number, includeSensors?: boolean): Entity[],
  overlapAABB(minX: number, minY: number, maxX: number, maxY: number, maskBits: number, includeSensors?: boolean): Entity[],
  clearBodyShapes(handle: number): void,
  addShape(handle: number, shape: ShapeDesc2D): void,
  createJoint(desc: JointBackendDesc2D): number,
  destroyJoint(jointHandle: number): void,
  moveCharacter(options: MoveCharacterOptions2D): MoveCharacterResult2D,
  destroy(): void
}

function encodeShapeKind2D(kind: ShapeKind2D): number {
  return kind === "circle" ? 1 : kind === "capsule" ? 2 : 0;
}

function writeCreatePayload2D(v: DataView, base: number, desc: BodyCreateDesc2D): void {
  v.setFloat64(base + 0, desc.entity as unknown as number, true);
  v.setUint32(base + 8, encodeBodyType(desc.type), true);
  v.setFloat32(base + 12, desc.x, true);
  v.setFloat32(base + 16, desc.y, true);
  v.setFloat32(base + 20, desc.angle, true);
  v.setFloat32(base + 24, desc.vx, true);
  v.setFloat32(base + 28, desc.vy, true);
  v.setFloat32(base + 32, desc.angularVelocity, true);
  v.setUint32(base + 36, (desc.fixedRotation ? 1 : 0) | (desc.ccd ? 2 : 0), true);
  v.setFloat32(base + 40, desc.linearDamping, true);
  v.setFloat32(base + 44, desc.angularDamping, true);
  v.setFloat32(base + 48, desc.gravityScale, true);
  v.setUint32(base + 52, encodeShapeKind2D(desc.shapeKind), true);
  v.setFloat32(base + 56, desc.p0, true);
  v.setFloat32(base + 60, desc.p1, true);
  v.setFloat32(base + 64, desc.friction, true);
  v.setFloat32(base + 68, desc.restitution, true);
  v.setFloat32(base + 72, desc.density, true);
  v.setUint32(base + 76, desc.isSensor ? 1 : 0, true);
  v.setUint32(base + 80, desc.categoryBits >>> 0, true);
  v.setUint32(base + 84, desc.maskBits >>> 0, true);
}

function writeUpdatePayload2D(v: DataView, base: number, handle: number, desc: BodyUpdateDesc2D): void {
  v.setUint32(base + 0, handle, true);
  v.setUint32(base + 4, encodeBodyType(desc.type), true);
  v.setUint32(base + 8, (desc.fixedRotation ? 1 : 0) | (desc.ccd ? 2 : 0), true);
  v.setFloat32(base + 12, desc.linearDamping, true);
  v.setFloat32(base + 16, desc.angularDamping, true);
  v.setFloat32(base + 20, desc.gravityScale, true);
  v.setUint32(base + 24, encodeShapeKind2D(desc.shapeKind), true);
  v.setFloat32(base + 28, desc.p0, true);
  v.setFloat32(base + 32, desc.p1, true);
  v.setFloat32(base + 36, desc.friction, true);
  v.setFloat32(base + 40, desc.restitution, true);
  v.setFloat32(base + 44, desc.density, true);
  v.setUint32(base + 48, desc.isSensor ? 1 : 0, true);
  v.setUint32(base + 52, desc.categoryBits >>> 0, true);
  v.setUint32(base + 56, desc.maskBits >>> 0, true);
  v.setUint32(base + 60, desc.recreateShape ? 1 : 0, true);
}

function createSyncedBody2D(): MutableSyncedBody2D {
  return {
    handle: 0,
    x: 0,
    y: 0,
    angle: 0,
    vx: 0,
    vy: 0,
    angularVelocity: 0
  };
}

export class NativeBox2DBackend implements Physics2DBackend {
  readonly kind = "box2d" as const;
  private readonly channel: PhysicsNativeChannel;
  private readonly worldId: number;
  private readonly createdHandles: number[] = [];
  private readonly bodyPool = new SyncedBodyPool<MutableSyncedBody2D>(createSyncedBody2D);
  private readonly contactBegins = new EntityPairPool();
  private readonly contactEnds = new EntityPairPool();
  private readonly sensorBegins = new EntityPairPool();
  private readonly sensorEnds = new EntityPairPool();
  private readonly stepResult: StepResult2D;
  private destroyed = false;

  constructor(
    addons: NativeHostAddonsBinding,
    gravityX: number,
    gravityY: number,
    initialOutBufBytes = 256 * 1024
  ) {
    this.channel = new PhysicsNativeChannel("physics2d", "Box2D", addons, initialOutBufBytes);
    this.stepResult = {
      createdHandles: this.createdHandles,
      bodies: this.bodyPool.items,
      contactBegins: this.contactBegins.items,
      contactEnds: this.contactEnds.items,
      sensorBegins: this.sensorBegins.items,
      sensorEnds: this.sensorEnds.items
    };
    this.channel.cmdView.setFloat32(0, gravityX, true);
    this.channel.cmdView.setFloat32(4, gravityY, true);
    const n = addons.invoke("physics2d", OP_CREATE_WORLD, this.channel.cmdU8_8, this.channel.outBuf);
    if(n < 4) {
      throw new Error(`Box2D OP_CREATE_WORLD failed (code ${n})`);
    }
    this.worldId = this.channel.outView.getUint32(0, true);
  }

  createBody(desc: BodyCreateDesc2D): number {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    writeCreatePayload2D(v, 4, desc);
    const n = this.channel.addons.invoke("physics2d", OP_CREATE_BODY, this.channel.cmdU8_92, this.channel.outBuf);
    if(n < 4) {
      throw new Error(`Box2D OP_CREATE_BODY failed (code ${n})`);
    }
    return this.channel.outView.getUint32(0, true);
  }

  updateBody(handle: number, desc: BodyUpdateDesc2D): void {
    this.channel.cmdView.setUint32(0, this.worldId, true);
    writeUpdatePayload2D(this.channel.cmdView, 4, handle, desc);
    const rc = this.channel.addons.invoke("physics2d", OP_UPDATE_BODY, this.channel.cmdU8_68, null);
    this.channel.assertOk("OP_UPDATE_BODY", rc);
  }

  destroyBody(handle: number): void {
    this.channel.cmdView.setUint32(0, this.worldId, true);
    this.channel.cmdView.setUint32(4, handle, true);
    const rc = this.channel.addons.invoke("physics2d", OP_DESTROY_BODY, this.channel.cmdU8_8, null);
    this.channel.assertOk("OP_DESTROY_BODY", rc);
  }

  setBodyState(
    handle: number,
    x: number,
    y: number,
    angle: number,
    vx: number,
    vy: number,
    angularVelocity: number
  ): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, x, true);
    v.setFloat32(12, y, true);
    v.setFloat32(16, angle, true);
    v.setFloat32(20, vx, true);
    v.setFloat32(24, vy, true);
    v.setFloat32(28, angularVelocity, true);
    const rc = this.channel.addons.invoke("physics2d", OP_SET_BODY_STATE, this.channel.cmdU8_32, null);
    this.channel.assertOk("OP_SET_BODY_STATE", rc);
  }

  applyImpulse(handle: number, ix: number, iy: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, ix, true);
    v.setFloat32(12, iy, true);
    const rc = this.channel.addons.invoke("physics2d", OP_APPLY_IMPULSE, this.channel.cmdU8_16, null);
    this.channel.assertOk("OP_APPLY_IMPULSE", rc);
  }

  queueCreateBody(desc: BodyCreateDesc2D): number {
    const createIndex = this.channel.batchCreateCount++;
    const off = this.channel.ensureBatchSpace(92);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_CREATE_BODY, true);
    writeCreatePayload2D(v, off + 4, desc);
    return createIndex;
  }

  queueUpdateBody(handle: number, desc: BodyUpdateDesc2D): void {
    const off = this.channel.ensureBatchSpace(68);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_UPDATE_BODY, true);
    writeUpdatePayload2D(v, off + 4, handle, desc);
  }

  queueDestroyBody(handle: number): void {
    const off = this.channel.ensureBatchSpace(8);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_DESTROY_BODY, true);
    v.setUint32(off + 4, handle, true);
  }

  queueSetBodyState(
    handle: number,
    x: number,
    y: number,
    angle: number,
    vx: number,
    vy: number,
    angularVelocity: number
  ): void {
    const off = this.channel.ensureBatchSpace(32);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_SET_BODY_STATE, true);
    v.setUint32(off + 4, handle, true);
    v.setFloat32(off + 8, x, true);
    v.setFloat32(off + 12, y, true);
    v.setFloat32(off + 16, angle, true);
    v.setFloat32(off + 20, vx, true);
    v.setFloat32(off + 24, vy, true);
    v.setFloat32(off + 28, angularVelocity, true);
  }

  queueApplyImpulse(handle: number, ix: number, iy: number): void {
    const off = this.channel.ensureBatchSpace(16);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_APPLY_IMPULSE, true);
    v.setUint32(off + 4, handle, true);
    v.setFloat32(off + 8, ix, true);
    v.setFloat32(off + 12, iy, true);
  }

  queueApplyImpulseCreated(createIndex: number, ix: number, iy: number): void {
    const off = this.channel.ensureBatchSpace(16);
    const v = this.channel.batchView;
    v.setUint32(off, BATCH_CMD_APPLY_IMPULSE_CREATED, true);
    v.setUint32(off + 4, createIndex, true);
    v.setFloat32(off + 8, ix, true);
    v.setFloat32(off + 12, iy, true);
  }

  hasQueuedBatch(): boolean {
    return this.channel.batchCmdCount > 0;
  }

  flushBatch(): readonly number[] {
    return this.channel.flushCommands(this.worldId, this.createdHandles);
  }

  stepAndSync(dt: number, subSteps: number): StepResult2D {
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
      slot.x = o.getFloat32(cursor + 4, true);
      slot.y = o.getFloat32(cursor + 8, true);
      slot.angle = o.getFloat32(cursor + 12, true);
      slot.vx = o.getFloat32(cursor + 16, true);
      slot.vy = o.getFloat32(cursor + 20, true);
      slot.angularVelocity = o.getFloat32(cursor + 24, true);
      cursor += 28;
    }

    cursor = this.channel.readContactBegins2D(cursor, cbCount, this.contactBegins);
    cursor = this.channel.readPairs(cursor, ceCount, this.contactEnds);
    cursor = this.channel.readPairs(cursor, sbCount, this.sensorBegins);
    this.channel.readPairs(cursor, seCount, this.sensorEnds);
    return this.stepResult;
  }

  setGravity(gx: number, gy: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, gx, true);
    v.setFloat32(8, gy, true);
    const rc = this.channel.addons.invoke("physics2d", OP_SET_GRAVITY, this.channel.cmdU8_12, null);
    this.channel.assertOk("OP_SET_GRAVITY", rc);
  }

  applyForce(handle: number, fx: number, fy: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, fx, true);
    v.setFloat32(12, fy, true);
    const rc = this.channel.addons.invoke("physics2d", OP_APPLY_FORCE, this.channel.cmdU8_16, null);
    this.channel.assertOk("OP_APPLY_FORCE", rc);
  }

  applyForceAtPoint(handle: number, fx: number, fy: number, px: number, py: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, fx, true);
    v.setFloat32(12, fy, true);
    v.setFloat32(16, px, true);
    v.setFloat32(20, py, true);
    const rc = this.channel.addons.invoke("physics2d", OP_APPLY_FORCE_AT_POINT, this.channel.cmdU8_24, null);
    this.channel.assertOk("OP_APPLY_FORCE_AT_POINT", rc);
  }

  applyImpulseAtPoint(handle: number, ix: number, iy: number, px: number, py: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, ix, true);
    v.setFloat32(12, iy, true);
    v.setFloat32(16, px, true);
    v.setFloat32(20, py, true);
    const rc = this.channel.addons.invoke("physics2d", OP_APPLY_IMPULSE_AT_POINT, this.channel.cmdU8_24, null);
    this.channel.assertOk("OP_APPLY_IMPULSE_AT_POINT", rc);
  }

  applyTorque(handle: number, torque: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, torque, true);
    const rc = this.channel.addons.invoke("physics2d", OP_APPLY_TORQUE, this.channel.cmdU8_12, null);
    this.channel.assertOk("OP_APPLY_TORQUE", rc);
  }

  applyAngularImpulse(handle: number, impulse: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setFloat32(8, impulse, true);
    const rc = this.channel.addons.invoke("physics2d", OP_APPLY_ANGULAR_IMPULSE, this.channel.cmdU8_12, null);
    this.channel.assertOk("OP_APPLY_ANGULAR_IMPULSE", rc);
  }

  setBodyAwake(handle: number, awake: boolean): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setUint32(8, awake ? 1 : 0, true);
    const rc = this.channel.addons.invoke("physics2d", OP_SET_BODY_AWAKE, this.channel.cmdU8_12, null);
    this.channel.assertOk("OP_SET_BODY_AWAKE", rc);
  }

  setBodyEnabled(handle: number, enabled: boolean): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle, true);
    v.setUint32(8, enabled ? 1 : 0, true);
    const rc = this.channel.addons.invoke("physics2d", OP_SET_BODY_ENABLED, this.channel.cmdU8_12, null);
    this.channel.assertOk("OP_SET_BODY_ENABLED", rc);
  }

  raycast(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit2D | null {
    const len = Math.hypot(dx, dy);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, ox, true);
    v.setFloat32(8, oy, true);
    v.setFloat32(12, ndx * maxDist, true);
    v.setFloat32(16, ndy * maxDist, true);
    v.setUint32(20, maskBits >>> 0, true);
    v.setUint32(24, includeSensors ? 1 : 0, true);
    const n = this.channel.addons.invoke("physics2d", OP_RAYCAST, this.channel.cmdU8_28, this.channel.outBuf);
    this.channel.assertOk("OP_RAYCAST", n);
    if(n < 4 || this.channel.outView.getUint32(0, true) === 0) return null;
    const o = this.channel.outView;
    return {
      entity: o.getFloat64(4, true) as unknown as Entity,
      x: o.getFloat32(12, true),
      y: o.getFloat32(16, true),
      nx: o.getFloat32(20, true),
      ny: o.getFloat32(24, true),
      fraction: o.getFloat32(28, true)
    };
  }

  overlapPoint(px: number, py: number, maskBits: number, includeSensors = false): Entity[] {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, px, true);
    v.setFloat32(8, py, true);
    v.setUint32(12, maskBits >>> 0, true);
    v.setUint32(16, includeSensors ? 1 : 0, true);
    return this.channel.readOverlapEntities(this.worldId, this.channel.cmdU8_20);
  }

  raycastAll(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit2D[] {
    const len = Math.hypot(dx, dy);
    if(len < 1e-8 || maxDist <= 0) return [];
    const ndx = dx / len;
    const ndy = dy / len;
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, ox, true);
    v.setFloat32(8, oy, true);
    v.setFloat32(12, ndx * maxDist, true);
    v.setFloat32(16, ndy * maxDist, true);
    v.setUint32(20, maskBits >>> 0, true);
    v.setUint32(24, includeSensors ? 1 : 0, true);
    let n = this.channel.addons.invoke("physics2d", OP_RAYCAST_ALL, this.channel.cmdU8_28, this.channel.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      this.channel.growOutBuf(this.channel.outView.getUint32(0, true));
      n = this.channel.addons.invoke("physics2d", OP_RAYCAST_ALL, this.channel.cmdU8_28, this.channel.outBuf);
    }
    this.channel.assertOk("OP_RAYCAST_ALL", n);
    if(n < 4) return [];
    const o = this.channel.outView;
    const count = o.getUint32(0, true);
    const hits: RaycastHit2D[] = [];
    let off = 4;
    for(let i = 0; i < count; i++) {
      hits.push({
        entity: o.getFloat64(off, true) as unknown as Entity,
        x: o.getFloat32(off + 8, true),
        y: o.getFloat32(off + 12, true),
        nx: o.getFloat32(off + 16, true),
        ny: o.getFloat32(off + 20, true),
        fraction: o.getFloat32(off + 24, true)
      });
      off += 28;
    }
    return hits;
  }

  shapeCast(
    shape: ShapeCastShape2D,
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit2D | null {
    const len = Math.hypot(dx, dy);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, shape.kind === "circle" ? 1 : 0, true);
    v.setFloat32(8, shape.kind === "circle" ? shape.radius : shape.halfWidth, true);
    v.setFloat32(12, shape.kind === "circle" ? 0 : shape.halfHeight, true);
    v.setFloat32(16, ox, true);
    v.setFloat32(20, oy, true);
    v.setFloat32(24, ndx * maxDist, true);
    v.setFloat32(28, ndy * maxDist, true);
    v.setUint32(32, maskBits >>> 0, true);
    v.setUint32(36, includeSensors ? 1 : 0, true);
    const n = this.channel.addons.invoke("physics2d", OP_SHAPE_CAST, this.channel.cmdU8_40, this.channel.outBuf);
    this.channel.assertOk("OP_SHAPE_CAST", n);
    if(n < 4 || this.channel.outView.getUint32(0, true) === 0) return null;
    const o = this.channel.outView;
    return {
      entity: o.getFloat64(4, true) as unknown as Entity,
      x: o.getFloat32(12, true),
      y: o.getFloat32(16, true),
      nx: o.getFloat32(20, true),
      ny: o.getFloat32(24, true),
      fraction: o.getFloat32(28, true)
    };
  }

  overlapAABB(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    maskBits: number,
    includeSensors = false
  ): Entity[] {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, Math.min(minX, maxX), true);
    v.setFloat32(8, Math.min(minY, maxY), true);
    v.setFloat32(12, Math.max(minX, maxX), true);
    v.setFloat32(16, Math.max(minY, maxY), true);
    v.setUint32(20, maskBits >>> 0, true);
    v.setUint32(24, includeSensors ? 1 : 0, true);
    return this.channel.readOverlapEntities(this.worldId, this.channel.cmdU8_28, OP_OVERLAP_AABB, "OP_OVERLAP_AABB");
  }

  clearBodyShapes(handle: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle >>> 0, true);
    const n = this.channel.addons.invoke("physics2d", OP_CLEAR_BODY_SHAPES, this.channel.cmdU8_8, this.channel.outBuf);
    this.channel.assertOk("OP_CLEAR_BODY_SHAPES", n);
  }

  addShape(handle: number, shape: ShapeDesc2D): void {
    const pts = shape.points;
    const ptCount = pts ? Math.floor(pts.length / 2) : 0;
    const byteLen = 56 + ptCount * 8;
    const buf = new ArrayBuffer(byteLen);
    const v = new DataView(buf);
    const kindCode =
      shape.shapeKind === "circle" ? 1
        : shape.shapeKind === "capsule" ? 2
          : shape.shapeKind === "polygon" ? 3
            : shape.shapeKind === "chain" ? 4
              : 0;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, handle >>> 0, true);
    v.setUint32(8, kindCode, true);
    v.setFloat32(12, shape.p0, true);
    v.setFloat32(16, shape.p1, true);
    v.setFloat32(20, shape.offsetX ?? 0, true);
    v.setFloat32(24, shape.offsetY ?? 0, true);
    v.setFloat32(28, shape.friction, true);
    v.setFloat32(32, shape.restitution, true);
    v.setFloat32(36, shape.density, true);
    v.setUint32(40, (shape.isSensor ? 1 : 0) | (shape.loop ? 2 : 0), true);
    v.setUint32(44, shape.categoryBits >>> 0, true);
    v.setUint32(48, shape.maskBits >>> 0, true);
    v.setUint32(52, ptCount >>> 0, true);
    if(pts) {
      for(let i = 0; i < ptCount; i++) {
        v.setFloat32(56 + i * 8, pts[i * 2]!, true);
        v.setFloat32(56 + i * 8 + 4, pts[i * 2 + 1]!, true);
      }
    }
    const n = this.channel.addons.invoke("physics2d", OP_ADD_SHAPE, new Uint8Array(buf), this.channel.outBuf);
    this.channel.assertOk("OP_ADD_SHAPE", n);
  }

  createJoint(desc: JointBackendDesc2D): number {
    const buf = new ArrayBuffer(64);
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
    v.setFloat32(24, desc.anchorBX ?? 0, true);
    v.setFloat32(28, desc.anchorBY ?? 0, true);
    v.setFloat32(32, desc.axisX ?? 1, true);
    v.setFloat32(36, desc.axisY ?? 0, true);
    if(desc.type === "distance") {
      v.setFloat32(40, desc.length ?? 1, true);
      v.setFloat32(44, desc.minLength ?? 0.01, true);
      v.setFloat32(48, desc.maxLength ?? (desc.length ?? 1), true);
      v.setFloat32(52, desc.hertz ?? 0, true);
      v.setFloat32(56, desc.dampingRatio ?? 0.5, true);
    } else if(desc.type === "revolute") {
      v.setFloat32(40, desc.lowerLimit ?? 0, true);
      v.setFloat32(44, desc.upperLimit ?? 0, true);
      v.setFloat32(48, desc.motorSpeed ?? 0, true);
      v.setFloat32(52, desc.maxMotorTorque ?? 100, true);
      v.setFloat32(56, 0, true);
    } else if(desc.type === "prismatic") {
      v.setFloat32(40, desc.lowerLimit ?? 0, true);
      v.setFloat32(44, desc.upperLimit ?? 0, true);
      v.setFloat32(48, desc.motorSpeed ?? 0, true);
      v.setFloat32(52, desc.maxMotorForce ?? 100, true);
      v.setFloat32(56, 0, true);
    } else if(desc.type === "weld") {
      v.setFloat32(40, desc.hertz ?? 0, true);
      v.setFloat32(44, desc.angularHertz ?? 0, true);
      v.setFloat32(48, desc.dampingRatio ?? 1, true);
      v.setFloat32(52, desc.angularDampingRatio ?? 1, true);
      v.setFloat32(56, 0, true);
    } else {
      v.setFloat32(40, desc.angularOffset ?? 0, true);
      v.setFloat32(44, desc.maxMotorForce ?? 100, true);
      v.setFloat32(48, desc.maxMotorTorque ?? 100, true);
      v.setFloat32(52, desc.correctionFactor ?? 0.3, true);
      v.setFloat32(56, 0, true);
    }
    const flags =
      (desc.collideConnected ? 1 : 0) |
      (desc.enableLimit ? 2 : 0) |
      (desc.enableMotor ? 4 : 0) |
      (desc.enableSpring ? 8 : 0);
    v.setUint32(60, flags, true);
    const n = this.channel.addons.invoke("physics2d", OP_CREATE_JOINT, new Uint8Array(buf), this.channel.outBuf);
    this.channel.assertOk("OP_CREATE_JOINT", n);
    return this.channel.outView.getUint32(0, true);
  }

  destroyJoint(jointHandle: number): void {
    const v = this.channel.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setUint32(4, jointHandle >>> 0, true);
    const n = this.channel.addons.invoke("physics2d", OP_DESTROY_JOINT, this.channel.cmdU8_8, this.channel.outBuf);
    this.channel.assertOk("OP_DESTROY_JOINT", n);
  }

  moveCharacter(options: MoveCharacterOptions2D): MoveCharacterResult2D {
    const buf = new ArrayBuffer(44);
    const v = new DataView(buf);
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, options.x, true);
    v.setFloat32(8, options.y, true);
    v.setFloat32(12, options.radius, true);
    v.setFloat32(16, options.halfLength ?? 0, true);
    v.setFloat32(20, options.dx, true);
    v.setFloat32(24, options.dy, true);
    v.setUint32(28, (options.maxIterations ?? 4) >>> 0, true);
    v.setUint32(32, (options.maskBits ?? 0xffffffff) >>> 0, true);
    v.setFloat64(36, options.excludeEntity ? (options.excludeEntity as unknown as number) : 0, true);
    const n = this.channel.addons.invoke("physics2d", OP_MOVE_CHARACTER, new Uint8Array(buf), this.channel.outBuf);
    this.channel.assertOk("OP_MOVE_CHARACTER", n);
    const o = this.channel.outView;
    const outFlags = o.getUint32(8, true);
    const hitEnt = o.getFloat64(20, true);
    return {
      x: o.getFloat32(0, true),
      y: o.getFloat32(4, true),
      collided: (outFlags & 1) !== 0,
      grounded: (outFlags & 2) !== 0,
      hitNormalX: o.getFloat32(12, true),
      hitNormalY: o.getFloat32(16, true),
      hitEntity: hitEnt > 0 ? (hitEnt as unknown as Entity) : null
    };
  }

  destroy(): void {
    if(this.destroyed) return;
    this.destroyed = true;
    this.channel.destroyWorld(this.worldId);
  }
}

interface HeadlessBody2D {
  handle: number,
  listIndex: number,
  entity: Entity,
  type: BodyType2D,
  x: number,
  y: number,
  angle: number,
  vx: number,
  vy: number,
  angularVelocity: number,
  fixedRotation: boolean,
  ccd: boolean,
  awake: boolean,
  enabled: boolean,
  fx: number,
  fy: number,
  torque: number,
  invInertia: number,
  linearDamping: number,
  angularDamping: number,
  gravityScale: number,
  hx: number,
  hy: number,
  friction: number,
  restitution: number,
  invMass: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number,
  dirty: boolean
}

type HeadlessBatchOp2D =
  | { readonly kind: "create", readonly desc: BodyCreateDesc2D }
  | { readonly kind: "destroy", readonly handle: number }
  | { readonly kind: "update", readonly handle: number, readonly desc: BodyUpdateDesc2D }
  | {
    readonly kind: "setState",
    readonly handle: number,
    readonly x: number,
    readonly y: number,
    readonly angle: number,
    readonly vx: number,
    readonly vy: number,
    readonly angularVelocity: number
  }
  | { readonly kind: "impulse", readonly handle: number, readonly ix: number, readonly iy: number }
  | { readonly kind: "impulseCreated", readonly createIndex: number, readonly ix: number, readonly iy: number };

function computeExtents2D(shapeKind: ShapeKind2D, p0: number, p1: number): { hx: number, hy: number } {
  const hx = Math.max(0.001, p0);
  const hy = shapeKind === "circle"
    ? Math.max(0.001, p0)
    : shapeKind === "capsule"
      ? Math.max(0.001, p0 + p1)
      : Math.max(0.001, p1);
  return { hx, hy };
}

/** Deterministic pure-TS 2D physics backend for headless unit tests without the native host. */
export class HeadlessPhysics2DBackend implements Physics2DBackend {
  readonly kind = "headless" as const;
  private gx: number;
  private gy: number;
  private readonly bodies = new Map<number, HeadlessBody2D>();
  private readonly bodyList: HeadlessBody2D[] = [];
  private readonly joints = new Map<number, JointBackendDesc2D>();
  private nextJointHandle = 1;
  private readonly handleAlloc = new HeadlessHandleAllocator();
  private readonly pairTracker = new HeadlessPairTracker();
  private readonly batchQueue: HeadlessBatchOp2D[] = [];
  private batchCreateCount = 0;
  private readonly createdHandles: number[] = [];
  private readonly bodyPool = new SyncedBodyPool<MutableSyncedBody2D>(createSyncedBody2D);
  private readonly contactBegins = new EntityPairPool();
  private readonly contactEnds = new EntityPairPool();
  private readonly sensorBegins = new EntityPairPool();
  private readonly sensorEnds = new EntityPairPool();
  private readonly stepResult: StepResult2D;
  private readonly prevX: number[] = [];
  private readonly prevY: number[] = [];
  private readonly prevAngle: number[] = [];
  private readonly prevVx: number[] = [];
  private readonly prevVy: number[] = [];
  private readonly prevAvel: number[] = [];

  constructor(gravityX: number, gravityY: number) {
    this.gx = gravityX;
    this.gy = gravityY;
    this.stepResult = {
      createdHandles: this.createdHandles,
      bodies: this.bodyPool.items,
      contactBegins: this.contactBegins.items,
      contactEnds: this.contactEnds.items,
      sensorBegins: this.sensorBegins.items,
      sensorEnds: this.sensorEnds.items
    };
  }

  createBody(desc: BodyCreateDesc2D): number {
    const handle = this.handleAlloc.alloc();
    const { hx, hy } = computeExtents2D(desc.shapeKind, desc.p0, desc.p1);
    const area = 4 * hx * hy;
    const mass = desc.type === "dynamic" ? Math.max(0.01, area * Math.max(0.01, desc.density)) : 0;
    const body: HeadlessBody2D = {
      handle,
      listIndex: this.bodyList.length,
      entity: desc.entity,
      type: desc.type,
      x: desc.x,
      y: desc.y,
      angle: desc.angle,
      vx: desc.vx,
      vy: desc.vy,
      angularVelocity: desc.angularVelocity,
      fixedRotation: desc.fixedRotation,
      ccd: desc.ccd ?? false,
      awake: true,
      enabled: true,
      fx: 0,
      fy: 0,
      torque: 0,
      invInertia: mass > 0 && !desc.fixedRotation ? 1 / Math.max(0.01, mass * (hx * hx + hy * hy) / 3) : 0,
      linearDamping: desc.linearDamping,
      angularDamping: desc.angularDamping,
      gravityScale: desc.gravityScale,
      hx,
      hy,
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

  updateBody(handle: number, desc: BodyUpdateDesc2D): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    const { hx, hy } = computeExtents2D(desc.shapeKind, desc.p0, desc.p1);
    const area = 4 * hx * hy;
    const mass = desc.type === "dynamic" ? Math.max(0.01, area * Math.max(0.01, desc.density)) : 0;
    b.type = desc.type;
    b.fixedRotation = desc.fixedRotation;
    b.ccd = desc.ccd ?? false;
    b.invInertia = mass > 0 && !desc.fixedRotation ? 1 / Math.max(0.01, mass * (hx * hx + hy * hy) / 3) : 0;
    b.linearDamping = desc.linearDamping;
    b.angularDamping = desc.angularDamping;
    b.gravityScale = desc.gravityScale;
    b.hx = hx;
    b.hy = hy;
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
    x: number,
    y: number,
    angle: number,
    vx: number,
    vy: number,
    angularVelocity: number
  ): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    b.x = x;
    b.y = y;
    b.angle = angle;
    b.vx = vx;
    b.vy = vy;
    b.angularVelocity = angularVelocity;
    if(b.type !== "static") {
      b.awake = true;
      b.dirty = true;
    }
  }

  setGravity(gx: number, gy: number): void {
    this.gx = gx;
    this.gy = gy;
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(b.type === "dynamic" && b.enabled) b.awake = true;
    }
  }

  applyForce(handle: number, fx: number, fy: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.fx += fx;
    b.fy += fy;
    b.awake = true;
    b.dirty = true;
  }

  applyForceAtPoint(handle: number, fx: number, fy: number, px: number, py: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.fx += fx;
    b.fy += fy;
    if(!b.fixedRotation) {
      b.torque += (px - b.x) * fy - (py - b.y) * fx;
    }
    b.awake = true;
    b.dirty = true;
  }

  applyImpulse(handle: number, ix: number, iy: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
    b.awake = true;
    b.dirty = true;
  }

  applyImpulseAtPoint(handle: number, ix: number, iy: number, px: number, py: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || !b.enabled) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
    if(!b.fixedRotation && b.invInertia > 0) {
      b.angularVelocity += ((px - b.x) * iy - (py - b.y) * ix) * b.invInertia;
    }
    b.awake = true;
    b.dirty = true;
  }

  applyTorque(handle: number, torque: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || b.fixedRotation || !b.enabled) return;
    b.torque += torque;
    b.awake = true;
    b.dirty = true;
  }

  applyAngularImpulse(handle: number, impulse: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0 || b.fixedRotation || b.invInertia === 0 || !b.enabled) return;
    b.angularVelocity += impulse * b.invInertia;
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
      b.angularVelocity = 0;
      b.fx = 0;
      b.fy = 0;
      b.torque = 0;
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

  queueCreateBody(desc: BodyCreateDesc2D): number {
    const idx = this.batchCreateCount++;
    this.batchQueue.push({ kind: "create", desc: { ...desc } });
    return idx;
  }

  queueUpdateBody(handle: number, desc: BodyUpdateDesc2D): void {
    this.batchQueue.push({ kind: "update", handle, desc: { ...desc } });
  }

  queueDestroyBody(handle: number): void {
    this.batchQueue.push({ kind: "destroy", handle });
  }

  queueSetBodyState(
    handle: number,
    x: number,
    y: number,
    angle: number,
    vx: number,
    vy: number,
    angularVelocity: number
  ): void {
    this.batchQueue.push({ kind: "setState", handle, x, y, angle, vx, vy, angularVelocity });
  }

  queueApplyImpulse(handle: number, ix: number, iy: number): void {
    this.batchQueue.push({ kind: "impulse", handle, ix, iy });
  }

  queueApplyImpulseCreated(createIndex: number, ix: number, iy: number): void {
    this.batchQueue.push({ kind: "impulseCreated", createIndex, ix, iy });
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
            this.setBodyState(op.handle, op.x, op.y, op.angle, op.vx, op.vy, op.angularVelocity);
            break;
          case "impulse":
            this.applyImpulse(op.handle, op.ix, op.iy);
            break;
          case "impulseCreated": {
            const h = this.createdHandles[op.createIndex];
            if(h !== undefined) this.applyImpulse(h, op.ix, op.iy);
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

  stepAndSync(dt: number, subSteps: number): StepResult2D {
    this.flushBatch();

    const list = this.bodyList;
    const n = list.length;
    for(let i = 0; i < n; i++) {
      const b = list[i]!;
      this.prevX[i] = b.x;
      this.prevY[i] = b.y;
      this.prevAngle[i] = b.angle;
      this.prevVx[i] = b.vx;
      this.prevVy[i] = b.vy;
      this.prevAvel[i] = b.angularVelocity;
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
          if(!b.fixedRotation && b.invInertia > 0) {
            b.angularVelocity += b.torque * b.invInertia * stepDt;
          }
          const damp = Math.max(0, 1 - b.linearDamping * stepDt);
          b.vx *= damp;
          b.vy *= damp;
          const angDamp = Math.max(0, 1 - b.angularDamping * stepDt);
          b.angularVelocity *= angDamp;
          // CCD sweep against static bodies for fast-moving bullet bodies
          const dxStep = b.vx * stepDt;
          const dyStep = b.vy * stepDt;
          const distStep = Math.hypot(dxStep, dyStep);
          if(b.ccd && distStep > Math.min(b.hx, b.hy) * 0.5 && !b.isSensor) {
            const hit = this.shapeCast(
              { kind: "box", halfWidth: b.hx, halfHeight: b.hy },
              b.x,
              b.y,
              dxStep,
              dyStep,
              distStep,
              b.maskBits,
              false,
              b.handle
            );
            if(hit) {
              b.x += dxStep * Math.max(0, hit.fraction - 1e-3);
              b.y += dyStep * Math.max(0, hit.fraction - 1e-3);
              const vn = b.vx * hit.nx + b.vy * hit.ny;
              if(vn < 0) {
                b.vx -= (1 + b.restitution) * vn * hit.nx;
                b.vy -= (1 + b.restitution) * vn * hit.ny;
              }
              if(!b.fixedRotation) b.angle += b.angularVelocity * stepDt;
              continue;
            }
          }
          b.x += dxStep;
          b.y += dyStep;
          if(!b.fixedRotation) b.angle += b.angularVelocity * stepDt;
        } else if(b.type === "kinematic") {
          b.x += b.vx * stepDt;
          b.y += b.vy * stepDt;
          b.angle += b.angularVelocity * stepDt;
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

          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const ox = a.hx + b.hx - Math.abs(dx);
          const oy = a.hy + b.hy - Math.abs(dy);
          if(ox <= 0 || oy <= 0) continue;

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
          let pen = 0;
          if(ox < oy) {
            nx = dx < 0 ? -1 : 1;
            pen = ox;
          } else {
            ny = dy < 0 ? -1 : 1;
            pen = oy;
          }

          const cpx = 0.5 * (a.x + nx * a.hx + b.x - nx * b.hx);
          const cpy = 0.5 * (a.y + ny * a.hy + b.y - ny * b.hy);

          const corr = pen / totalInvMass;
          a.x -= nx * corr * a.invMass;
          a.y -= ny * corr * a.invMass;
          b.x += nx * corr * b.invMass;
          b.y += ny * corr * b.invMass;

          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const vn = rvx * nx + rvy * ny;
          let jImp = 0;
          if(vn < 0) {
            const e = Math.max(a.restitution, b.restitution);
            jImp = (-(1 + e) * vn) / totalInvMass;
            a.vx -= nx * jImp * a.invMass;
            a.vy -= ny * jImp * a.invMass;
            b.vx += nx * jImp * b.invMass;
            b.vy += ny * jImp * b.invMass;

            // Tangential Coulomb friction
            const tx = -ny;
            const ty = nx;
            const vt = rvx * tx + rvy * ty;
            if(Math.abs(vt) > 1e-6) {
              const mu = Math.sqrt(Math.max(0, a.friction) * Math.max(0, b.friction));
              const maxJt = mu * jImp;
              const jt = Math.max(-maxJt, Math.min(maxJt, -vt / totalInvMass));
              a.vx -= tx * jt * a.invMass;
              a.vy -= ty * jt * a.invMass;
              b.vx += tx * jt * b.invMass;
              b.vy += ty * jt * b.invMass;
            }
          }
          this.pairTracker.recordContact(
            a.handle,
            b.handle,
            a.entity,
            b.entity,
            { x: cpx, y: cpy },
            { x: nx, y: ny },
            jImp
          );
        }
      }

      // Solve active joints
      for(const j of this.joints.values()) {
        const a = this.bodies.get(j.handleA);
        const b = this.bodies.get(j.handleB);
        if(!a || !b || !a.enabled || !b.enabled) continue;
        const totalInv = a.invMass + b.invMass;
        if(totalInv <= 0) continue;

        if(j.type === "distance") {
          const ax = a.x + (j.anchorAX ?? 0);
          const ay = a.y + (j.anchorAY ?? 0);
          const bx = b.x + (j.anchorBX ?? 0);
          const by = b.y + (j.anchorBY ?? 0);
          const dx = bx - ax;
          const dy = by - ay;
          const dist = Math.hypot(dx, dy);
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
            const corr = err / totalInv;
            a.x += nx * corr * a.invMass;
            a.y += ny * corr * a.invMass;
            b.x -= nx * corr * b.invMass;
            b.y -= ny * corr * b.invMass;
            const rvx = b.vx - a.vx;
            const rvy = b.vy - a.vy;
            const vn = rvx * nx + rvy * ny;
            const imp = vn / totalInv;
            a.vx += nx * imp * a.invMass;
            a.vy += ny * imp * a.invMass;
            b.vx -= nx * imp * b.invMass;
            b.vy -= ny * imp * b.invMass;
          }
        } else if(j.type === "revolute" || j.type === "weld") {
          const ax = a.x + (j.anchorAX ?? 0);
          const ay = a.y + (j.anchorAY ?? 0);
          const bx = b.x + (j.anchorBX ?? 0);
          const by = b.y + (j.anchorBY ?? 0);
          const dx = bx - ax;
          const dy = by - ay;
          a.x += (dx / totalInv) * a.invMass;
          a.y += (dy / totalInv) * a.invMass;
          b.x -= (dx / totalInv) * b.invMass;
          b.y -= (dy / totalInv) * b.invMass;
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          a.vx += (rvx / totalInv) * a.invMass;
          a.vy += (rvy / totalInv) * a.invMass;
          b.vx -= (rvx / totalInv) * b.invMass;
          b.vy -= (rvy / totalInv) * b.invMass;
          if(j.type === "weld") {
            const dAng = b.angle - a.angle;
            if(b.type === "dynamic" && !b.fixedRotation) {
              b.angle -= dAng * 0.5;
              b.angularVelocity = a.angularVelocity;
            }
          } else if(j.enableMotor && b.type === "dynamic" && !b.fixedRotation) {
            b.angularVelocity = j.motorSpeed ?? 0;
          }
        } else if(j.type === "prismatic") {
          const alen = Math.hypot(j.axisX ?? 1, j.axisY ?? 0) || 1;
          const ux = (j.axisX ?? 1) / alen;
          const uy = (j.axisY ?? 0) / alen;
          const px = -uy;
          const py = ux;
          const dx = (b.x + (j.anchorBX ?? 0)) - (a.x + (j.anchorAX ?? 0));
          const dy = (b.y + (j.anchorBY ?? 0)) - (a.y + (j.anchorAY ?? 0));
          const perp = dx * px + dy * py;
          a.x += (px * perp / totalInv) * a.invMass;
          a.y += (py * perp / totalInv) * a.invMass;
          b.x -= (px * perp / totalInv) * b.invMass;
          b.y -= (py * perp / totalInv) * b.invMass;
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const vPerp = rvx * px + rvy * py;
          a.vx += (px * vPerp / totalInv) * a.invMass;
          a.vy += (py * vPerp / totalInv) * a.invMass;
          b.vx -= (px * vPerp / totalInv) * b.invMass;
          b.vy -= (py * vPerp / totalInv) * b.invMass;
          const along = dx * ux + dy * uy;
          if(j.enableLimit) {
            const lo = j.lowerLimit ?? 0;
            const hi = j.upperLimit ?? 0;
            if(along < lo || along > hi) {
              const clampErr = along < lo ? along - lo : along - hi;
              a.x += (ux * clampErr / totalInv) * a.invMass;
              a.y += (uy * clampErr / totalInv) * a.invMass;
              b.x -= (ux * clampErr / totalInv) * b.invMass;
              b.y -= (uy * clampErr / totalInv) * b.invMass;
            }
          }
          if(j.enableMotor && b.type === "dynamic") {
            const spd = j.motorSpeed ?? 0;
            b.vx = a.vx + ux * spd;
            b.vy = a.vy + uy * spd;
          }
        } else if(j.type === "motor") {
          const targetX = a.x + (j.anchorAX ?? 0);
          const targetY = a.y + (j.anchorAY ?? 0);
          const corr = j.correctionFactor ?? 0.3;
          if(b.type === "dynamic") {
            b.vx += (targetX - b.x) * corr / Math.max(1e-4, stepDt) * 0.25;
            b.vy += (targetY - b.y) * corr / Math.max(1e-4, stepDt) * 0.25;
            if(!b.fixedRotation) {
              b.angularVelocity += ((a.angle + (j.angularOffset ?? 0)) - b.angle) * corr * 10;
            }
          }
        }
      }
    }

    for(let i = 0; i < n; i++) {
      const b = list[i]!;
      b.fx = 0;
      b.fy = 0;
      b.torque = 0;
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
        Math.abs(b.x - this.prevX[i]!) > 1e-6 ||
        Math.abs(b.y - this.prevY[i]!) > 1e-6 ||
        Math.abs(b.angle - this.prevAngle[i]!) > 1e-6 ||
        Math.abs(b.vx - this.prevVx[i]!) > 1e-6 ||
        Math.abs(b.vy - this.prevVy[i]!) > 1e-6 ||
        Math.abs(b.angularVelocity - this.prevAvel[i]!) > 1e-6;
      b.dirty = false;
      if(!moved) continue;
      const slot = this.bodyPool.acquire();
      slot.handle = b.handle;
      slot.x = b.x;
      slot.y = b.y;
      slot.angle = b.angle;
      slot.vx = b.vx;
      slot.vy = b.vy;
      slot.angularVelocity = b.angularVelocity;
    }

    return this.stepResult;
  }

  raycast(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit2D | null {
    const len = Math.hypot(dx, dy);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    let bestT = maxDist;
    let bestHit: RaycastHit2D | null = null;

    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      const minX = b.x - b.hx;
      const maxX = b.x + b.hx;
      const minY = b.y - b.hy;
      const maxY = b.y + b.hy;

      if(ndx === 0 && (ox < minX || ox > maxX)) continue;
      if(ndy === 0 && (oy < minY || oy > maxY)) continue;
      const tx1 = ndx !== 0 ? (minX - ox) / ndx : -Infinity;
      const tx2 = ndx !== 0 ? (maxX - ox) / ndx : Infinity;
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);

      const ty1 = ndy !== 0 ? (minY - oy) / ndy : -Infinity;
      const ty2 = ndy !== 0 ? (maxY - oy) / ndy : Infinity;
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);

      const tEnter = Math.max(tminX, tminY);
      const tExit = Math.min(tmaxX, tmaxY);
      if(tExit >= Math.max(0, tEnter) && tEnter >= 0 && tEnter <= bestT) {
        bestT = tEnter;
        const hitX = tminX > tminY;
        bestHit = {
          entity: b.entity,
          x: ox + ndx * tEnter,
          y: oy + ndy * tEnter,
          nx: hitX ? (ndx > 0 ? -1 : 1) : 0,
          ny: hitX ? 0 : (ndy > 0 ? -1 : 1),
          fraction: maxDist > 0 ? tEnter / maxDist : 0
        };
      }
    }
    return bestHit;
  }

  overlapPoint(px: number, py: number, maskBits: number, includeSensors = false): Entity[] {
    const hits: Entity[] = [];
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      if(Math.abs(px - b.x) <= b.hx && Math.abs(py - b.y) <= b.hy) {
        hits.push(b.entity);
      }
    }
    return hits;
  }

  raycastAll(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false
  ): RaycastHit2D[] {
    const len = Math.hypot(dx, dy);
    if(len < 1e-8 || maxDist <= 0) return [];
    const ndx = dx / len;
    const ndy = dy / len;
    const hits: RaycastHit2D[] = [];
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      const minX = b.x - b.hx;
      const maxX = b.x + b.hx;
      const minY = b.y - b.hy;
      const maxY = b.y + b.hy;
      if(ndx === 0 && (ox < minX || ox > maxX)) continue;
      if(ndy === 0 && (oy < minY || oy > maxY)) continue;
      const tx1 = ndx !== 0 ? (minX - ox) / ndx : -Infinity;
      const tx2 = ndx !== 0 ? (maxX - ox) / ndx : Infinity;
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);
      const ty1 = ndy !== 0 ? (minY - oy) / ndy : -Infinity;
      const ty2 = ndy !== 0 ? (maxY - oy) / ndy : Infinity;
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);
      const tEnter = Math.max(tminX, tminY);
      const tExit = Math.min(tmaxX, tmaxY);
      if(tExit >= Math.max(0, tEnter) && tEnter >= 0 && tEnter <= maxDist) {
        const hitX = tminX > tminY;
        hits.push({
          entity: b.entity,
          x: ox + ndx * tEnter,
          y: oy + ndy * tEnter,
          nx: hitX ? (ndx > 0 ? -1 : 1) : 0,
          ny: hitX ? 0 : (ndy > 0 ? -1 : 1),
          fraction: tEnter / maxDist
        });
      }
    }
    hits.sort((a, b) => a.fraction - b.fraction);
    return hits;
  }

  shapeCast(
    shape: ShapeCastShape2D,
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    maskBits: number,
    includeSensors = false,
    ignoreHandle = 0
  ): RaycastHit2D | null {
    const len = Math.hypot(dx, dy);
    if(len < 1e-8 || maxDist <= 0) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const padX = shape.kind === "circle" ? Math.max(0.001, shape.radius) : Math.max(0.001, shape.halfWidth);
    const padY = shape.kind === "circle" ? Math.max(0.001, shape.radius) : Math.max(0.001, shape.halfHeight);
    let bestT = maxDist;
    let bestHit: RaycastHit2D | null = null;
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled || b.handle === ignoreHandle) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      const minX = b.x - b.hx - padX;
      const maxX = b.x + b.hx + padX;
      const minY = b.y - b.hy - padY;
      const maxY = b.y + b.hy + padY;
      if(ndx === 0 && (ox < minX || ox > maxX)) continue;
      if(ndy === 0 && (oy < minY || oy > maxY)) continue;
      const tx1 = ndx !== 0 ? (minX - ox) / ndx : -Infinity;
      const tx2 = ndx !== 0 ? (maxX - ox) / ndx : Infinity;
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);
      const ty1 = ndy !== 0 ? (minY - oy) / ndy : -Infinity;
      const ty2 = ndy !== 0 ? (maxY - oy) / ndy : Infinity;
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);
      const tEnter = Math.max(tminX, tminY);
      const tExit = Math.min(tmaxX, tmaxY);
      if(tExit >= Math.max(0, tEnter) && tEnter >= 0 && tEnter <= bestT) {
        bestT = tEnter;
        const hitX = tminX > tminY;
        const nx = hitX ? (ndx > 0 ? -1 : 1) : 0;
        const ny = hitX ? 0 : (ndy > 0 ? -1 : 1);
        bestHit = {
          entity: b.entity,
          x: ox + ndx * tEnter - nx * padX,
          y: oy + ndy * tEnter - ny * padY,
          nx,
          ny,
          fraction: tEnter / maxDist
        };
      }
    }
    return bestHit;
  }

  overlapAABB(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    maskBits: number,
    includeSensors = false
  ): Entity[] {
    const loX = Math.min(minX, maxX);
    const hiX = Math.max(minX, maxX);
    const loY = Math.min(minY, maxY);
    const hiY = Math.max(minY, maxY);
    const hits: Entity[] = [];
    for(let i = 0; i < this.bodyList.length; i++) {
      const b = this.bodyList[i]!;
      if(!b.enabled) continue;
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      if(b.x + b.hx >= loX && b.x - b.hx <= hiX && b.y + b.hy >= loY && b.y - b.hy <= hiY) {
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
  }

  addShape(handle: number, shape: ShapeDesc2D): void {
    const b = this.bodies.get(handle);
    if(!b) return;
    const ox = Math.abs(shape.offsetX ?? 0);
    const oy = Math.abs(shape.offsetY ?? 0);
    let sx = 0.5;
    let sy = 0.5;
    if((shape.shapeKind === "polygon" || shape.shapeKind === "chain") && shape.points && shape.points.length >= 2) {
      let maxX = 0.01;
      let maxY = 0.01;
      for(let i = 0; i + 1 < shape.points.length; i += 2) {
        maxX = Math.max(maxX, Math.abs(shape.points[i]! + (shape.offsetX ?? 0)));
        maxY = Math.max(maxY, Math.abs(shape.points[i + 1]! + (shape.offsetY ?? 0)));
      }
      sx = maxX;
      sy = maxY;
    } else {
      const ext = computeExtents2D(shape.shapeKind, shape.p0, shape.p1);
      sx = ext.hx + ox;
      sy = ext.hy + oy;
    }
    b.hx = Math.max(b.hx, sx);
    b.hy = Math.max(b.hy, sy);
    b.friction = shape.friction;
    b.restitution = shape.restitution;
    b.isSensor = shape.isSensor;
    b.categoryBits = shape.categoryBits >>> 0;
    b.maskBits = shape.maskBits >>> 0;
  }

  createJoint(desc: JointBackendDesc2D): number {
    const id = this.nextJointHandle++;
    this.joints.set(id, desc);
    return id;
  }

  destroyJoint(jointHandle: number): void {
    this.joints.delete(jointHandle);
  }

  moveCharacter(options: MoveCharacterOptions2D): MoveCharacterResult2D {
    const r = Math.max(0.01, options.radius);
    const hh = Math.max(0, options.halfLength ?? 0);
    const maskBits = (options.maskBits ?? 0xffffffff) >>> 0;
    const exclude = options.excludeEntity;
    const capHx = r;
    const capHy = r + hh;

    let px = options.x + options.dx;
    let py = options.y + options.dy;
    let collided = false;
    let grounded = false;
    let hitNormalX = 0;
    let hitNormalY = 0;
    let hitEntity: Entity | null = null;

    const maxIters = Math.max(1, Math.min(8, options.maxIterations ?? 4));
    for(let iter = 0; iter < maxIters; iter++) {
      let resolvedAny = false;
      for(let i = 0; i < this.bodyList.length; i++) {
        const b = this.bodyList[i]!;
        if(!b.enabled || b.isSensor) continue;
        if((b.categoryBits & maskBits) === 0) continue;
        if(exclude !== undefined && b.entity === exclude) continue;

        const dx = px - b.x;
        const dy = py - b.y;
        const ox = capHx + b.hx - Math.abs(dx);
        const oy = capHy + b.hy - Math.abs(dy);
        if(ox > 0 && oy > 0) {
          resolvedAny = true;
          let nx = 0;
          let ny = 0;
          if(ox < oy) {
            nx = dx < 0 ? -1 : 1;
            px += nx * ox;
          } else {
            ny = dy < 0 ? -1 : 1;
            py += ny * oy;
          }
          if(!collided || ny > 0.5) {
            hitNormalX = nx;
            hitNormalY = ny;
            hitEntity = b.entity;
          }
          collided = true;
          if(ny > 0.5) grounded = true;
        }
      }
      if(!resolvedAny) break;
    }

    return { x: px, y: py, collided, grounded, hitNormalX, hitNormalY, hitEntity };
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
