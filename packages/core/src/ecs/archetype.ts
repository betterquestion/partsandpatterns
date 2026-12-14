import type { AnyComponentDef, StructComponentDef } from "./component.ts";
import type { Entity } from "./entity.ts";
import { allocateColumn, copyFieldRow, growColumn, writeFieldValue, type ColumnStorage } from "./fields.ts";

const INITIAL_CAPACITY = 16;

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

  constructor(key: string, defs: readonly AnyComponentDef[]) {
    this.key = key;
    const sorted = [...defs].sort((a, b) => a.id - b.id);
    this.componentIds = sorted.map(d => d.id);
    this.componentSet = new Set(this.componentIds);
    const compMap = new Map<number, AnyComponentDef>();
    for(const def of sorted) {
      compMap.set(def.id, def);
      this.changedTicks.set(def.id, new Uint32Array(INITIAL_CAPACITY));
      if(def.__kind === "struct") {
        const cols: Record<string, ColumnStorage> = {};
        for(const fieldName of def.fieldNames) {
          cols[fieldName] = allocateColumn(def.schema[fieldName]!, INITIAL_CAPACITY);
        }
        this.columns.set(def.id, cols);
      }
    }
    this.components = compMap;
    this.entities = new Float64Array(INITIAL_CAPACITY);
  }

  has(componentId: number): boolean {
    return this.componentSet.has(componentId);
  }

  private ensureCapacity(minCapacity: number): void {
    if(minCapacity <= this.capacity) return;
    let newCap = this.capacity;
    while(newCap < minCapacity) newCap *= 2;

    const newEntities = new Float64Array(newCap);
    newEntities.set(this.entities);
    this.entities = newEntities;

    for(const [compId, ticks] of this.changedTicks) {
      const nextTicks = new Uint32Array(newCap);
      nextTicks.set(ticks);
      this.changedTicks.set(compId, nextTicks);
    }

    for(const [compId, cols] of this.columns) {
      const def = this.components.get(compId) as StructComponentDef;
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
    for(const ticks of this.changedTicks.values()) {
      ticks[row] = tick;
    }
    this.count = row + 1;
    this.rowRevision++;
    return row;
  }

  writeComponent(def: StructComponentDef, row: number, init: Record<string, unknown> | undefined, tick: number): void {
    const cols = this.columns.get(def.id)!;
    for(const fieldName of def.fieldNames) {
      writeFieldValue(def.schema[fieldName]!, cols[fieldName]!, row, init ? init[fieldName] : undefined);
    }
    this.changedTicks.get(def.id)![row] = tick;
  }

  markChanged(componentId: number, row: number, tick: number): void {
    const ticks = this.changedTicks.get(componentId);
    if(ticks) ticks[row] = tick;
  }

  copyRowTo(srcRow: number, dst: Archetype, dstRow: number): void {
    for(const [compId, srcCols] of this.columns) {
      const dstCols = dst.columns.get(compId);
      if(!dstCols) continue;
      const def = this.components.get(compId) as StructComponentDef;
      for(const fieldName of def.fieldNames) {
        copyFieldRow(def.schema[fieldName]!, srcCols[fieldName]!, srcRow, dstCols[fieldName]!, dstRow);
      }
      const srcTicks = this.changedTicks.get(compId)!;
      const dstTicks = dst.changedTicks.get(compId)!;
      dstTicks[dstRow] = srcTicks[srcRow]!;
    }
    // Preserve tag changed ticks too
    for(const [compId, srcTicks] of this.changedTicks) {
      if(this.columns.has(compId)) continue;
      const dstTicks = dst.changedTicks.get(compId);
      if(dstTicks) dstTicks[dstRow] = srcTicks[srcRow]!;
    }
  }

  /** Swap-removes `row`. Returns the entity that was moved into `row`, or null if `row` was last. */
  swapRemove(row: number): Entity | null {
    const last = this.count - 1;
    this.count = last;
    this.rowRevision++;
    if(row === last) {
      // Clear managed references to avoid retaining GC objects
      for(const [compId, cols] of this.columns) {
        const def = this.components.get(compId) as StructComponentDef;
        for(const fieldName of def.fieldNames) {
          if(def.schema[fieldName]!.kind === "managed") {
            (cols[fieldName] as unknown[])[last] = undefined;
          }
        }
      }
      return null;
    }

    const movedEntity = this.entities[last] as Entity;
    this.entities[row] = movedEntity;

    for(const ticks of this.changedTicks.values()) {
      ticks[row] = ticks[last]!;
    }

    for(const [compId, cols] of this.columns) {
      const def = this.components.get(compId) as StructComponentDef;
      for(const fieldName of def.fieldNames) {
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
