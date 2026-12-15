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
  HeadlessHandleAllocator,
  HeadlessPairTracker,
  OP_APPLY_IMPULSE,
  OP_CREATE_BODY,
  OP_CREATE_WORLD,
  OP_DESTROY_BODY,
  OP_RAYCAST,
  OP_SET_BODY_STATE,
  OP_UPDATE_BODY,
  PhysicsNativeChannel,
  SyncedBodyPool,
  type PhysicsBodyType,
  type PhysicsEntityPair,
  type PhysicsStepResult
} from "../../physics-shared/src/protocol.ts";

export type BodyType3D = PhysicsBodyType;
export type ShapeKind3D = "box" | "sphere" | "capsule";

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
  applyImpulse(handle: number, ix: number, iy: number, iz: number): void,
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
  overlapPoint(px: number, py: number, pz: number, maskBits: number, includeSensors?: boolean): Entity[],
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
  v.setUint32(base + 64, desc.lockRotation ? 1 : 0, true);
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
  v.setUint32(base + 8, desc.lockRotation ? 1 : 0, true);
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

    cursor = this.channel.readPairs(cursor, cbCount, this.contactBegins);
    cursor = this.channel.readPairs(cursor, ceCount, this.contactEnds);
    cursor = this.channel.readPairs(cursor, sbCount, this.sensorBegins);
    this.channel.readPairs(cursor, seCount, this.sensorEnds);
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
  private readonly gx: number;
  private readonly gy: number;
  private readonly gz: number;
  private readonly bodies = new Map<number, HeadlessBody3D>();
  private readonly bodyList: HeadlessBody3D[] = [];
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
    if(b.type !== "static") b.dirty = true;
  }

  applyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
    b.vz += iz * b.invMass;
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
        if(b.type === "dynamic") {
          b.vx += this.gx * b.gravityScale * stepDt;
          b.vy += this.gy * b.gravityScale * stepDt;
          b.vz += this.gz * b.gravityScale * stepDt;
          const damp = Math.max(0, 1 - b.linearDamping * stepDt);
          b.vx *= damp;
          b.vy *= damp;
          b.vz *= damp;
          const angDamp = Math.max(0, 1 - b.angularDamping * stepDt);
          b.avx *= angDamp;
          b.avy *= angDamp;
          b.avz *= angDamp;
          b.px += b.vx * stepDt;
          b.py += b.vy * stepDt;
          b.pz += b.vz * stepDt;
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
        for(let j = i + 1; j < n; j++) {
          const b = list[j]!;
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

          this.pairTracker.recordContact(a.handle, b.handle, a.entity, b.entity);

          const totalInvMass = a.invMass + b.invMass;
          if(totalInvMass <= 0) continue;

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
          if(vn < 0) {
            const e = Math.max(a.restitution, b.restitution);
            const jImp = (-(1 + e) * vn) / totalInvMass;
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
        }
      }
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

      const tx1 = ldx !== 0 ? (-b.hx - lox) / ldx : (lox >= -b.hx && lox <= b.hx ? -Infinity : Infinity);
      const tx2 = ldx !== 0 ? (b.hx - lox) / ldx : (lox >= -b.hx && lox <= b.hx ? Infinity : -Infinity);
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);

      const ty1 = ldy !== 0 ? (-b.hy - loy) / ldy : (loy >= -b.hy && loy <= b.hy ? -Infinity : Infinity);
      const ty2 = ldy !== 0 ? (b.hy - loy) / ldy : (loy >= -b.hy && loy <= b.hy ? Infinity : -Infinity);
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);

      const tz1 = ldz !== 0 ? (-b.hz - loz) / ldz : (loz >= -b.hz && loz <= b.hz ? -Infinity : Infinity);
      const tz2 = ldz !== 0 ? (b.hz - loz) / ldz : (loz >= -b.hz && loz <= b.hz ? Infinity : -Infinity);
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

  destroy(): void {
    this.bodies.clear();
    this.bodyList.length = 0;
    this.handleAlloc.clear();
    this.pairTracker.clear();
    this.batchQueue.length = 0;
    this.batchCreateCount = 0;
    this.createdHandles.length = 0;
  }
}
