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
    maskBits: number
  ): RaycastHit3D | null,
  overlapPoint(px: number, py: number, pz: number, maskBits: number): Entity[],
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

export class NativeBox3DBackend implements Physics3DBackend {
  readonly kind = "box3d" as const;
  private readonly addons: NativeHostAddonsBinding;
  private readonly worldId: number;
  private readonly cmdBuf = new ArrayBuffer(160);
  private readonly cmdView = new DataView(this.cmdBuf);
  private readonly outBuf = new ArrayBuffer(512 * 1024);
  private readonly outView = new DataView(this.outBuf);

  constructor(addons: NativeHostAddonsBinding, gx: number, gy: number, gz: number) {
    this.addons = addons;
    this.cmdView.setFloat32(0, gx, true);
    this.cmdView.setFloat32(4, gy, true);
    this.cmdView.setFloat32(8, gz, true);
    const n = this.addons.invoke("physics3d", OP_CREATE_WORLD, new Uint8Array(this.cmdBuf, 0, 12), this.outBuf);
    if(n < 4) {
      throw new Error(`Box3D OP_CREATE_WORLD failed (code ${n})`);
    }
    this.worldId = this.outView.getUint32(0, true);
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

  destroyBody(handle: number): void {
    this.cmdView.setUint32(0, handle, true);
    this.addons.invoke("physics3d", OP_DESTROY_BODY, new Uint8Array(this.cmdBuf, 0, 4), null);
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
    this.addons.invoke("physics3d", OP_SET_BODY_STATE, new Uint8Array(this.cmdBuf, 0, 56), null);
  }

  applyImpulse(handle: number, ix: number, iy: number, iz: number): void {
    const v = this.cmdView;
    v.setUint32(0, handle, true);
    v.setFloat32(4, ix, true);
    v.setFloat32(8, iy, true);
    v.setFloat32(12, iz, true);
    this.addons.invoke("physics3d", OP_APPLY_IMPULSE, new Uint8Array(this.cmdBuf, 0, 16), null);
  }

  stepAndSync(dt: number, subSteps: number): StepResult3D {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, dt, true);
    v.setUint32(8, subSteps, true);
    const n = this.addons.invoke("physics3d", OP_STEP_AND_SYNC, new Uint8Array(this.cmdBuf, 0, 12), this.outBuf);
    if(n < 20) {
      return { bodies: [], contactBegins: [], contactEnds: [], sensorBegins: [], sensorEnds: [] };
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
    maskBits: number
  ): RaycastHit3D | null {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, ox, true);
    v.setFloat32(8, oy, true);
    v.setFloat32(12, oz, true);
    v.setFloat32(16, dx * maxDist, true);
    v.setFloat32(20, dy * maxDist, true);
    v.setFloat32(24, dz * maxDist, true);
    v.setUint32(28, maskBits >>> 0, true);
    const n = this.addons.invoke("physics3d", OP_RAYCAST, new Uint8Array(this.cmdBuf, 0, 32), this.outBuf);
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

  overlapPoint(px: number, py: number, pz: number, maskBits: number): Entity[] {
    const v = this.cmdView;
    v.setUint32(0, this.worldId, true);
    v.setFloat32(4, px, true);
    v.setFloat32(8, py, true);
    v.setFloat32(12, pz, true);
    v.setUint32(16, maskBits >>> 0, true);
    const n = this.addons.invoke("physics3d", OP_OVERLAP_POINT, new Uint8Array(this.cmdBuf, 0, 20), this.outBuf);
    if(n < 4) return [];
    const count = this.outView.getUint32(0, true);
    const hits: Entity[] = [];
    for(let i = 0; i < count; i++) {
      hits.push(this.outView.getFloat64(4 + i * 8, true) as unknown as Entity);
    }
    return hits;
  }

  destroy(): void {
    this.cmdView.setUint32(0, this.worldId, true);
    this.addons.invoke("physics3d", OP_DESTROY_WORLD, new Uint8Array(this.cmdBuf, 0, 4), null);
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
  linearDamping: number,
  gravityScale: number,
  hx: number,
  hy: number,
  hz: number,
  restitution: number,
  invMass: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number
}

/** Deterministic pure-TS 3D physics backend for headless unit tests without the native host. */
export class HeadlessPhysics3DBackend implements Physics3DBackend {
  readonly kind = "headless" as const;
  private readonly gx: number;
  private readonly gy: number;
  private readonly gz: number;
  private readonly bodies = new Map<number, HeadlessBody3D>();
  private nextHandle = 1;
  private prevContacts = new Set<string>();
  private prevSensors = new Set<string>();

  constructor(gx: number, gy: number, gz: number) {
    this.gx = gx;
    this.gy = gy;
    this.gz = gz;
  }

  createBody(desc: BodyCreateDesc3D): number {
    const handle = this.nextHandle++;
    const hx = Math.max(0.001, desc.p0);
    const hy = desc.shapeKind === "sphere"
      ? hx
      : desc.shapeKind === "capsule"
        ? Math.max(0.001, desc.p0 + desc.p1)
        : Math.max(0.001, desc.p1);
    const hz = desc.shapeKind === "box" ? Math.max(0.001, desc.p2) : hx;
    const vol = 8 * hx * hy * hz;
    const mass = desc.type === "dynamic" ? Math.max(0.01, vol * Math.max(0.01, desc.density)) : 0;
    this.bodies.set(handle, {
      handle,
      entity: desc.entity,
      type: desc.type,
      px: desc.px,
      py: desc.py,
      pz: desc.pz,
      qx: desc.qx,
      qy: desc.qy,
      qz: desc.qz,
      qw: desc.qw,
      vx: desc.vx,
      vy: desc.vy,
      vz: desc.vz,
      avx: desc.avx,
      avy: desc.avy,
      avz: desc.avz,
      linearDamping: desc.linearDamping,
      gravityScale: desc.gravityScale,
      hx,
      hy,
      hz,
      restitution: desc.restitution,
      invMass: mass > 0 ? 1 / mass : 0,
      isSensor: desc.isSensor,
      categoryBits: desc.categoryBits >>> 0,
      maskBits: desc.maskBits >>> 0
    });
    return handle;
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
    b.px = px;
    b.py = py;
    b.pz = pz;
    b.qx = qx;
    b.qy = qy;
    b.qz = qz;
    b.qw = qw;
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

  stepAndSync(dt: number, _subSteps: number): StepResult3D {
    const list = [...this.bodies.values()];
    for(const b of list) {
      if(b.type === "dynamic") {
        b.vx += this.gx * b.gravityScale * dt;
        b.vy += this.gy * b.gravityScale * dt;
        b.vz += this.gz * b.gravityScale * dt;
        const damp = Math.max(0, 1 - b.linearDamping * dt);
        b.vx *= damp;
        b.vy *= damp;
        b.vz *= damp;
        b.px += b.vx * dt;
        b.py += b.vy * dt;
        b.pz += b.vz * dt;
      } else if(b.type === "kinematic") {
        b.px += b.vx * dt;
        b.py += b.vy * dt;
        b.pz += b.vz * dt;
      }
    }

    const currContacts = new Set<string>();
    const currSensors = new Set<string>();
    const pairLookup = new Map<string, EntityPair3D>();

    for(let i = 0; i < list.length; i++) {
      const a = list[i]!;
      for(let j = i + 1; j < list.length; j++) {
        const b = list[j]!;
        if(a.invMass === 0 && b.invMass === 0 && !a.isSensor && !b.isSensor) continue;
        if((a.categoryBits & b.maskBits) === 0 || (b.categoryBits & a.maskBits) === 0) continue;

        const dx = b.px - a.px;
        const dy = b.py - a.py;
        const dz = b.pz - a.pz;
        const ox = a.hx + b.hx - Math.abs(dx);
        const oy = a.hy + b.hy - Math.abs(dy);
        const oz = a.hz + b.hz - Math.abs(dz);
        if(ox <= 0 || oy <= 0 || oz <= 0) continue;

        const key = a.handle < b.handle ? `${a.handle}:${b.handle}` : `${b.handle}:${a.handle}`;
        if(a.isSensor || b.isSensor) {
          const sensor = a.isSensor ? a : b;
          const visitor = a.isSensor ? b : a;
          currSensors.add(key);
          pairLookup.set(key, { a: sensor.entity, b: visitor.entity });
          continue;
        }

        currContacts.add(key);
        pairLookup.set(key, { a: a.entity, b: b.entity });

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
        }
      }
    }

    const contactBegins: EntityPair3D[] = [];
    const contactEnds: EntityPair3D[] = [];
    const sensorBegins: EntityPair3D[] = [];
    const sensorEnds: EntityPair3D[] = [];

    for(const key of currContacts) {
      if(!this.prevContacts.has(key)) contactBegins.push(pairLookup.get(key)!);
    }
    for(const key of this.prevContacts) {
      if(!currContacts.has(key)) {
        const [ha, hb] = key.split(":").map(Number);
        const ba = this.bodies.get(ha!);
        const bb = this.bodies.get(hb!);
        if(ba && bb) contactEnds.push({ a: ba.entity, b: bb.entity });
      }
    }
    for(const key of currSensors) {
      if(!this.prevSensors.has(key)) sensorBegins.push(pairLookup.get(key)!);
    }
    for(const key of this.prevSensors) {
      if(!currSensors.has(key)) {
        const [ha, hb] = key.split(":").map(Number);
        const ba = this.bodies.get(ha!);
        const bb = this.bodies.get(hb!);
        if(ba && bb) sensorEnds.push({ a: ba.entity, b: bb.entity });
      }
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
    maskBits: number
  ): RaycastHit3D | null {
    const len = Math.hypot(dx, dy, dz);
    if(len < 1e-8) return null;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    let bestT = maxDist;
    let bestHit: RaycastHit3D | null = null;

    for(const b of this.bodies.values()) {
      if(b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;

      const minX = b.px - b.hx;
      const maxX = b.px + b.hx;
      const minY = b.py - b.hy;
      const maxY = b.py + b.hy;
      const minZ = b.pz - b.hz;
      const maxZ = b.pz + b.hz;

      const tx1 = ndx !== 0 ? (minX - ox) / ndx : (ox >= minX && ox <= maxX ? -Infinity : Infinity);
      const tx2 = ndx !== 0 ? (maxX - ox) / ndx : (ox >= minX && ox <= maxX ? Infinity : -Infinity);
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);

      const ty1 = ndy !== 0 ? (minY - oy) / ndy : (oy >= minY && oy <= maxY ? -Infinity : Infinity);
      const ty2 = ndy !== 0 ? (maxY - oy) / ndy : (oy >= minY && oy <= maxY ? Infinity : -Infinity);
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);

      const tz1 = ndz !== 0 ? (minZ - oz) / ndz : (oz >= minZ && oz <= maxZ ? -Infinity : Infinity);
      const tz2 = ndz !== 0 ? (maxZ - oz) / ndz : (oz >= minZ && oz <= maxZ ? Infinity : -Infinity);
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
          x: ox + ndx * tEnter,
          y: oy + ndy * tEnter,
          z: oz + ndz * tEnter,
          nx,
          ny,
          nz,
          fraction: maxDist > 0 ? tEnter / maxDist : 0
        };
      }
    }
    return bestHit;
  }

  overlapPoint(px: number, py: number, pz: number, maskBits: number): Entity[] {
    const hits: Entity[] = [];
    for(const b of this.bodies.values()) {
      if(b.isSensor) continue;
      if((b.categoryBits & maskBits) === 0) continue;
      if(Math.abs(px - b.px) <= b.hx && Math.abs(py - b.py) <= b.hy && Math.abs(pz - b.pz) <= b.hz) {
        hits.push(b.entity);
      }
    }
    return hits;
  }

  destroy(): void {
    this.bodies.clear();
  }
}
