import type { Entity } from "partsandpatterns/ecs";
import type { NativeHostAddonsBinding } from "partsandpatterns/platform";

export type PhysicsBodyType = "static" | "kinematic" | "dynamic";

export interface PhysicsEntityPair {
  readonly a: Entity,
  readonly b: Entity
}

export interface MutablePhysicsEntityPair {
  a: Entity,
  b: Entity
}

export interface PhysicsStepResult<TSyncedBody> {
  readonly createdHandles: readonly number[],
  readonly bodies: readonly TSyncedBody[],
  readonly contactBegins: readonly PhysicsEntityPair[],
  readonly contactEnds: readonly PhysicsEntityPair[],
  readonly sensorBegins: readonly PhysicsEntityPair[],
  readonly sensorEnds: readonly PhysicsEntityPair[]
}

export const OP_CREATE_WORLD = 1;
export const OP_DESTROY_WORLD = 2;
export const OP_CREATE_BODY = 3;
export const OP_DESTROY_BODY = 4;
export const OP_SET_BODY_STATE = 5;
export const OP_APPLY_IMPULSE = 6;
export const OP_STEP_AND_SYNC = 7;
export const OP_RAYCAST = 8;
export const OP_OVERLAP_POINT = 9;
export const OP_UPDATE_BODY = 10;
export const OP_READ_PENDING_STEP = 11;
export const OP_BATCH_STEP = 12;
export const OP_BATCH_COMMANDS = 13;

export const BATCH_CMD_CREATE_BODY = 1;
export const BATCH_CMD_DESTROY_BODY = 2;
export const BATCH_CMD_UPDATE_BODY = 3;
export const BATCH_CMD_SET_BODY_STATE = 4;
export const BATCH_CMD_APPLY_IMPULSE = 5;
export const BATCH_CMD_APPLY_IMPULSE_CREATED = 6;

export const BATCH_HEADER_BYTES = 20;

export const ERR_BUFFER_TOO_SMALL = -5;

export function encodeBodyType(type: PhysicsBodyType): number {
  return type === "static" ? 0 : type === "kinematic" ? 1 : 2;
}

/**
 * Reusable scratch pool for EntityPair arrays so step decoding avoids per-step allocations.
 */
export class EntityPairPool {
  readonly items: MutablePhysicsEntityPair[] = [];
  private pool: MutablePhysicsEntityPair[] = [];

  reset(): void {
    this.items.length = 0;
  }

  push(a: Entity, b: Entity): void {
    const idx = this.items.length;
    let slot = this.pool[idx];
    if(!slot) {
      slot = { a, b };
      this.pool.push(slot);
    } else {
      slot.a = a;
      slot.b = b;
    }
    this.items.push(slot);
  }
}

/**
 * Reusable scratch pool for SyncedBody records so step decoding avoids per-step allocations.
 */
export class SyncedBodyPool<T> {
  readonly items: T[] = [];
  private readonly pool: T[] = [];
  private readonly factory: () => T;

  constructor(factory: () => T) {
    this.factory = factory;
  }

  reset(): void {
    this.items.length = 0;
  }

  acquire(): T {
    const idx = this.items.length;
    let slot = this.pool[idx];
    if(!slot) {
      slot = this.factory();
      this.pool.push(slot);
    }
    this.items.push(slot);
    return slot;
  }
}

/**
 * Shared binary FFI transport + growable batch command buffer for Box2D and Box3D backends.
 */
export class PhysicsNativeChannel {
  readonly addonName: string;
  readonly label: string;
  readonly addons: NativeHostAddonsBinding;
  readonly cmdBuf: ArrayBuffer;
  readonly cmdView: DataView;
  readonly cmdU8_4: Uint8Array;
  readonly cmdU8_8: Uint8Array;
  readonly cmdU8_12: Uint8Array;
  readonly cmdU8_16: Uint8Array;
  readonly cmdU8_20: Uint8Array;
  readonly cmdU8_24: Uint8Array;
  readonly cmdU8_28: Uint8Array;
  readonly cmdU8_32: Uint8Array;
  readonly cmdU8_36: Uint8Array;
  readonly cmdU8_56: Uint8Array;
  readonly cmdU8_60: Uint8Array;
  readonly cmdU8_64: Uint8Array;
  readonly cmdU8_68: Uint8Array;
  readonly cmdU8_72: Uint8Array;
  readonly cmdU8_92: Uint8Array;
  readonly cmdU8_124: Uint8Array;
  outBuf: ArrayBuffer;
  outView: DataView;
  batchBuf: ArrayBuffer;
  batchView: DataView;
  batchBytes = BATCH_HEADER_BYTES;
  batchCmdCount = 0;
  batchCreateCount = 0;

  constructor(
    addonName: string,
    label: string,
    addons: NativeHostAddonsBinding,
    initialOutBufBytes: number,
    initialBatchBufBytes = 16 * 1024
  ) {
    this.addonName = addonName;
    this.label = label;
    this.addons = addons;
    this.cmdBuf = new ArrayBuffer(160);
    this.cmdView = new DataView(this.cmdBuf);
    this.cmdU8_4 = new Uint8Array(this.cmdBuf, 0, 4);
    this.cmdU8_8 = new Uint8Array(this.cmdBuf, 0, 8);
    this.cmdU8_12 = new Uint8Array(this.cmdBuf, 0, 12);
    this.cmdU8_16 = new Uint8Array(this.cmdBuf, 0, 16);
    this.cmdU8_20 = new Uint8Array(this.cmdBuf, 0, 20);
    this.cmdU8_24 = new Uint8Array(this.cmdBuf, 0, 24);
    this.cmdU8_28 = new Uint8Array(this.cmdBuf, 0, 28);
    this.cmdU8_32 = new Uint8Array(this.cmdBuf, 0, 32);
    this.cmdU8_36 = new Uint8Array(this.cmdBuf, 0, 36);
    this.cmdU8_56 = new Uint8Array(this.cmdBuf, 0, 56);
    this.cmdU8_60 = new Uint8Array(this.cmdBuf, 0, 60);
    this.cmdU8_64 = new Uint8Array(this.cmdBuf, 0, 64);
    this.cmdU8_68 = new Uint8Array(this.cmdBuf, 0, 68);
    this.cmdU8_72 = new Uint8Array(this.cmdBuf, 0, 72);
    this.cmdU8_92 = new Uint8Array(this.cmdBuf, 0, 92);
    this.cmdU8_124 = new Uint8Array(this.cmdBuf, 0, 124);

    const outCap = Math.max(64, initialOutBufBytes);
    this.outBuf = new ArrayBuffer(outCap);
    this.outView = new DataView(this.outBuf);

    const batchCap = Math.max(256, initialBatchBufBytes);
    this.batchBuf = new ArrayBuffer(batchCap);
    this.batchView = new DataView(this.batchBuf);
  }

  assertOk(opName: string, rc: number): void {
    if(rc < 0) {
      throw new Error(`${this.label} ${opName} failed (code ${rc})`);
    }
  }

  growOutBuf(requiredBytes: number): void {
    const nextCap = Math.max(requiredBytes, this.outBuf.byteLength * 2);
    this.outBuf = new ArrayBuffer(nextCap);
    this.outView = new DataView(this.outBuf);
  }

  ensureBatchSpace(extraBytes: number): number {
    const needed = this.batchBytes + extraBytes;
    if(needed > this.batchBuf.byteLength) {
      let nextCap = this.batchBuf.byteLength * 2;
      while(nextCap < needed) nextCap *= 2;
      const nextBuf = new ArrayBuffer(nextCap);
      new Uint8Array(nextBuf).set(new Uint8Array(this.batchBuf, 0, this.batchBytes));
      this.batchBuf = nextBuf;
      this.batchView = new DataView(nextBuf);
    }
    const offset = this.batchBytes;
    this.batchBytes = needed;
    this.batchCmdCount++;
    return offset;
  }

  resetBatch(): void {
    this.batchBytes = BATCH_HEADER_BYTES;
    this.batchCmdCount = 0;
    this.batchCreateCount = 0;
  }

  invokeWithOverflowRetry(
    worldId: number,
    op: number,
    opName: string,
    inBuf: ArrayBuffer | Uint8Array,
    minBytes: number
  ): number {
    let n = this.addons.invoke(this.addonName, op, inBuf, this.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      const required = this.outView.getUint32(0, true);
      this.growOutBuf(required);
      this.cmdView.setUint32(0, worldId, true);
      n = this.addons.invoke(this.addonName, OP_READ_PENDING_STEP, this.cmdU8_4, this.outBuf);
    }
    if(n < minBytes) {
      throw new Error(`${this.label} ${opName} failed (code ${n})`);
    }
    return n;
  }

  flushCommands(worldId: number, createdOut: number[]): readonly number[] {
    createdOut.length = 0;
    if(this.batchCmdCount === 0) return createdOut;
    const v = this.batchView;
    v.setUint32(0, worldId, true);
    v.setFloat32(4, 0, true);
    v.setUint32(8, 0, true);
    v.setUint32(12, this.batchBytes, true);
    v.setUint32(16, this.batchCmdCount, true);
    try {
      this.invokeWithOverflowRetry(worldId, OP_BATCH_COMMANDS, "OP_BATCH_COMMANDS", this.batchBuf, 4);
      const createdCount = this.outView.getUint32(0, true);
      for(let i = 0; i < createdCount; i++) {
        createdOut.push(this.outView.getUint32(4 + i * 4, true));
      }
      return createdOut;
    } finally {
      this.resetBatch();
    }
  }

  invokeBatchStep(worldId: number, dt: number, subSteps: number): number {
    const v = this.batchView;
    v.setUint32(0, worldId, true);
    v.setFloat32(4, dt, true);
    v.setUint32(8, subSteps, true);
    v.setUint32(12, this.batchBytes, true);
    v.setUint32(16, this.batchCmdCount, true);
    try {
      return this.invokeWithOverflowRetry(worldId, OP_BATCH_STEP, "OP_BATCH_STEP", this.batchBuf, 24);
    } finally {
      this.resetBatch();
    }
  }

  readPairs(cursor: number, count: number, dest: EntityPairPool): number {
    const o = this.outView;
    dest.reset();
    for(let i = 0; i < count; i++) {
      dest.push(
        o.getFloat64(cursor, true) as unknown as Entity,
        o.getFloat64(cursor + 8, true) as unknown as Entity
      );
      cursor += 16;
    }
    return cursor;
  }

  readOverlapEntities(worldId: number, inView: Uint8Array): Entity[] {
    let n = this.addons.invoke(this.addonName, OP_OVERLAP_POINT, inView, this.outBuf);
    if(n === ERR_BUFFER_TOO_SMALL) {
      const required = this.outView.getUint32(0, true);
      this.growOutBuf(required);
      n = this.addons.invoke(this.addonName, OP_OVERLAP_POINT, inView, this.outBuf);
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

  destroyWorld(worldId: number): void {
    this.resetBatch();
    this.cmdView.setUint32(0, worldId, true);
    const rc = this.addons.invoke(this.addonName, OP_DESTROY_WORLD, this.cmdU8_4, null);
    this.assertOk("OP_DESTROY_WORLD", rc);
  }
}

/**
 * Shared generational handle allocator for headless backends (O(1) alloc/free, no wraparound collision).
 */
export class HeadlessHandleAllocator {
  private readonly freeSlots: number[] = [];
  private readonly generations: number[] = [];

  alloc(): number {
    let slot: number;
    if(this.freeSlots.length > 0) {
      slot = this.freeSlots.pop()!;
    } else {
      slot = this.generations.length;
      if(slot >= 0x1000) {
        throw new Error("Headless physics body capacity exceeded (4096)");
      }
      this.generations.push(0);
    }
    let gen = (this.generations[slot]! + 1) >>> 0;
    if(gen === 0 || gen > 0xfffff) gen = 1;
    this.generations[slot] = gen;
    return (((gen << 12) | (slot & 0xfff)) >>> 0);
  }

  free(handle: number): void {
    if(handle === 0) return;
    const slot = handle & 0xfff;
    const gen = handle >>> 12;
    if(slot >= this.generations.length || this.generations[slot] !== gen) return;
    this.freeSlots.push(slot);
  }

  clear(): void {
    this.freeSlots.length = 0;
    this.generations.length = 0;
  }
}

/**
 * Double-buffered contact/sensor pair tracker for headless backends (avoids per-step Map allocations).
 */
export class HeadlessPairTracker {
  private prevContacts = new Map<string, PhysicsEntityPair>();
  private currContacts = new Map<string, PhysicsEntityPair>();
  private prevSensors = new Map<string, PhysicsEntityPair>();
  private currSensors = new Map<string, PhysicsEntityPair>();

  beginStep(): void {
    this.currContacts.clear();
    this.currSensors.clear();
  }

  recordContact(handleA: number, handleB: number, entityA: Entity, entityB: Entity): void {
    const key = handleA < handleB ? `${handleA}:${handleB}` : `${handleB}:${handleA}`;
    if(!this.currContacts.has(key)) {
      this.currContacts.set(key, { a: entityA, b: entityB });
    }
  }

  recordSensor(sensorHandle: number, visitorHandle: number, sensorEntity: Entity, visitorEntity: Entity): void {
    const key = `${sensorHandle}:${visitorHandle}`;
    if(!this.currSensors.has(key)) {
      this.currSensors.set(key, { a: sensorEntity, b: visitorEntity });
    }
  }

  finishStep(
    contactBegins: EntityPairPool,
    contactEnds: EntityPairPool,
    sensorBegins: EntityPairPool,
    sensorEnds: EntityPairPool
  ): void {
    contactBegins.reset();
    contactEnds.reset();
    sensorBegins.reset();
    sensorEnds.reset();

    for(const [key, pair] of this.currContacts) {
      if(!this.prevContacts.has(key)) contactBegins.push(pair.a, pair.b);
    }
    for(const [key, pair] of this.prevContacts) {
      if(!this.currContacts.has(key)) contactEnds.push(pair.a, pair.b);
    }
    for(const [key, pair] of this.currSensors) {
      if(!this.prevSensors.has(key)) sensorBegins.push(pair.a, pair.b);
    }
    for(const [key, pair] of this.prevSensors) {
      if(!this.currSensors.has(key)) sensorEnds.push(pair.a, pair.b);
    }

    const oldContacts = this.prevContacts;
    this.prevContacts = this.currContacts;
    this.currContacts = oldContacts;

    const oldSensors = this.prevSensors;
    this.prevSensors = this.currSensors;
    this.currSensors = oldSensors;
  }

  clear(): void {
    this.prevContacts.clear();
    this.currContacts.clear();
    this.prevSensors.clear();
    this.currSensors.clear();
  }
}
