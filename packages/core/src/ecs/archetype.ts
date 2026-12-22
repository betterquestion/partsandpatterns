import type { AnyComponentDef, StructComponentDef } from "./component.ts";
import type { Entity } from "./entity.ts";
import { allocateColumn, copyFieldRow, growColumn, writeFieldValue, type ColumnStorage } from "./fields.ts";

const INITIAL_CAPACITY = 16;

/**
 * A node in the cache of where entities move when components are added or removed. The path from
 * an archetype's root lists the ids of those components in ascending order.
 */
export class Transition {
  /** Unset until an entity has made this move, so that no archetype is created early. */
  target: Archetype | undefined = undefined;
  private next: Map<number, Transition> | undefined = undefined;

  step(componentId: number): Transition {
    let node = this.next?.get(componentId);
    if(!node) {
      node = new Transition();
      (this.next ??= new Map()).set(componentId, node);
    }
    return node;
  }
}

interface StructColumns {
  readonly def: StructComponentDef,
  readonly cols: Record<string, ColumnStorage>
}

export class Archetype {
  readonly key: string;
  readonly componentIds: readonly number[];
  readonly componentSet: ReadonlySet<number>;
  readonly components: ReadonlyMap<number, AnyComponentDef>;

  entities: Float64Array;
  count = 0;
  rowRevision = 0;
  capacity = INITIAL_CAPACITY;

  readonly columns = new Map<number, Record<string, ColumnStorage>>();
  readonly changedTicks = new Map<number, Uint32Array>();
  readonly componentRevisions: Uint32Array; // parallel to componentIds

  readonly added = new Transition();
  readonly removed = new Transition();

  // The entries of the two maps as arrays, which can be walked without allocating an iterator.
  private readonly structColumns: StructColumns[] = [];
  private readonly tickColumns: Uint32Array[] = []; // parallel to componentIds
  private readonly componentSlots = new Map<number, number>();

  constructor(key: string, defs: readonly AnyComponentDef[]) {
    this.key = key;
    const sorted = [...defs].sort((a, b) => a.id - b.id);
    this.componentIds = sorted.map(d => d.id);
    this.componentSet = new Set(this.componentIds);
    this.componentRevisions = new Uint32Array(sorted.length);
    const compMap = new Map<number, AnyComponentDef>();
    for(let i = 0; i < sorted.length; i++) {
      const def = sorted[i]!;
      compMap.set(def.id, def);
      this.componentSlots.set(def.id, i);
      const ticks = new Uint32Array(INITIAL_CAPACITY);
      this.changedTicks.set(def.id, ticks);
      this.tickColumns.push(ticks);
      if(def.__kind === "struct") {
        const cols: Record<string, ColumnStorage> = {};
        for(const fieldName of def.fieldNames) {
          cols[fieldName] = allocateColumn(def.schema[fieldName]!, INITIAL_CAPACITY);
        }
        this.columns.set(def.id, cols);
        this.structColumns.push({ def, cols });
      }
    }
    this.components = compMap;
    this.entities = new Float64Array(INITIAL_CAPACITY);
  }

  has(componentId: number): boolean {
    return this.componentSet.has(componentId);
  }

  getComponentSlot(componentId: number): number {
    return this.componentSlots.get(componentId) ?? -1;
  }

  getComponentRevision(componentId: number): number {
    const slot = this.componentSlots.get(componentId);
    return slot === undefined ? 0 : this.componentRevisions[slot]!;
  }

  bumpComponentRevision(componentId: number): void {
    const slot = this.componentSlots.get(componentId);
    if(slot !== undefined) {
      this.componentRevisions[slot] = (this.componentRevisions[slot]! + 1) >>> 0;
    }
  }

  private ensureCapacity(minCapacity: number): void {
    if(minCapacity <= this.capacity) return;
    let newCap = this.capacity;
    while(newCap < minCapacity) newCap *= 2;

    const newEntities = new Float64Array(newCap);
    newEntities.set(this.entities);
    this.entities = newEntities;

    for(let i = 0; i < this.tickColumns.length; i++) {
      const nextTicks = new Uint32Array(newCap);
      nextTicks.set(this.tickColumns[i]!);
      this.tickColumns[i] = nextTicks;
      this.changedTicks.set(this.componentIds[i]!, nextTicks);
    }

    for(const { def, cols } of this.structColumns) {
      for(const fieldName of def.fieldNames) {
        cols[fieldName] = growColumn(def.schema[fieldName]!, cols[fieldName]!, newCap);
      }
    }

    this.capacity = newCap;
  }

  allocateRow(entity: Entity, tick: number): number {
    const row = this.count;
    this.ensureCapacity(row + 1);
    this.entities[row] = entity;
    const tickColumns = this.tickColumns;
    const revisions = this.componentRevisions;
    for(let i = 0; i < tickColumns.length; i++) {
      tickColumns[i]![row] = tick;
      revisions[i] = (revisions[i]! + 1) >>> 0;
    }
    this.count = row + 1;
    this.rowRevision++;
    return row;
  }

  /** Writes the given values, and defaults for the rest except `managed` fields, which are left alone. */
  writeComponent(def: StructComponentDef, row: number, init: Record<string, unknown> | undefined, tick: number): void {
    const cols = this.columns.get(def.id)!;
    const fieldNames = def.fieldNames;
    for(let i = 0; i < fieldNames.length; i++) {
      const fieldName = fieldNames[i]!;
      writeFieldValue(def.schema[fieldName]!, cols[fieldName]!, row, init ? init[fieldName] : undefined);
    }
    const slot = this.componentSlots.get(def.id)!;
    this.tickColumns[slot]![row] = tick;
    this.componentRevisions[slot] = (this.componentRevisions[slot]! + 1) >>> 0;
  }

  markChanged(componentId: number, row: number, tick: number): void {
    const slot = this.componentSlots.get(componentId);
    if(slot !== undefined) {
      this.tickColumns[slot]![row] = tick;
      this.componentRevisions[slot] = (this.componentRevisions[slot]! + 1) >>> 0;
    }
  }

  copyRowTo(srcRow: number, dst: Archetype, dstRow: number): void {
    const structColumns = this.structColumns;
    for(let i = 0; i < structColumns.length; i++) {
      const { def, cols } = structColumns[i]!;
      const dstCols = dst.columns.get(def.id);
      if(!dstCols) continue;
      const fieldNames = def.fieldNames;
      for(let f = 0; f < fieldNames.length; f++) {
        const fieldName = fieldNames[f]!;
        copyFieldRow(def.schema[fieldName]!, cols[fieldName]!, srcRow, dstCols[fieldName]!, dstRow);
      }
    }
    const tickColumns = this.tickColumns;
    for(let i = 0; i < tickColumns.length; i++) {
      const dstSlot = dst.componentSlots.get(this.componentIds[i]!);
      if(dstSlot !== undefined) {
        dst.tickColumns[dstSlot]![dstRow] = tickColumns[i]![srcRow]!;
        dst.componentRevisions[dstSlot] = (dst.componentRevisions[dstSlot]! + 1) >>> 0;
      }
    }
  }

  /** Swap-removes `row`. Returns the entity that was moved into `row`, or null if `row` was last. */
  swapRemove(row: number): Entity | null {
    const last = this.count - 1;
    this.count = last;
    this.rowRevision++;
    const revisions = this.componentRevisions;
    for(let i = 0; i < revisions.length; i++) {
      revisions[i] = (revisions[i]! + 1) >>> 0;
    }
    const structColumns = this.structColumns;
    if(row === last) {
      // Clear managed references to avoid retaining GC objects
      for(let i = 0; i < structColumns.length; i++) {
        const { def, cols } = structColumns[i]!;
        const fieldNames = def.fieldNames;
        for(let f = 0; f < fieldNames.length; f++) {
          const fieldName = fieldNames[f]!;
          if(def.schema[fieldName]!.kind === "managed") {
            (cols[fieldName] as unknown[])[last] = undefined;
          }
        }
      }
      return null;
    }

    const movedEntity = this.entities[last] as Entity;
    this.entities[row] = movedEntity;

    const tickColumns = this.tickColumns;
    for(let i = 0; i < tickColumns.length; i++) {
      const ticks = tickColumns[i]!;
      ticks[row] = ticks[last]!;
    }

    for(let i = 0; i < structColumns.length; i++) {
      const { def, cols } = structColumns[i]!;
      const fieldNames = def.fieldNames;
      for(let f = 0; f < fieldNames.length; f++) {
        const fieldName = fieldNames[f]!;
        const field = def.schema[fieldName]!;
        copyFieldRow(field, cols[fieldName]!, last, cols[fieldName]!, row);
        if(field.kind === "managed") {
          (cols[fieldName] as unknown[])[last] = undefined;
        }
      }
    }

    return movedEntity;
  }
}

export function archetypeKey(componentIds: readonly number[]): string {
  if(componentIds.length === 0) return "";
  if(componentIds.length === 1) return String(componentIds[0]);
  return [...componentIds].sort((a, b) => a - b).join(",");
}
