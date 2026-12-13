import type { Entity } from "partsandpatterns/ecs";
import type { NativeHostAddonsBinding } from "partsandpatterns/platform";

export type BodyType2D = "static" | "kinematic" | "dynamic";
export type ShapeKind2D = "box" | "circle" | "capsule";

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

export interface EntityPair2D {
  readonly a: Entity,
  readonly b: Entity
}

export interface StepResult2D {
  readonly bodies: readonly SyncedBody2D[],
  readonly contactBegins: readonly EntityPair2D[],
  readonly contactEnds: readonly EntityPair2D[],
  readonly sensorBegins: readonly EntityPair2D[],
  readonly sensorEnds: readonly EntityPair2D[]
}

export interface RaycastHit2D {
  readonly entity: Entity,
  readonly x: number,
  readonly y: number,
  readonly nx: number,
  readonly ny: number,
  readonly fraction: number
}

export interface Physics2DBackend {
  readonly kind: "box2d" | "headless",
  createBody(desc: BodyCreateDesc2D): number,
  updateBody(handle: number, desc: BodyUpdateDesc2D): void,
  destroyBody(handle: number): void,
  setBodyState(handle: number, x: number, y: number, angle: number, vx: number, vy: number, angularVelocity: number): void,
  applyImpulse(handle: number, ix: number, iy: number): void,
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
  overlapPoint(px: number, py: number, maskBits: number, includeSensors?: boolean): Entity[],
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

export class NativeBox2DBackend implements Physics2DBackend {
  readonly kind = "box2d" as const;
  private readonly addons: NativeHostAddonsBinding;
  private readonly worldId: number;
  private readonly cmdBuf = new ArrayBuffer(128);
  private readonly cmdView = new DataView(this.cmdBuf);
  private outBuf: ArrayBuffer;
  private outView: DataView;
  private destroyed = false;

  constructor(
    addons: NativeHostAddonsBinding,
    gravityX: number,
    gravityY: number,
    initialOutBufBytes = 256 * 1024
  ) {
    this.addons = addons;
    const cap = Math.max(64, initialOutBufBytes);
    this.outBuf = new ArrayBuffer(cap);
    this.outView = new DataView(this.outBuf);
    this.cmdView.setFloat32(0, gravityX, true);
    this.cmdView.setFloat32(4, gravityY, true);
    const n = this.addons.invoke("physics2d", OP_CREATE_WORLD, new Uint8Array(this.cmdBuf, 0, 8), this.outBuf);
    if(n < 4) {
      throw new Error(`Box2D OP_CREATE_WORLD failed (code ${n})`);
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
      throw new Error(`Box2D ${opName} failed (code ${rc})`);
    }
  }

  createBody(desc: BodyCreateDesc2D): number {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat64(4, desc.entity as unknown as number, true);
    v.setUint32(12, desc.type === "static" ? 0 : desc.type === "kinematic" ? 1 : 2, true);
    v.setFloat32(16, desc.x, true);
    v.setFloat32(20, desc.y, true);
    v.setFloat32(24, desc.angle, true);
    v.setFloat32(28, desc.vx, true);
    v.setFloat32(32, desc.vy, true);
    v.setFloat32(36, desc.angularVelocity, true);
    v.setUint32(40, desc.fixedRotation ? 1 : 0, true);
    v.setFloat32(44, desc.linearDamping, true);
    v.setFloat32(48, desc.angularDamping, true);
    v.setFloat32(52, desc.gravityScale, true);
    v.setUint32(56, desc.shapeKind === "circle" ? 1 : desc.shapeKind === "capsule" ? 2 : 0, true);
    v.setFloat32(60, desc.p0, true);
    v.setFloat32(64, desc.p1, true);
    v.setFloat32(68, desc.friction, true);
    v.setFloat32(72, desc.restitution, true);
    v.setFloat32(76, desc.density, true);
    v.setUint32(80, desc.isSensor ? 1 : 0, true);
    v.setUint32(84, desc.categoryBits >>> 0, true);
    v.setUint32(88, desc.maskBits >>> 0, true);
    const n = this.addons.invoke("physics2d", OP_CREATE_BODY, new Uint8Array(this.cmdBuf, 0, 92), this.outBuf);
    if(n < 4) {
      throw new Error(`Box2D OP_CREATE_BODY failed (code ${n})`);
    }
    return this.outView.getUint32(0, true);
  }

  updateBody(handle: number, desc: BodyUpdateDesc2D): void {
    const v = this.cmdView;
    v.setUint32(0, handle, true);
    v.setUint32(4, desc.type === "static" ? 0 : desc.type === "kinematic" ? 1 : 2, true);
    v.setUint32(8, desc.fixedRotation ? 1 : 0, true);
    v.setFloat32(12, desc.linearDamping, true);
    v.setFloat32(16, desc.angularDamping, true);
    v.setFloat32(20, desc.gravityScale, true);
    v.setUint32(24, desc.shapeKind === "circle" ? 1 : desc.shapeKind === "capsule" ? 2 : 0, true);
    v.setFloat32(28, desc.p0, true);
    v.setFloat32(32, desc.p1, true);
    v.setFloat32(36, desc.friction, true);
    v.setFloat32(40, desc.restitution, true);
    v.setFloat32(44, desc.density, true);
    v.setUint32(48, desc.isSensor ? 1 : 0, true);
    v.setUint32(52, desc.categoryBits >>> 0, true);
    v.setUint32(56, desc.maskBits >>> 0, true);
    v.setUint32(60, desc.recreateShape ? 1 : 0, true);
    const rc = this.addons.invoke("physics2d", OP_UPDATE_BODY, new Uint8Array(this.cmdBuf, 0, 64), null);
    this.assertOk("OP_UPDATE_BODY", rc);
  }

  destroyBody(handle: number): void {
    this.cmdView.setUint32(0, handle, true);
    const rc = this.addons.invoke("physics2d", OP_DESTROY_BODY, new Uint8Array(this.cmdBuf, 0, 4), null);
    this.assertOk("OP_DESTROY_BODY", rc);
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
    const v = this.cmdView;
    v.setUint32(0, handle, true);
    v.setFloat32(4, x, true);
    v.setFloat32(8, y, true);
    v.setFloat32(12, angle, true);
    v.setFloat32(16, vx, true);
    v.setFloat32(20, vy, true);
    v.setFloat32(24, angularVelocity, true);
    const rc = this.addons.invoke("physics2d", OP_SET_BODY_STATE, new Uint8Array(this.cmdBuf, 0, 28), null);
    this.assertOk("OP_SET_BODY_STATE", rc);
  }

  applyImpulse(handle: number, ix: number, iy: number): void {
    const v = this.cmdView;
    v.setUint32(0, handle, true);
    v.setFloat32(4, ix, true);
    v.setFloat32(8, iy, true);
    const rc = this.addons.invoke("physics2d", OP_APPLY_IMPULSE, new Uint8Array(this.cmdBuf, 0, 12), null);
    this.assertOk("OP_APPLY_IMPULSE", rc);
  }

  stepAndSync(dt: number, subSteps: number): StepResult2D {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, dt, true);
    v.setUint32(8, subSteps, true);
    let n = this.addons.invoke("physics2d", OP_STEP_AND_SYNC, new Uint8Array(this.cmdBuf, 0, 12), this.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      const required = this.outView.getUint32(0, true);
      this.growOutBuf(required);
      v.setUint32(0, this.worldId, true);
      n = this.addons.invoke("physics2d", OP_READ_PENDING_STEP, new Uint8Array(this.cmdBuf, 0, 4), this.outBuf);
    }
    if(n < 20) {
      throw new Error(`Box2D OP_STEP_AND_SYNC failed (code ${n})`);
    }
    const o = this.outView;
    const bodyCount = o.getUint32(0, true);
    const cbCount = o.getUint32(4, true);
    const ceCount = o.getUint32(8, true);
    const sbCount = o.getUint32(12, true);
    const seCount = o.getUint32(16, true);

    let cursor = 20;
    const bodies: SyncedBody2D[] = [];
    for(let i = 0; i < bodyCount; i++) {
      bodies.push({
        handle: o.getUint32(cursor, true),
        x: o.getFloat32(cursor + 4, true),
        y: o.getFloat32(cursor + 8, true),
        angle: o.getFloat32(cursor + 12, true),
        vx: o.getFloat32(cursor + 16, true),
        vy: o.getFloat32(cursor + 20, true),
        angularVelocity: o.getFloat32(cursor + 24, true)
      });
      cursor += 28;
    }

    function readPairs(count: number): EntityPair2D[] {
      const list: EntityPair2D[] = [];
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
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, ox, true);
    v.setFloat32(8, oy, true);
    v.setFloat32(12, ndx * maxDist, true);
    v.setFloat32(16, ndy * maxDist, true);
    v.setUint32(20, maskBits >>> 0, true);
    v.setUint32(24, includeSensors ? 1 : 0, true);
    const n = this.addons.invoke("physics2d", OP_RAYCAST, new Uint8Array(this.cmdBuf, 0, 28), this.outBuf);
    this.assertOk("OP_RAYCAST", n);
    if(n < 4 || this.outView.getUint32(0, true) === 0) return null;
    return {
      entity: this.outView.getFloat64(4, true) as unknown as Entity,
      x: this.outView.getFloat32(12, true),
      y: this.outView.getFloat32(16, true),
      nx: this.outView.getFloat32(20, true),
      ny: this.outView.getFloat32(24, true),
      fraction: this.outView.getFloat32(28, true)
    };
  }

  overlapPoint(px: number, py: number, maskBits: number, includeSensors = false): Entity[] {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, px, true);
    v.setFloat32(8, py, true);
    v.setUint32(12, maskBits >>> 0, true);
    v.setUint32(16, includeSensors ? 1 : 0, true);
    let n = this.addons.invoke("physics2d", OP_OVERLAP_POINT, new Uint8Array(this.cmdBuf, 0, 20), this.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      const required = this.outView.getUint32(0, true);
      this.growOutBuf(required);
      n = this.addons.invoke("physics2d", OP_OVERLAP_POINT, new Uint8Array(this.cmdBuf, 0, 20), this.outBuf);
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
    const rc = this.addons.invoke("physics2d", OP_DESTROY_WORLD, new Uint8Array(this.cmdBuf, 0, 4), null);
    this.assertOk("OP_DESTROY_WORLD", rc);
  }
}

interface HeadlessBody2D {
  handle: number,
  entity: Entity,
  type: BodyType2D,
  x: number,
  y: number,
  angle: number,
  vx: number,
  vy: number,
  angularVelocity: number,
  fixedRotation: boolean,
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
  maskBits: number
}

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
  private readonly gx: number;
  private readonly gy: number;
  private readonly bodies = new Map<number, HeadlessBody2D>();
  private nextHandle = 1;
  private prevContacts = new Map<string, EntityPair2D>();
  private prevSensors = new Map<string, EntityPair2D>();

  constructor(gravityX: number, gravityY: number) {
    this.gx = gravityX;
    this.gy = gravityY;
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

  createBody(desc: BodyCreateDesc2D): number {
    const handle = this.allocateHandle();
    const { hx, hy } = computeExtents2D(desc.shapeKind, desc.p0, desc.p1);
    const area = 4 * hx * hy;
    const mass = desc.type === "dynamic" ? Math.max(0.01, area * Math.max(0.01, desc.density)) : 0;
    this.bodies.set(handle, {
      handle,
      entity: desc.entity,
      type: desc.type,
      x: desc.x,
      y: desc.y,
      angle: desc.angle,
      vx: desc.vx,
      vy: desc.vy,
      angularVelocity: desc.angularVelocity,
      fixedRotation: desc.fixedRotation,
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
      maskBits: desc.maskBits >>> 0
    });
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
  }

  destroyBody(handle: number): void {
    this.bodies.delete(handle);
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
  }

  applyImpulse(handle: number, ix: number, iy: number): void {
    const b = this.bodies.get(handle);
    if(!b || b.invMass === 0) return;
    b.vx += ix * b.invMass;
    b.vy += iy * b.invMass;
  }

  stepAndSync(dt: number, subSteps: number): StepResult2D {
    const list = [...this.bodies.values()];
    const steps = Math.max(1, subSteps);
    const stepDt = dt / steps;
    const currContacts = new Map<string, EntityPair2D>();
    const currSensors = new Map<string, EntityPair2D>();

    for(let s = 0; s < steps; s++) {
      for(const b of list) {
        if(b.type === "dynamic") {
          b.vx += this.gx * b.gravityScale * stepDt;
          b.vy += this.gy * b.gravityScale * stepDt;
          const damp = Math.max(0, 1 - b.linearDamping * stepDt);
          b.vx *= damp;
          b.vy *= damp;
          const angDamp = Math.max(0, 1 - b.angularDamping * stepDt);
          b.angularVelocity *= angDamp;
          b.x += b.vx * stepDt;
          b.y += b.vy * stepDt;
          if(!b.fixedRotation) b.angle += b.angularVelocity * stepDt;
        } else if(b.type === "kinematic") {
          b.x += b.vx * stepDt;
          b.y += b.vy * stepDt;
          b.angle += b.angularVelocity * stepDt;
        }
      }

      for(let i = 0; i < list.length; i++) {
        const a = list[i]!;
        for(let j = i + 1; j < list.length; j++) {
          const b = list[j]!;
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
          let pen = 0;
          if(ox < oy) {
            nx = dx < 0 ? -1 : 1;
            pen = ox;
          } else {
            ny = dy < 0 ? -1 : 1;
            pen = oy;
          }

          const corr = pen / totalInvMass;
          a.x -= nx * corr * a.invMass;
          a.y -= ny * corr * a.invMass;
          b.x += nx * corr * b.invMass;
          b.y += ny * corr * b.invMass;

          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const vn = rvx * nx + rvy * ny;
          if(vn < 0) {
            const e = Math.max(a.restitution, b.restitution);
            const jImp = (-(1 + e) * vn) / totalInvMass;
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
        }
      }
    }

    const contactBegins: EntityPair2D[] = [];
    const contactEnds: EntityPair2D[] = [];
    const sensorBegins: EntityPair2D[] = [];
    const sensorEnds: EntityPair2D[] = [];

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

    const bodies: SyncedBody2D[] = list.map(b => ({
      handle: b.handle,
      x: b.x,
      y: b.y,
      angle: b.angle,
      vx: b.vx,
      vy: b.vy,
      angularVelocity: b.angularVelocity
    }));

    return { bodies, contactBegins, contactEnds, sensorBegins, sensorEnds };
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

    for(const b of this.bodies.values()) {
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      const minX = b.x - b.hx;
      const maxX = b.x + b.hx;
      const minY = b.y - b.hy;
      const maxY = b.y + b.hy;

      const tx1 = ndx !== 0 ? (minX - ox) / ndx : (ox >= minX && ox <= maxX ? -Infinity : Infinity);
      const tx2 = ndx !== 0 ? (maxX - ox) / ndx : (ox >= minX && ox <= maxX ? Infinity : -Infinity);
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);

      const ty1 = ndy !== 0 ? (minY - oy) / ndy : (oy >= minY && oy <= maxY ? -Infinity : Infinity);
      const ty2 = ndy !== 0 ? (maxY - oy) / ndy : (oy >= minY && oy <= maxY ? Infinity : -Infinity);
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
    for(const b of this.bodies.values()) {
      if(!includeSensors && b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      if(Math.abs(px - b.x) <= b.hx && Math.abs(py - b.y) <= b.hy) {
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
