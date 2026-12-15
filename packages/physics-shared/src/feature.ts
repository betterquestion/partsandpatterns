import type { EventToken, EventWriter, Game } from "partsandpatterns/app";
import type { Entity, World } from "partsandpatterns/ecs";
import type { PhysicsBodyType, PhysicsEntityPair, PhysicsStepResult } from "./protocol.ts";

export type EcsArchetype = ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A : never;

export interface ScratchEntityLocation {
  arch: EcsArchetype | undefined,
  row: number
}

export function createScratchEntityLocation(): ScratchEntityLocation {
  return { arch: undefined, row: -1 };
}

export interface PhysicsBodyRecordBase {
  handle: number,
  readonly entity: Entity,
  pendingCreateIndex: number,
  bodyType: PhysicsBodyType,
  movedLastStep: boolean
}

export interface PhysicsBatchBackend {
  flushBatch(): readonly number[],
  destroy(): void
}

/**
 * Shared per-world scratch collections, pending-create handle binding, and lifecycle cleanup
 * used by both PhysicsWorld2D and PhysicsWorld3D to eliminate per-step JS allocations.
 */
export class PhysicsWorldScratch<TRecord extends PhysicsBodyRecordBase> {
  readonly sensorSet = new Set<Entity>();
  readonly seen = new Set<Entity>();
  readonly syncedByEntity = new Map<Entity, TRecord>();
  readonly pendingCreatedRecords: TRecord[] = [];
  readonly movedDynamicRecords: TRecord[] = [];
  readonly movedDynamicSet = new Set<Entity>();
  readonly nextMovedDynamicRecords: TRecord[] = [];
  readonly teleportedRecords: TRecord[] = [];

  clear(): void {
    this.sensorSet.clear();
    this.seen.clear();
    this.syncedByEntity.clear();
    this.pendingCreatedRecords.length = 0;
    this.movedDynamicRecords.length = 0;
    this.movedDynamicSet.clear();
    this.nextMovedDynamicRecords.length = 0;
    this.teleportedRecords.length = 0;
  }
}

export function bindCreatedBodyHandles<TRecord extends PhysicsBodyRecordBase>(
  pendingCreated: TRecord[],
  createdHandles: readonly number[],
  handleToBody: Map<number, TRecord>
): void {
  const count = Math.min(pendingCreated.length, createdHandles.length);
  for(let i = 0; i < count; i++) {
    const rec = pendingCreated[i]!;
    const handle = createdHandles[i]!;
    rec.handle = handle;
    rec.pendingCreateIndex = -1;
    handleToBody.set(handle, rec);
  }
  pendingCreated.length = 0;
}

export function rollbackPendingCreates<TRecord extends PhysicsBodyRecordBase>(
  pendingCreated: TRecord[],
  entityToBody: Map<Entity, TRecord>
): void {
  for(let i = 0; i < pendingCreated.length; i++) {
    const rec = pendingCreated[i]!;
    if(rec.handle === 0) {
      entityToBody.delete(rec.entity);
    }
    rec.pendingCreateIndex = -1;
  }
  pendingCreated.length = 0;
}

export function flushPendingBatchIfNeeded<TRecord extends PhysicsBodyRecordBase>(
  backend: PhysicsBatchBackend,
  scratch: PhysicsWorldScratch<TRecord>,
  entityToBody: Map<Entity, TRecord>,
  handleToBody: Map<number, TRecord>,
  hasQueuedCommands: boolean
): void {
  if(!hasQueuedCommands && scratch.pendingCreatedRecords.length === 0) return;
  try {
    const handles = backend.flushBatch();
    bindCreatedBodyHandles(scratch.pendingCreatedRecords, handles, handleToBody);
  } catch (err) {
    rollbackPendingCreates(scratch.pendingCreatedRecords, entityToBody);
    throw err;
  }
}

export function emitPhysicsStepEvents(
  step: Pick<
    PhysicsStepResult<unknown>,
    "contactBegins" | "contactEnds" | "sensorBegins" | "sensorEnds"
  >,
  onContactStart: EventWriter<{ readonly a: Entity, readonly b: Entity }>,
  onContactEnd: EventWriter<{ readonly a: Entity, readonly b: Entity }>,
  onSensorEnter: EventWriter<{ readonly sensor: Entity, readonly visitor: Entity }>,
  onSensorExit: EventWriter<{ readonly sensor: Entity, readonly visitor: Entity }>
): void {
  emitContactPairs(step.contactBegins, onContactStart);
  emitContactPairs(step.contactEnds, onContactEnd);
  emitSensorPairs(step.sensorBegins, onSensorEnter);
  emitSensorPairs(step.sensorEnds, onSensorExit);
}

function emitContactPairs(
  pairs: readonly PhysicsEntityPair[],
  writer: EventWriter<{ readonly a: Entity, readonly b: Entity, readonly point?: unknown, readonly normal?: unknown, readonly impulse?: number }>
): void {
  for(let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    if(p.point && p.normal) {
      const pt = "z" in p.point ? { x: p.point.x, y: p.point.y, z: p.point.z } : { x: p.point.x, y: p.point.y };
      const nm = "z" in p.normal ? { x: p.normal.x, y: p.normal.y, z: p.normal.z } : { x: p.normal.x, y: p.normal.y };
      writer.send({ a: p.a, b: p.b, point: pt, normal: nm, impulse: p.impulse ?? 0 });
    } else {
      writer.send({ a: p.a, b: p.b });
    }
  }
}

function emitSensorPairs(
  pairs: readonly PhysicsEntityPair[],
  writer: EventWriter<{ readonly sensor: Entity, readonly visitor: Entity }>
): void {
  for(let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    writer.send({ sensor: p.a, visitor: p.b });
  }
}

export function registerPhysicsFeatureEvents<
  TCollision extends { readonly a: Entity, readonly b: Entity },
  TSensor extends { readonly sensor: Entity, readonly visitor: Entity }
>(
  game: Game,
  events: {
    readonly contactStart: EventToken<TCollision>,
    readonly contactEnd: EventToken<TCollision>,
    readonly sensorEnter: EventToken<TSensor>,
    readonly sensorExit: EventToken<TSensor>
  },
  onDestroy: () => void
): void {
  game
    .addEvent(events.contactStart)
    .addEvent(events.contactEnd)
    .addEvent(events.sensorEnter)
    .addEvent(events.sensorExit)
    .onDestroy(onDestroy);
}
