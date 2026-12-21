import type { Archetype } from "./archetype.ts";
import {
  createCursorView,
  type AnyComponentDef,
  type BoundCursorView,
  type ComponentSchema,
  type ReadonlyViewOf,
  type StructComponentDef,
  type TagComponentDef,
  type ViewOf
} from "./component.ts";
import type { Entity } from "./entity.ts";
import type { ColumnStorage, FieldColumnStorage, ReadonlyFieldColumnStorage } from "./fields.ts";
import { isMutMarker, type MutMarker } from "./resource.ts";
import type { World } from "./world.ts";

export interface OptionalTerm<T> {
  readonly __kind: "optional",
  readonly target: T
}

export function optional<T extends AnyComponentDef | MutMarker<StructComponentDef<any>>>(target: T): OptionalTerm<T> {
  return { __kind: "optional", target };
}

export type QueryTerm =
  | StructComponentDef<any>
  | TagComponentDef
  | MutMarker<StructComponentDef<any>>
  | OptionalTerm<StructComponentDef<any> | TagComponentDef | MutMarker<StructComponentDef<any>>>;

export type QueryShape = Record<string, QueryTerm>;

type UnwrapTerm<T> =
  T extends OptionalTerm<infer Inner>
    ? UnwrapTerm<Inner> | undefined
    : T extends MutMarker<infer C>
      ? ViewOf<C>
      : ReadonlyViewOf<T>;

export type QueryRow<S extends QueryShape> = {
  [K in keyof S]: UnwrapTerm<S[K]>
};

export interface AndFilter {
  readonly __kind: "and",
  readonly filters: readonly QueryFilter[]
}

export interface OrFilter {
  readonly __kind: "or",
  readonly filters: readonly QueryFilter[]
}

export interface NotFilter {
  readonly __kind: "not",
  readonly filter: QueryFilter
}

export interface ChangedFilter {
  readonly __kind: "changed",
  readonly component: AnyComponentDef
}

export type QueryFilter = AnyComponentDef | AndFilter | OrFilter | NotFilter | ChangedFilter;

export function and(...filters: QueryFilter[]): AndFilter {
  return { __kind: "and", filters };
}

export function or(...filters: QueryFilter[]): OrFilter {
  return { __kind: "or", filters };
}

export function not(filter: QueryFilter): NotFilter {
  return { __kind: "not", filter };
}

export function changed(component: AnyComponentDef): ChangedFilter {
  return { __kind: "changed", component };
}

interface ParsedTerm {
  readonly key: string,
  readonly def: AnyComponentDef,
  readonly mutable: boolean,
  readonly optional: boolean
}

function parseTerm(key: string, term: QueryTerm): ParsedTerm {
  let optionalFlag = false;
  let inner: unknown = term;
  if(typeof inner === "object" && inner !== null && (inner as { __kind?: string }).__kind === "optional") {
    optionalFlag = true;
    inner = (inner as OptionalTerm<unknown>).target;
  }
  let mutableFlag = false;
  if(isMutMarker(inner)) {
    mutableFlag = true;
    inner = inner.target;
  }
  return {
    key,
    def: inner as AnyComponentDef,
    mutable: mutableFlag,
    optional: optionalFlag
  };
}

function collectChangedFilters(filter: QueryFilter, out: AnyComponentDef[]): void {
  if("__kind" in filter) {
    switch(filter.__kind) {
      case "changed":
        out.push(filter.component);
        break;
      case "and":
      case "or":
        for(const f of filter.filters) collectChangedFilters(f, out);
        break;
      case "not":
        collectChangedFilters(filter.filter, out);
        break;
      default:
        break;
    }
  }
}

type TriState = "true" | "false" | "maybe";

function evaluateArchetypeFilter(arch: Archetype, filter: QueryFilter): TriState {
  switch(filter.__kind) {
    case "struct":
    case "tag":
      return arch.has(filter.id) ? "true" : "false";
    case "changed":
      return arch.has(filter.component.id) ? "maybe" : "false";
    case "and": {
      let hasMaybe = false;
      for(const f of filter.filters) {
        const res = evaluateArchetypeFilter(arch, f);
        if(res === "false") return "false";
        if(res === "maybe") hasMaybe = true;
      }
      return hasMaybe ? "maybe" : "true";
    }
    case "or": {
      let hasMaybe = false;
      for(const f of filter.filters) {
        const res = evaluateArchetypeFilter(arch, f);
        if(res === "true") return "true";
        if(res === "maybe") hasMaybe = true;
      }
      return hasMaybe ? "maybe" : "false";
    }
    case "not": {
      const res = evaluateArchetypeFilter(arch, filter.filter);
      if(res === "true") return "false";
      if(res === "false") return "true";
      return "maybe";
    }
  }
}

function matchesArchetypeFilter(arch: Archetype, filter: QueryFilter): boolean {
  return evaluateArchetypeFilter(arch, filter) !== "false";
}

function isTickChangedSince(tick: number, lastRunTick: number, hasRun: boolean): boolean {
  if(!hasRun) return true;
  return (((tick >>> 0) - (lastRunTick >>> 0)) | 0) > 0;
}

function matchesRowFilter(
  arch: Archetype,
  row: number,
  filter: QueryFilter,
  lastRunTick: number,
  hasRun: boolean
): boolean {
  switch(filter.__kind) {
    case "struct":
    case "tag":
      return arch.has(filter.id);
    case "changed": {
      const ticks = arch.changedTicks.get(filter.component.id);
      return ticks !== undefined && isTickChangedSince(ticks[row]!, lastRunTick, hasRun);
    }
    case "and":
      for(const f of filter.filters) {
        if(!matchesRowFilter(arch, row, f, lastRunTick, hasRun)) return false;
      }
      return true;
    case "or":
      for(const f of filter.filters) {
        if(matchesRowFilter(arch, row, f, lastRunTick, hasRun)) return true;
      }
      return false;
    case "not":
      return !matchesRowFilter(arch, row, filter.filter, lastRunTick, hasRun);
  }
}

interface ChunkEntities extends Float64Array {
  readonly [index: number]: Entity
}

export type ChunkComponentColumns<S extends ComponentSchema> = {
  readonly [K in keyof S]: FieldColumnStorage<S[K]>
};

export type ReadonlyChunkComponentColumns<S extends ComponentSchema> = {
  readonly [K in keyof S]: ReadonlyFieldColumnStorage<S[K]>
};

type UnwrapChunkTerm<T> =
  T extends OptionalTerm<infer Inner>
    ? UnwrapChunkTerm<Inner> | undefined
    : T extends MutMarker<infer C>
      ? C extends StructComponentDef<infer Schema>
        ? ChunkComponentColumns<Schema>
        : undefined
      : T extends StructComponentDef<infer Schema>
        ? ReadonlyChunkComponentColumns<Schema>
        : undefined;

export type QueryChunkColumns<S extends QueryShape = QueryShape> = {
  readonly [K in keyof S]: UnwrapChunkTerm<S[K]>
};

/**
 * Borrowed SoA view over a single archetype's live rows.
 *
 * - `TypedArray` columns are zero-copy `.subarray(0, count * field.stride)` views
 *   of the archetype's backing buffers, so only live rows are exposed.
 * - `managed` columns expose the archetype's backing JS array directly (zero-copy;
 *   no subarray allocation). Its `.length` equals the archetype's capacity, so
 *   callers must only index rows `[0, count)`.
 * - Borrowed chunk buffers remain valid only until the next structural world
 *   change that reallocates or swap-removes archetype rows.
 */
export interface QueryChunk<S extends QueryShape = QueryShape> {
  readonly count: number,
  readonly entities: ChunkEntities,
  readonly columns: QueryChunkColumns<S>
}

export interface QueryDescriptor<S extends QueryShape = QueryShape> {
  readonly __kind: "query",
  readonly shape: S,
  readonly filters: readonly QueryFilter[],
  readonly parsedTerms: readonly ParsedTerm[],
  readonly reads: ReadonlySet<number>,
  readonly writes: ReadonlySet<number>,
  readonly hasRowFilters: boolean,
  where(...filters: QueryFilter[]): QueryDescriptor<S>
}

function buildQueryDescriptor<S extends QueryShape>(shape: S, filters: readonly QueryFilter[]): QueryDescriptor<S> {
  const parsedTerms: ParsedTerm[] = [];
  const reads = new Set<number>();
  const writes = new Set<number>();

  for(const [key, term] of Object.entries(shape)) {
    const parsed = parseTerm(key, term);
    parsedTerms.push(parsed);
    if(parsed.mutable) {
      writes.add(parsed.def.id);
    } else {
      reads.add(parsed.def.id);
    }
  }

  const changedComps: AnyComponentDef[] = [];
  for(const f of filters) {
    collectChangedFilters(f, changedComps);
  }

  return {
    __kind: "query",
    shape,
    filters,
    parsedTerms,
    reads,
    writes,
    hasRowFilters: changedComps.length > 0,
    where(...extra: QueryFilter[]): QueryDescriptor<S> {
      return buildQueryDescriptor(shape, [...filters, ...extra]);
    }
  };
}

export function query<S extends QueryShape = Record<string, never>>(shape?: S): QueryDescriptor<S> {
  return buildQueryDescriptor((shape ?? {}) as S, []);
}

class CursorSlot {
  arch!: Archetype;
  row = 0;
  readonly onWrite: (() => void) | null;

  constructor(readonly term: ParsedTerm, readonly cursor: BoundCursorView | null, world: World) {
    this.onWrite = term.mutable && cursor
      ? () => this.arch.markChanged(term.def.id, this.row, world.changeTick)
      : null;
  }
}

function createRowCursors(world: World, terms: readonly ParsedTerm[]): { row: Record<string, unknown>, slots: CursorSlot[] } {
  const row: Record<string, unknown> = {};
  const slots: CursorSlot[] = [];
  for(const term of terms) {
    if(term.def.__kind === "struct") {
      const cursor = createCursorView(term.def, term.mutable);
      row[term.key] = cursor.view;
      slots.push(new CursorSlot(term, cursor, world));
    } else {
      row[term.key] = true;
      slots.push(new CursorSlot(term, null, world));
    }
  }
  return { row, slots };
}

function bindRowCursors(
  slots: readonly CursorSlot[],
  rowObj: Record<string, unknown>,
  arch: Archetype,
  rowIndex: number
): void {
  for(let i = 0; i < slots.length; i++) {
    const slot = slots[i]!;
    const { term, cursor } = slot;
    if(!arch.has(term.def.id)) {
      rowObj[term.key] = undefined;
      continue;
    }
    if(cursor) {
      const cols = arch.columns.get(term.def.id)!;
      slot.arch = arch;
      slot.row = rowIndex;
      cursor.bind(cols, rowIndex, slot.onWrite, !term.mutable);
      rowObj[term.key] = cursor.view;
    } else {
      rowObj[term.key] = true;
    }
  }
}

interface CursorFrame<S extends QueryShape> {
  readonly cursors: { row: Record<string, unknown>, slots: CursorSlot[] },
  readonly tuple: [Entity, QueryRow<S>]
}

export class Query<S extends QueryShape = QueryShape> implements Iterable<[Entity, QueryRow<S>]> {
  readonly descriptor: QueryDescriptor<S>;
  private readonly world: World;
  private cachedArchetypeVersion = -1;
  private matchingArchetypes: Archetype[] = [];
  private lastRunTick = 0;
  private hasRun = false;

  private readonly location: { arch: Archetype | undefined, row: number } = { arch: undefined, row: -1 };
  private lookupCursors?: ReturnType<typeof createRowCursors>;
  private readonly cursorPool: Array<CursorFrame<S>> = [];

  constructor(world: World, descriptor: QueryDescriptor<S>) {
    this.world = world;
    this.descriptor = descriptor;
    const cursors = createRowCursors(world, descriptor.parsedTerms);
    const tuple: [Entity, QueryRow<S>] = [0 as Entity, cursors.row as QueryRow<S>];
    this.cursorPool.push({ cursors, tuple });
  }

  private acquireCursorFrame(): CursorFrame<S> {
    if(this.cursorPool.length > 0) {
      return this.cursorPool.pop()!;
    }
    const cursors = createRowCursors(this.world, this.descriptor.parsedTerms);
    const tuple: [Entity, QueryRow<S>] = [0 as Entity, cursors.row as QueryRow<S>];
    return { cursors, tuple };
  }

  private releaseCursorFrame(frame: CursorFrame<S>): void {
    this.cursorPool.push(frame);
  }

  /** Used by the scheduler to advance this query's change-detection baseline after a system runs. */
  _setLastRunTick(tick: number): void {
    this.lastRunTick = tick >>> 0;
    this.hasRun = true;
  }

  private getMatchingArchetypes(): readonly Archetype[] {
    if(this.cachedArchetypeVersion === this.world.archetypeVersion) {
      return this.matchingArchetypes;
    }
    const matched: Archetype[] = [];
    for(const arch of this.world._archetypes()) {
      if(this.matchesArchetype(arch)) matched.push(arch);
    }
    this.matchingArchetypes = matched;
    this.cachedArchetypeVersion = this.world.archetypeVersion;
    return matched;
  }

  private matchesArchetype(arch: Archetype) {
    for(const term of this.descriptor.parsedTerms) {
      if(!term.optional && !arch.has(term.def.id)) return false;
    }
    for(const filter of this.descriptor.filters) {
      if(!matchesArchetypeFilter(arch, filter)) return false;
    }
    return true;
  }

  /** Borrow a matching row until the next get() or structural change. Independent of iteration. */
  get(entity: Entity): QueryRow<S> | undefined {
    if(!this.world._locateEntity(entity, this.location)) return undefined;
    const { arch, row } = this.location;
    if(!arch || !this.matchesArchetype(arch) || !this.matchesRow(arch, row)) return undefined;
    const cursors = this.lookupCursors ??= createRowCursors(this.world, this.descriptor.parsedTerms);
    bindRowCursors(cursors.slots, cursors.row, arch, row);
    return cursors.row as QueryRow<S>;
  }

  private matchesRow(arch: Archetype, row: number): boolean {
    if(!this.descriptor.hasRowFilters) return true;
    for(const filter of this.descriptor.filters) {
      if(!matchesRowFilter(arch, row, filter, this.lastRunTick, this.hasRun)) return false;
    }
    return true;
  }

  * [Symbol.iterator](): IterableIterator<[Entity, QueryRow<S>]> {
    const archetypes = this.getMatchingArchetypes();
    const frame = this.acquireCursorFrame();
    const { row: rowObj, slots } = frame.cursors;
    const tuple = frame.tuple;

    try {
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        const count = arch.count;
        for(let r = 0; r < count; r++) {
          if(!this.matchesRow(arch, r)) continue;
          tuple[0] = arch.entities[r] as Entity;
          bindRowCursors(slots, rowObj, arch, r);
          yield tuple;
        }
      }
    } finally {
      this.releaseCursorFrame(frame);
    }
  }

  /**
   * Yield borrowed SoA column chunks for each matching non-empty archetype.
   *
   * Live-row slicing:
   * - `TypedArray` columns are zero-copy `.subarray(0, chunk.count * field.stride)`
   *   views of the archetype's backing buffers, never exposing uninitialized
   *   capacity past `chunk.count`.
   * - `managed` columns expose the archetype's backing array directly (zero-copy;
   *   JS arrays lack `.subarray`), so `.length` equals archetype capacity and
   *   callers must only index rows `[0, chunk.count)`.
   *
   * Bulk change tracking:
   * - Yielding a chunk marks live rows `[0, chunk.count)` of every present
   *   `mut(...)` component column as changed at `world.changeTick`.
   * - Read-only columns are not marked changed.
   * - Unyielded chunks are not marked until yielded.
   *
   * Borrowing lifetime:
   * - Returned views borrow the archetype's live backing storage and remain
   *   valid only until the next structural world change that reallocates or
   *   swap-removes rows in that archetype (e.g. spawn past capacity, despawn,
   *   or adding/removing components).
   */
  chunks(): IterableIterator<QueryChunk<S>, void> {
    if(this.descriptor.hasRowFilters) {
      throw new Error("Query.chunks() does not support row-level filters such as changed(...). Iterate the Query directly instead.");
    }
    const archetypes = this.getMatchingArchetypes();
    const parsedTerms = this.descriptor.parsedTerms;
    const world = this.world;
    return (function* () {
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        const count = arch.count;
        if(count === 0) continue;
        const columns: Record<string, Record<string, ColumnStorage> | undefined> = {};
        for(const term of parsedTerms) {
          if(term.def.__kind === "struct" && arch.has(term.def.id)) {
            // Raw column writes bypass cursor setters. Mark only the live rows we lend out.
            if(term.mutable) arch.changedTicks.get(term.def.id)!.fill(world.changeTick, 0, count);
            const rawCols = arch.columns.get(term.def.id)!;
            const liveCols: Record<string, ColumnStorage> = {};
            for(const fieldName of term.def.fieldNames) {
              const field = term.def.schema[fieldName]!;
              const col = rawCols[fieldName]!;
              liveCols[fieldName] = Array.isArray(col) ? col : col.subarray(0, count * field.stride);
            }
            columns[term.key] = liveCols;
          } else {
            columns[term.key] = undefined;
          }
        }
        yield {
          count,
          entities: arch.entities.subarray(0, count) as ChunkEntities,
          columns: columns as QueryChunkColumns<S>
        };
      }
    })();
  }

  first(): [Entity, QueryRow<S>] | undefined {
    for(const item of this) {
      return item;
    }
    return undefined;
  }

  single(): [Entity, QueryRow<S>] {
    let found = false;
    let entity = 0 as Entity;
    const archetypes = this.getMatchingArchetypes();
    let matchedArch: Archetype | null = null;
    let matchedRow = -1;

    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      for(let r = 0; r < arch.count; r++) {
        if(!this.matchesRow(arch, r)) continue;
        if(found) {
          throw new Error("Query.single() expected exactly 1 matching entity, found more than 1");
        }
        found = true;
        entity = arch.entities[r] as Entity;
        matchedArch = arch;
        matchedRow = r;
      }
    }

    if(!found || !matchedArch) {
      throw new Error("Query.single() expected exactly 1 matching entity, found 0");
    }

    const frame = this.acquireCursorFrame();
    try {
      bindRowCursors(frame.cursors.slots, frame.cursors.row, matchedArch, matchedRow);
      frame.tuple[0] = entity;
      return frame.tuple;
    } finally {
      this.releaseCursorFrame(frame);
    }
  }

  count(): number {
    const archetypes = this.getMatchingArchetypes();
    let total = 0;
    if(!this.descriptor.hasRowFilters) {
      for(let a = 0; a < archetypes.length; a++) {
        total += archetypes[a]!.count;
      }
      return total;
    }
    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      for(let r = 0; r < arch.count; r++) {
        if(this.matchesRow(arch, r)) total++;
      }
    }
    return total;
  }

  exists(): boolean {
    return this.count() > 0;
  }

  entities(): Entity[] {
    const result: Entity[] = [];
    const archetypes = this.getMatchingArchetypes();
    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      for(let r = 0; r < arch.count; r++) {
        if(!this.matchesRow(arch, r)) continue;
        result.push(arch.entities[r] as Entity);
      }
    }
    return result;
  }

  * pairs(): IterableIterator<[[Entity, QueryRow<S>], [Entity, QueryRow<S>]]> {
    const archetypes = this.getMatchingArchetypes();
    const flat: Array<{ arch: Archetype, row: number }> = [];
    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      for(let r = 0; r < arch.count; r++) {
        if(this.matchesRow(arch, r)) flat.push({ arch, row: r });
      }
    }

    const leftCursors = createRowCursors(this.world, this.descriptor.parsedTerms);
    const rightCursors = createRowCursors(this.world, this.descriptor.parsedTerms);
    const leftTuple: [Entity, QueryRow<S>] = [0 as Entity, leftCursors.row as QueryRow<S>];
    const rightTuple: [Entity, QueryRow<S>] = [0 as Entity, rightCursors.row as QueryRow<S>];
    const pairTuple: [[Entity, QueryRow<S>], [Entity, QueryRow<S>]] = [leftTuple, rightTuple];

    for(let i = 0; i < flat.length; i++) {
      const a = flat[i]!;
      leftTuple[0] = a.arch.entities[a.row] as Entity;
      bindRowCursors(leftCursors.slots, leftCursors.row, a.arch, a.row);
      for(let j = i + 1; j < flat.length; j++) {
        const b = flat[j]!;
        rightTuple[0] = b.arch.entities[b.row] as Entity;
        bindRowCursors(rightCursors.slots, rightCursors.row, b.arch, b.row);
        yield pairTuple;
      }
    }
  }
}
