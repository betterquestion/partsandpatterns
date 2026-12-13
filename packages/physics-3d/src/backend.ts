import type { Entity } from "partsandpatterns/ecs";
import type { NativeHostAddonsBinding } from "partsandpatterns/platform";

export type BodyType3D = "static" | "kinematic" | "dynamic";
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

export interface EntityPair3D {
  readonly a: Entity,
  readonly b: Entity
}

export interface StepResult3D {
  readonly bodies: readonly SyncedBody3D[],
  readonly contactBegins: readonly EntityPair3D[],
  readonly contactEnds: readonly EntityPair3D[],
  readonly sensorBegins: readonly EntityPair3D[],
  readonly sensorEnds: readonly EntityPair3D[]
}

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

const OP_CREATE_WORLD = 1;
const OP_DESTROY_WORLD = 2;
const OP_CREATE_BODY = 3;
const OP_DESTROY_BODY = 4;
const OP_SET_BODY_STATE = 5;
const OP_APPLY_IMPULSE = 6;
const OP_STEP_AND_SYNC = 7;
const OP_RAYCAST = 8;
const OP_OVERLAP_POINT = 9;
const OP_UPDATE_BODY = 10;
const OP_READ_PENDING_STEP = 11;

const ERR_BUFFER_TOO_SMALL = -5;

export class NativeBox3DBackend implements Physics3DBackend {
  readonly kind = "box3d" as const;
  private readonly addons: NativeHostAddonsBinding;
  private readonly worldId: number;
  private readonly cmdBuf = new ArrayBuffer(160);
  private readonly cmdView = new DataView(this.cmdBuf);
  private outBuf: ArrayBuffer;
  private outView: DataView;
  private destroyed = false;

  constructor(
    addons: NativeHostAddonsBinding,
    gx: number,
    gy: number,
    gz: number,
    initialOutBufBytes = 512 * 1024
  ) {
    this.addons = addons;
    const cap = Math.max(64, initialOutBufBytes);
    this.outBuf = new ArrayBuffer(cap);
    this.outView = new DataView(this.outBuf);
    this.cmdView.setFloat32(0, gx, true);
    this.cmdView.setFloat32(4, gy, true);
    this.cmdView.setFloat32(8, gz, true);
    const n = this.addons.invoke("physics3d", OP_CREATE_WORLD, new Uint8Array(this.cmdBuf, 0, 12), this.outBuf);
    if(n < 4) {
      throw new Error(`Box3D OP_CREATE_WORLD failed (code ${n})`);
    }
    this.worldId = this.outView.getUint32(0, true);
  }

  private growOutBuf(requiredBytes: number): void {
    const nextCap = Math.max(requiredBytes, this.outBuf.byteLength * 2);
    this.outBuf = new ArrayBuffer(nextCap);
    this.outView = new DataView(this.outBuf);
  }

  private assertOk(opName: string, rc: number): void {
    if(rc < 0) {
      throw new Error(`Box3D ${opName} failed (code ${rc})`);
    }
  }

  createBody(desc: BodyCreateDesc3D): number {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat64(4, desc.entity as unknown as number, true);
    v.setUint32(12, desc.type === "static" ? 0 : desc.type === "kinematic" ? 1 : 2, true);
    v.setFloat32(16, desc.px, true);
    v.setFloat32(20, desc.py, true);
    v.setFloat32(24, desc.pz, true);
    v.setFloat32(28, desc.qx, true);
    v.setFloat32(32, desc.qy, true);
    v.setFloat32(36, desc.qz, true);
    v.setFloat32(40, desc.qw, true);
    v.setFloat32(44, desc.vx, true);
    v.setFloat32(48, desc.vy, true);
    v.setFloat32(52, desc.vz, true);
    v.setFloat32(56, desc.avx, true);
    v.setFloat32(60, desc.avy, true);
    v.setFloat32(64, desc.avz, true);
    v.setUint32(68, desc.lockRotation ? 1 : 0, true);
    v.setFloat32(72, desc.linearDamping, true);
    v.setFloat32(76, desc.angularDamping, true);
    v.setFloat32(80, desc.gravityScale, true);
    v.setUint32(84, desc.shapeKind === "sphere" ? 1 : desc.shapeKind === "capsule" ? 2 : 0, true);
    v.setFloat32(88, desc.p0, true);
    v.setFloat32(92, desc.p1, true);
    v.setFloat32(96, desc.p2, true);
    v.setFloat32(100, desc.friction, true);
    v.setFloat32(104, desc.restitution, true);
    v.setFloat32(108, desc.density, true);
    v.setUint32(112, desc.isSensor ? 1 : 0, true);
    v.setUint32(116, desc.categoryBits >>> 0, true);
    v.setUint32(120, desc.maskBits >>> 0, true);
    const n = this.addons.invoke("physics3d", OP_CREATE_BODY, new Uint8Array(this.cmdBuf, 0, 124), this.outBuf);
    if(n < 4) {
      throw new Error(`Box3D OP_CREATE_BODY failed (code ${n})`);
    }
    return this.outView.getUint32(0, true);
  }

  updateBody(handle: number, desc: BodyUpdateDesc3D): void {
    const v = this.cmdView;
    v.setUint32(0, handle, true);
    v.setUint32(4, desc.type === "static" ? 0 : desc.type === "kinematic" ? 1 : 2, true);
    v.setUint32(8, desc.lockRotation ? 1 : 0, true);
    v.setFloat32(12, desc.linearDamping, true);
    v.setFloat32(16, desc.angularDamping, true);
    v.setFloat32(20, desc.gravityScale, true);
    v.setUint32(24, desc.shapeKind === "sphere" ? 1 : desc.shapeKind === "capsule" ? 2 : 0, true);
    v.setFloat32(28, desc.p0, true);
    v.setFloat32(32, desc.p1, true);
    v.setFloat32(36, desc.p2, true);
    v.setFloat32(40, desc.friction, true);
    v.setFloat32(44, desc.restitution, true);
    v.setFloat32(48, desc.density, true);
    v.setUint32(52, desc.isSensor ? 1 : 0, true);
    v.setUint32(56, desc.categoryBits >>> 0, true);
    v.setUint32(60, desc.maskBits >>> 0, true);
    v.setUint32(64, desc.recreateShape ? 1 : 0, true);
    const rc = this.addons.invoke("physics3d", OP_UPDATE_BODY, new Uint8Array(this.cmdBuf, 0, 68), null);
    this.assertOk("OP_UPDATE_BODY", rc);
  }

  destroyBody(handle: number): void {
    this.cmdView.setUint32(0, handle, true);
    const rc = this.addons.invoke("physics3d", OP_DESTROY_BODY, new Uint8Array(this.cmdBuf, 0, 4), null);
    this.assertOk("OP_DESTROY_BODY", rc);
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
    const v = this.cmdView;
    v.setUint32(0, handle, true);
    v.setFloat32(4, px, true);
    v.setFloat32(8, py, true);
    v.setFloat32(12, pz, true);
    v.setFloat32(16, qx, true);
    v.setFloat32(20, qy, true);
    v.setFloat32(24, qz, true);
    v.setFloat32(28, qw, true);
    v.setFloat32(32, vx, true);
    v.setFloat32(36, vy, true);
    v.setFloat32(40, vz, true);
    v.setFloat32(44, avx, true);
    v.setFloat32(48, avy, true);
    v.setFloat32(52, avz, true);
    const rc = this.addons.invoke("physics3d", OP_SET_BODY_STATE, new Uint8Array(this.cmdBuf, 0, 56), null);
    this.assertOk("OP_SET_BODY_STATE", rc);
  }

  applyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const v = this.cmdView;
    v.setUint32(0, handle, true);
    v.setFloat32(4, ix, true);
    v.setFloat32(8, iy, true);
    v.setFloat32(12, iz, true);
    const rc = this.addons.invoke("physics3d", OP_APPLY_IMPULSE, new Uint8Array(this.cmdBuf, 0, 16), null);
    this.assertOk("OP_APPLY_IMPULSE", rc);
  }

  stepAndSync(dt: number, subSteps: number): StepResult3D {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, dt, true);
    v.setUint32(8, subSteps, true);
    let n = this.addons.invoke("physics3d", OP_STEP_AND_SYNC, new Uint8Array(this.cmdBuf, 0, 12), this.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      const required = this.outView.getUint32(0, true);
      this.growOutBuf(required);
      v.setUint32(0, this.worldId, true);
      n = this.addons.invoke("physics3d", OP_READ_PENDING_STEP, new Uint8Array(this.cmdBuf, 0, 4), this.outBuf);
    }
    if(n < 20) {
      throw new Error(`Box3D OP_STEP_AND_SYNC failed (code ${n})`);
    }
    const o = this.outView;
    const bodyCount = o.getUint32(0, true);
    const cbCount = o.getUint32(4, true);
    const ceCount = o.getUint32(8, true);
    const sbCount = o.getUint32(12, true);
    const seCount = o.getUint32(16, true);

    let cursor = 20;
    const bodies: SyncedBody3D[] = [];
    for(let i = 0; i < bodyCount; i++) {
      bodies.push({
        handle: o.getUint32(cursor, true),
        px: o.getFloat32(cursor + 4, true),
        py: o.getFloat32(cursor + 8, true),
        pz: o.getFloat32(cursor + 12, true),
        qx: o.getFloat32(cursor + 16, true),
        qy: o.getFloat32(cursor + 20, true),
        qz: o.getFloat32(cursor + 24, true),
        qw: o.getFloat32(cursor + 28, true),
        vx: o.getFloat32(cursor + 32, true),
        vy: o.getFloat32(cursor + 36, true),
        vz: o.getFloat32(cursor + 40, true),
        avx: o.getFloat32(cursor + 44, true),
        avy: o.getFloat32(cursor + 48, true),
        avz: o.getFloat32(cursor + 52, true)
      });
      cursor += 56;
    }

    function readPairs(count: number): EntityPair3D[] {
      const list: EntityPair3D[] = [];
      for(let i = 0; i < count; i++) {
        list.push({
          a: o.getFloat64(cursor, true) as unknown as Entity,
          b: o.getFloat64(cursor + 8, true) as unknown as Entity
        });
        cursor += 16;
      }
      return list;
    }

    const contactBegins = readPairs(cbCount);
    const contactEnds = readPairs(ceCount);
    const sensorBegins = readPairs(sbCount);
    const sensorEnds = readPairs(seCount);
    return { bodies, contactBegins, contactEnds, sensorBegins, sensorEnds };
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
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, ox, true);
    v.setFloat32(8, oy, true);
    v.setFloat32(12, oz, true);
    v.setFloat32(16, ndx * maxDist, true);
    v.setFloat32(20, ndy * maxDist, true);
    v.setFloat32(24, ndz * maxDist, true);
    v.setUint32(28, maskBits >>> 0, true);
    v.setUint32(32, includeSensors ? 1 : 0, true);
    const n = this.addons.invoke("physics3d", OP_RAYCAST, new Uint8Array(this.cmdBuf, 0, 36), this.outBuf);
    this.assertOk("OP_RAYCAST", n);
    if(n < 4 || this.outView.getUint32(0, true) === 0) return null;
    return {
      entity: this.outView.getFloat64(4, true) as unknown as Entity,
      x: this.outView.getFloat32(12, true),
      y: this.outView.getFloat32(16, true),
      z: this.outView.getFloat32(20, true),
      nx: this.outView.getFloat32(24, true),
      ny: this.outView.getFloat32(28, true),
      nz: this.outView.getFloat32(32, true),
      fraction: this.outView.getFloat32(36, true)
    };
  }

  overlapPoint(px: number, py: number, pz: number, maskBits: number, includeSensors = false): Entity[] {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, px, true);
    v.setFloat32(8, py, true);
    v.setFloat32(12, pz, true);
    v.setUint32(16, maskBits >>> 0, true);
    v.setUint32(20, includeSensors ? 1 : 0, true);
    let n = this.addons.invoke("physics3d", OP_OVERLAP_POINT, new Uint8Array(this.cmdBuf, 0, 24), this.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      const required = this.outView.getUint32(0, true);
      this.growOutBuf(required);
      n = this.addons.invoke("physics3d", OP_OVERLAP_POINT, new Uint8Array(this.cmdBuf, 0, 24), this.outBuf);
    }
    this.assertOk("OP_OVERLAP_POINT", n);
    if(n < 4) return [];
    const count = this.outView.getUint32(0, true);
    const hits: Entity[] = [];
    for(let i = 0; i < count; i++) {
      hits.push(this.outView.getFloat64(4 + i * 8, true) as unknown as Entity);
    }
    return hits;
  }

  destroy(): void {
    if(this.destroyed) return;
    this.destroyed = true;
    this.cmdView.setUint32(0, this.worldId, true);
    const rc = this.addons.invoke("physics3d", OP_DESTROY_WORLD, new Uint8Array(this.cmdBuf, 0, 4), null);
    this.assertOk("OP_DESTROY_WORLD", rc);
  }
}

interface HeadlessBody3D {
  handle: number,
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
  maskBits: number
}

function normalizeQuat3D(qx: number, qy: number, qz: number, qw: number): { qx: number, qy: number, qz: number, qw: number } {
  if(!Number.isFinite(qx) || !Number.isFinite(qy) || !Number.isFinite(qz) || !Number.isFinite(qw)) {
    return { qx: 0, qy: 0, qz: 0, qw: 1 };
  }
  const len = Math.hypot(qx, qy, qz, qw);
  if(len < 1e-8) return { qx: 0, qy: 0, qz: 0, qw: 1 };
  const inv = 1 / len;
  return { qx: qx * inv, qy: qy * inv, qz: qz * inv, qw: qw * inv };
}

function rotateVecByQuat(
  vx: number,
  vy: number,
  vz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number
): [number, number, number] {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx)
  ];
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
  private nextHandle = 1;
  private prevContacts = new Map<string, EntityPair3D>();
  private prevSensors = new Map<string, EntityPair3D>();

  constructor(gx: number, gy: number, gz: number) {
    this.gx = gx;
    this.gy = gy;
    this.gz = gz;
  }

  private allocateHandle(): number {
    let handle = this.nextHandle;
    do {
      handle = (handle + 1) >>> 0;
      if(handle === 0) handle = 1;
    } while(this.bodies.has(handle));
    const result = this.nextHandle === 0 ? 1 : this.nextHandle;
    this.nextHandle = handle;
    return result;
  }

  createBody(desc: BodyCreateDesc3D): number {
    const handle = this.allocateHandle();
    const { hx, hy, hz } = computeExtents3D(desc.shapeKind, desc.p0, desc.p1, desc.p2);
    const vol = 8 * hx * hy * hz;
    const mass = desc.type === "dynamic" ? Math.max(0.01, vol * Math.max(0.01, desc.density)) : 0;
    const q = normalizeQuat3D(desc.qx, desc.qy, desc.qz, desc.qw);
    this.bodies.set(handle, {
      handle,
      entity: desc.entity,
      type: desc.type,
      px: desc.px,
      py: desc.py,
      pz: desc.pz,
      qx: q.qx,
      qy: q.qy,
      qz: q.qz,
      qw: q.qw,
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
      maskBits: desc.maskBits >>> 0
    });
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
  }

  destroyBody(handle: number): void {
    this.bodies.delete(handle);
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
    const q = normalizeQuat3D(qx, qy, qz, qw);
    b.px = px;
    b.py = py;
    b.pz = pz;
    b.qx = q.qx;
    b.qy = q.qy;
    b.qz = q.qz;
    b.qw = q.qw;
    b.vx = vx;
    b.vy = vy;
    b.vz = vz;
    b.avx = avx;
    b.avy = avy;
    b.avz = avz;
  }

  applyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
    b.vz += iz * b.invMass;
  }

  stepAndSync(dt: number, subSteps: number): StepResult3D {
    const list = [...this.bodies.values()];
    const steps = Math.max(1, subSteps);
    const stepDt = dt / steps;
    const currContacts = new Map<string, EntityPair3D>();
    const currSensors = new Map<string, EntityPair3D>();

    for(let s = 0; s < steps; s++) {
      for(const b of list) {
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
            const q = normalizeQuat3D(b.qx + dqx, b.qy + dqy, b.qz + dqz, b.qw + dqw);
            b.qx = q.qx;
            b.qy = q.qy;
            b.qz = q.qz;
            b.qw = q.qw;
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
          const q = normalizeQuat3D(b.qx + dqx, b.qy + dqy, b.qz + dqz, b.qw + dqw);
          b.qx = q.qx;
          b.qy = q.qy;
          b.qz = q.qz;
          b.qw = q.qw;
        }
      }

      for(let i = 0; i < list.length; i++) {
        const a = list[i]!;
        for(let j = i + 1; j < list.length; j++) {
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
            const key = `${sensor.handle}:${visitor.handle}`;
            currSensors.set(key, { a: sensor.entity, b: visitor.entity });
            continue;
          }

          const key = a.handle < b.handle ? `${a.handle}:${b.handle}` : `${b.handle}:${a.handle}`;
          currContacts.set(key, { a: a.entity, b: b.entity });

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

    const contactBegins: EntityPair3D[] = [];
    const contactEnds: EntityPair3D[] = [];
    const sensorBegins: EntityPair3D[] = [];
    const sensorEnds: EntityPair3D[] = [];

    for(const [key, pair] of currContacts) {
      if(!this.prevContacts.has(key)) contactBegins.push(pair);
    }
    for(const [key, pair] of this.prevContacts) {
      if(!currContacts.has(key)) contactEnds.push(pair);
    }
    for(const [key, pair] of currSensors) {
      if(!this.prevSensors.has(key)) sensorBegins.push(pair);
    }
    for(const [key, pair] of this.prevSensors) {
      if(!currSensors.has(key)) sensorEnds.push(pair);
    }

    this.prevContacts = currContacts;
    this.prevSensors = currSensors;

    const bodies: SyncedBody3D[] = list.map(b => ({
      handle: b.handle,
      px: b.px,
      py: b.py,
      pz: b.pz,
      qx: b.qx,
      qy: b.qy,
      qz: b.qz,
      qw: b.qw,
      vx: b.vx,
      vy: b.vy,
      vz: b.vz,
      avx: b.avx,
      avy: b.avy,
      avz: b.avz
    }));

    return { bodies, contactBegins, contactEnds, sensorBegins, sensorEnds };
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

    for(const b of this.bodies.values()) {
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;

      const [lox, loy, loz] = rotateVecByQuat(ox - b.px, oy - b.py, oz - b.pz, -b.qx, -b.qy, -b.qz, b.qw);
      const [ldx, ldy, ldz] = rotateVecByQuat(ndx, ndy, ndz, -b.qx, -b.qy, -b.qz, b.qw);

      const minX = -b.hx;
      const maxX = b.hx;
      const minY = -b.hy;
      const maxY = b.hy;
      const minZ = -b.hz;
      const maxZ = b.hz;

      const tx1 = ldx !== 0 ? (minX - lox) / ldx : (lox >= minX && lox <= maxX ? -Infinity : Infinity);
      const tx2 = ldx !== 0 ? (maxX - lox) / ldx : (lox >= minX && lox <= maxX ? Infinity : -Infinity);
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);

      const ty1 = ldy !== 0 ? (minY - loy) / ldy : (loy >= minY && loy <= maxY ? -Infinity : Infinity);
      const ty2 = ldy !== 0 ? (maxY - loy) / ldy : (loy >= minY && loy <= maxY ? Infinity : -Infinity);
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);

      const tz1 = ldz !== 0 ? (minZ - loz) / ldz : (loz >= minZ && loz <= maxZ ? -Infinity : Infinity);
      const tz2 = ldz !== 0 ? (maxZ - loz) / ldz : (loz >= minZ && loz <= maxZ ? Infinity : -Infinity);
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
        const [wnx, wny, wnz] = rotateVecByQuat(lnx, lny, lnz, b.qx, b.qy, b.qz, b.qw);
        bestHit = {
          entity: b.entity,
          x: ox + ndx * tEnter,
          y: oy + ndy * tEnter,
          z: oz + ndz * tEnter,
          nx: wnx,
          ny: wny,
          nz: wnz,
          fraction: maxDist > 0 ? tEnter / maxDist : 0
        };
      }
    }
    return bestHit;
  }

  overlapPoint(px: number, py: number, pz: number, maskBits: number, includeSensors = false): Entity[] {
    const hits: Entity[] = [];
    for(const b of this.bodies.values()) {
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      const [lx, ly, lz] = rotateVecByQuat(px - b.px, py - b.py, pz - b.pz, -b.qx, -b.qy, -b.qz, b.qw);
      if(Math.abs(lx) <= b.hx && Math.abs(ly) <= b.hy && Math.abs(lz) <= b.hz) {
        hits.push(b.entity);
      }
    }
    return hits;
  }

  destroy(): void {
    this.bodies.clear();
    this.prevContacts.clear();
    this.prevSensors.clear();
  }
}
