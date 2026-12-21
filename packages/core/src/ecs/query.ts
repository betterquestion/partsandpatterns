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

export type QueryShape = Record<string, QueryTerm> & { readonly $entity?: never };

type UnwrapTerm<T> =
  T extends OptionalTerm<infer Inner>
    ? UnwrapTerm<Inner> | undefined
    : T extends MutMarker<infer C>
      ? ViewOf<C>
      : ReadonlyViewOf<T>;

export type QueryRow<S extends QueryShape> = {
  readonly $entity: Entity
} & {
  [K in keyof S]: UnwrapTerm<S[K]>
};

type UnwrapReadonlyTerm<T> =
  T extends OptionalTerm<infer Inner>
    ? UnwrapReadonlyTerm<Inner> | undefined
    : T extends MutMarker<infer C>
      ? ReadonlyViewOf<C>
      : ReadonlyViewOf<T>;

/** Row passed to a `Query.where()` predicate. Valid only during the call. */
export type PredicateRow<S extends QueryShape> = {
  readonly $entity: Entity
} & {
  readonly [K in keyof S]: UnwrapReadonlyTerm<S[K]>
};

export type QueryPredicate<S extends QueryShape> = (row: PredicateRow<S>) => boolean;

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
    if(key === "$entity") {
      throw new Error("Query field name \"$entity\" is reserved for the entity ID");
    }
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

const EMPTY_ENTITIES = new Float64Array(0);
const DONE_RESULT: IteratorReturnResult<undefined> = { value: undefined, done: true };

interface CursorState {
  row: number,
  entities: Float64Array
}

interface CursorSlot {
  readonly key: string,
  readonly compId: number,
  readonly mutable: boolean,
  readonly cursor: BoundCursorView | null
}

interface CursorFrame<S extends QueryShape> {
  readonly state: CursorState,
  readonly row: QueryRow<S>,
  readonly slots: readonly CursorSlot[],
  boundArch: Archetype | null,
  boundCapacity: number
}

type PredicateFrame<S extends QueryShape> = CursorFrame<S> & { readonly row: PredicateRow<S> };

function createCursorFrame<S extends QueryShape>(world: World, terms: readonly ParsedTerm[]): CursorFrame<S> {
  const state: CursorState = { row: 0, entities: EMPTY_ENTITIES };
  const row: Record<string, unknown> = {};
  Object.defineProperty(row, "$entity", {
    enumerable: true,
    get() {
      return state.entities[state.row] as Entity;
    }
  });

  const slots: CursorSlot[] = [];
  for(const term of terms) {
    if(term.def.__kind === "struct") {
      const cursor = createCursorView(term.def, term.mutable, state, world);
      row[term.key] = cursor.view;
      slots.push({ key: term.key, compId: term.def.id, mutable: term.mutable, cursor });
    } else {
      row[term.key] = true;
      slots.push({ key: term.key, compId: term.def.id, mutable: false, cursor: null });
    }
  }
  return { state, row: row as QueryRow<S>, slots, boundArch: null, boundCapacity: -1 };
}

function bindArchetypeCursors<S extends QueryShape>(frame: CursorFrame<S>, arch: Archetype): void {
  if(frame.boundArch === arch && frame.boundCapacity === arch.capacity) {
    return;
  }
  frame.boundArch = arch;
  frame.boundCapacity = arch.capacity;
  frame.state.entities = arch.entities;

  const slots = frame.slots;
  const rowObj = frame.row as Record<string, unknown>;
  for(let i = 0; i < slots.length; i++) {
    const slot = slots[i]!;
    const compId = slot.compId;
    if(!arch.has(compId)) {
      rowObj[slot.key] = undefined;
      continue;
    }
    if(slot.cursor) {
      const cols = arch.columns.get(compId)!;
      const ticks = slot.mutable ? arch.changedTicks.get(compId)! : null;
      slot.cursor.bindArchetype(cols, ticks);
      rowObj[slot.key] = slot.cursor.view;
    } else {
      rowObj[slot.key] = true;
    }
  }
}

type RowPredicate = ((row: number) => boolean) | true | false;

function compileFilterForArchetype(
  arch: Archetype,
  filter: QueryFilter,
  lastRunTick: number,
  hasRun: boolean
): RowPredicate {
  switch(filter.__kind) {
    case "struct":
    case "tag":
      return arch.has(filter.id);
    case "changed": {
      const ticks = arch.changedTicks.get(filter.component.id);
      if(!ticks) return false;
      if(!hasRun) return true;
      const base = lastRunTick >>> 0;
      return (row: number) => (((ticks[row]! >>> 0) - base) | 0) > 0;
    }
    case "and": {
      const preds: Array<(row: number) => boolean> = [];
      for(const f of filter.filters) {
        const res = compileFilterForArchetype(arch, f, lastRunTick, hasRun);
        if(res === false) return false;
        if(res !== true) preds.push(res);
      }
      if(preds.length === 0) return true;
      if(preds.length === 1) return preds[0]!;
      return (row: number) => {
        for(let i = 0; i < preds.length; i++) {
          if(!preds[i]!(row)) return false;
        }
        return true;
      };
    }
    case "or": {
      const preds: Array<(row: number) => boolean> = [];
      for(const f of filter.filters) {
        const res = compileFilterForArchetype(arch, f, lastRunTick, hasRun);
        if(res === true) return true;
        if(res !== false) preds.push(res);
      }
      if(preds.length === 0) return false;
      if(preds.length === 1) return preds[0]!;
      return (row: number) => {
        for(let i = 0; i < preds.length; i++) {
          if(preds[i]!(row)) return true;
        }
        return false;
      };
    }
    case "not": {
      const res = compileFilterForArchetype(arch, filter.filter, lastRunTick, hasRun);
      if(res === true) return false;
      if(res === false) return true;
      return (row: number) => !res(row);
    }
  }
}

function compileFiltersForArchetype(
  arch: Archetype,
  filters: readonly QueryFilter[],
  lastRunTick: number,
  hasRun: boolean
): RowPredicate {
  const preds: Array<(row: number) => boolean> = [];
  for(let i = 0; i < filters.length; i++) {
    const res = compileFilterForArchetype(arch, filters[i]!, lastRunTick, hasRun);
    if(res === false) return false;
    if(res !== true) preds.push(res);
  }
  if(preds.length === 0) return true;
  if(preds.length === 1) return preds[0]!;
  return (row: number) => {
    for(let i = 0; i < preds.length; i++) {
      if(!preds[i]!(row)) return false;
    }
    return true;
  };
}

function checkPredicates<S extends QueryShape>(predicates: Array<QueryPredicate<S>>): Array<QueryPredicate<S>> {
  for(const predicate of predicates) {
    // Component definitions are functions too
    if(typeof predicate !== "function" || "__kind" in predicate) {
      throw new Error("Query.where() only accepts row predicate functions. Declare component and changed() filters with query(...).where() instead.");
    }
  }
  return predicates;
}

function throwNonBoolean(value: unknown): never {
  throw new Error(`Query.where() predicate must return a boolean, got ${value === null ? "null" : typeof value}`);
}

function passesPredicates<S extends QueryShape>(predicates: ReadonlyArray<QueryPredicate<S>>, row: PredicateRow<S>): boolean {
  for(let i = 0; i < predicates.length; i++) {
    const predicate = predicates[i]!;
    const pass = predicate(row);
    if(pass !== true) {
      if(pass !== false) throwNonBoolean(pass);
      return false;
    }
  }
  return true;
}

/**
 * Live query over entities matching a component shape and optional filters.
 *
 * Borrowing lifetimes:
 * - Each `for (const row of query)` loop borrows a single cursor row object for the duration of
 *   the current iteration step. Advancing the loop (or completing/breaking out of it) invalidates
 *   the previous step's borrowed row and component views. Nested iteration on the same `Query`
 *   acquires an independent cursor frame, so outer rows remain valid across inner loops.
 * - `get()`, `first()`, and `single()` share an independent lookup cursor frame that does not
 *   interfere with active `for..of` iterators, and remains valid until the next `get()`,
 *   `first()`, `single()`, or structural world mutation.
 * - `pairs()` borrows two independent row objects (`[a, b]`) that remain valid for the current
 *   step only.
 * - Views from `where()` follow the same rules and share this query's lookup frame.
 */
export class Query<S extends QueryShape = QueryShape> implements Iterable<QueryRow<S>> {
  readonly descriptor: QueryDescriptor<S>;
  private readonly world: World;
  private cachedArchetypeVersion = -1;
  private matchingArchetypes: Archetype[] = [];
  private lastRunTick = 0;
  private hasRun = false;
  private readonly singleChangedCompId: number;

  private readonly location: { arch: Archetype | undefined, row: number } = { arch: undefined, row: -1 };
  private lookupFrame?: CursorFrame<S>;
  private readonly cursorPool: Array<CursorFrame<S>> = [];
  private readonly predicatePool: Array<PredicateFrame<S>> = [];
  private readonlyTerms?: readonly ParsedTerm[];

  constructor(world: World, descriptor: QueryDescriptor<S>) {
    this.world = world;
    this.descriptor = descriptor;
    this.cursorPool.push(createCursorFrame<S>(world, descriptor.parsedTerms));

    // Detect the common single-changed-component fast path (e.g. `.where(changed(C))` + structural filters)
    let singleChanged = -1;
    let multipleRowFilters = false;
    if(descriptor.hasRowFilters) {
      for(const f of descriptor.filters) {
        if(f.__kind === "changed") {
          if(singleChanged === -1) {
            singleChanged = f.component.id;
          } else {
            multipleRowFilters = true;
            break;
          }
        } else if(f.__kind === "and" || f.__kind === "or" || f.__kind === "not") {
          const nested: AnyComponentDef[] = [];
          collectChangedFilters(f, nested);
          if(nested.length > 0) {
            multipleRowFilters = true;
            break;
          }
        }
      }
    }
    this.singleChangedCompId = multipleRowFilters ? -1 : singleChanged;
  }

  private acquireCursorFrame(): CursorFrame<S> {
    if(this.cursorPool.length > 0) {
      return this.cursorPool.pop()!;
    }
    return createCursorFrame<S>(this.world, this.descriptor.parsedTerms);
  }

  private releaseCursorFrame(frame: CursorFrame<S>): void {
    this.cursorPool.push(frame);
  }

  private getLookupFrame(): CursorFrame<S> {
    return this.lookupFrame ??= createCursorFrame<S>(this.world, this.descriptor.parsedTerms);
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

  private acquirePredicateFrame(): PredicateFrame<S> {
    return this.predicatePool.pop() ?? createCursorFrame<S>(
      this.world,
      this.readonlyTerms ??= this.descriptor.parsedTerms.map(term => ({ ...term, mutable: false }))
    ) as PredicateFrame<S>;
  }

  /**
   * Narrow this query by runtime values. Returns a lazy view that leaves this query unchanged.
   * Predicates run in order, each time a traversal reaches an entity matching the query,
   * and stop at the first `false`.
   */
  where(...predicates: Array<QueryPredicate<S>>): FilteredQuery<S> {
    return new FilteredQuery(this, checkPredicates(predicates));
  }

  /**
   * Borrow a matching row until the next `get()`, `first()`, `single()`, or structural change.
   * Independent of active `for..of` iteration.
   */
  get(entity: Entity): QueryRow<S> | undefined {
    if(!this.world._locateEntity(entity, this.location)) return undefined;
    const { arch, row } = this.location;
    if(!arch || !this.matchesArchetype(arch) || !this.matchesRow(arch, row)) return undefined;
    const frame = this.getLookupFrame();
    bindArchetypeCursors(frame, arch);
    frame.state.row = row;
    return frame.row;
  }

  private matchesRow(arch: Archetype, row: number): boolean {
    if(!this.descriptor.hasRowFilters) return true;
    for(const filter of this.descriptor.filters) {
      if(!matchesRowFilter(arch, row, filter, this.lastRunTick, this.hasRun)) return false;
    }
    return true;
  }

  [Symbol.iterator](): IterableIterator<QueryRow<S>> {
    const archetypes = this.getMatchingArchetypes();
    const archCount = archetypes.length;
    const frame = this.acquireCursorFrame();
    const state = frame.state;
    const result: IteratorYieldResult<QueryRow<S>> = { value: frame.row, done: false };

    let a = 0;
    let r = 0;
    let count = 0;
    let released = false;

    const release = (): void => {
      if(!released) {
        released = true;
        this.releaseCursorFrame(frame);
      }
    };

    if(!this.descriptor.hasRowFilters) {
      function next(): IteratorResult<QueryRow<S>> {
        if(r < count) {
          state.row = r++;
          return result;
        }
        while(a < archCount) {
          const arch = archetypes[a++]!;
          const c = arch.count;
          if(c === 0) continue;
          bindArchetypeCursors(frame, arch);
          count = c;
          state.row = 0;
          r = 1;
          return result;
        }
        release();
        return DONE_RESULT;
      }

      return {
        [Symbol.iterator]() { return this; },
        next,
        return(): IteratorResult<QueryRow<S>> {
          release();
          return DONE_RESULT;
        }
      };
    }

    // Fast path for a single `changed(C)` row filter
    if(this.singleChangedCompId !== -1) {
      const compId = this.singleChangedCompId;
      const hasRun = this.hasRun;
      const base = this.lastRunTick >>> 0;
      let ticks: Uint32Array | null = null;

      function next(): IteratorResult<QueryRow<S>> {
        while(true) {
          if(r < count) {
            if(!hasRun) {
              state.row = r++;
              return result;
            }
            const t = ticks!;
            while(r < count) {
              const rowIdx = r++;
              if((((t[rowIdx]! >>> 0) - base) | 0) > 0) {
                state.row = rowIdx;
                return result;
              }
            }
          }
          let found = false;
          while(a < archCount) {
            const arch = archetypes[a++]!;
            const c = arch.count;
            if(c === 0) continue;
            const archTicks = arch.changedTicks.get(compId);
            if(!archTicks) continue;
            ticks = archTicks;
            bindArchetypeCursors(frame, arch);
            count = c;
            r = 0;
            found = true;
            break;
          }
          if(!found) {
            release();
            return DONE_RESULT;
          }
        }
      }

      return {
        [Symbol.iterator]() { return this; },
        next,
        return(): IteratorResult<QueryRow<S>> {
          release();
          return DONE_RESULT;
        }
      };
    }

    // General row-filter path (compiled once per archetype)
    const filters = this.descriptor.filters;
    const lastRunTick = this.lastRunTick;
    const hasRun = this.hasRun;
    let pred: RowPredicate = false;

    function next(): IteratorResult<QueryRow<S>> {
      while(true) {
        if(r < count) {
          if(pred === true) {
            state.row = r++;
            return result;
          }
          const fn = pred as (row: number) => boolean;
          while(r < count) {
            const rowIdx = r++;
            if(fn(rowIdx)) {
              state.row = rowIdx;
              return result;
            }
          }
        }
        let found = false;
        while(a < archCount) {
          const arch = archetypes[a++]!;
          const c = arch.count;
          if(c === 0) continue;
          const compiled = compileFiltersForArchetype(arch, filters, lastRunTick, hasRun);
          if(compiled === false) continue;
          pred = compiled;
          bindArchetypeCursors(frame, arch);
          count = c;
          r = 0;
          found = true;
          break;
        }
        if(!found) {
          release();
          return DONE_RESULT;
        }
      }
    }

    return {
      [Symbol.iterator]() { return this; },
      next,
      return(): IteratorResult<QueryRow<S>> {
        release();
        return DONE_RESULT;
      }
    };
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

  /**
   * Borrow the first matching row until the next `get()`, `first()`, `single()`, or structural
   * change. Independent of active `for..of` iteration.
   */
  first(): QueryRow<S> | undefined {
    const archetypes = this.getMatchingArchetypes();
    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      const c = arch.count;
      if(c === 0) continue;
      if(!this.descriptor.hasRowFilters) {
        const frame = this.getLookupFrame();
        bindArchetypeCursors(frame, arch);
        frame.state.row = 0;
        return frame.row;
      }
      const pred = compileFiltersForArchetype(arch, this.descriptor.filters, this.lastRunTick, this.hasRun);
      if(pred === false) continue;
      if(pred === true) {
        const frame = this.getLookupFrame();
        bindArchetypeCursors(frame, arch);
        frame.state.row = 0;
        return frame.row;
      }
      for(let r = 0; r < c; r++) {
        if(pred(r)) {
          const frame = this.getLookupFrame();
          bindArchetypeCursors(frame, arch);
          frame.state.row = r;
          return frame.row;
        }
      }
    }
    return undefined;
  }

  /**
   * Borrow the sole matching row, throwing if 0 or more than 1 entity matches.
   * Valid until the next `get()`, `first()`, `single()`, or structural change.
   * Independent of active `for..of` iteration.
   */
  single(): QueryRow<S> {
    let found = false;
    const archetypes = this.getMatchingArchetypes();
    let matchedArch: Archetype | null = null;
    let matchedRow = -1;

    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      const c = arch.count;
      if(c === 0) continue;
      if(!this.descriptor.hasRowFilters) {
        if(found || c > 1) {
          throw new Error("Query.single() expected exactly 1 matching entity, found more than 1");
        }
        found = true;
        matchedArch = arch;
        matchedRow = 0;
        continue;
      }
      const pred = compileFiltersForArchetype(arch, this.descriptor.filters, this.lastRunTick, this.hasRun);
      if(pred === false) continue;
      if(pred === true) {
        if(found || c > 1) {
          throw new Error("Query.single() expected exactly 1 matching entity, found more than 1");
        }
        found = true;
        matchedArch = arch;
        matchedRow = 0;
        continue;
      }
      for(let r = 0; r < c; r++) {
        if(!pred(r)) continue;
        if(found) {
          throw new Error("Query.single() expected exactly 1 matching entity, found more than 1");
        }
        found = true;
        matchedArch = arch;
        matchedRow = r;
      }
    }

    if(!found || !matchedArch) {
      throw new Error("Query.single() expected exactly 1 matching entity, found 0");
    }

    const frame = this.getLookupFrame();
    bindArchetypeCursors(frame, matchedArch);
    frame.state.row = matchedRow;
    return frame.row;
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
      const c = arch.count;
      if(c === 0) continue;
      const pred = compileFiltersForArchetype(arch, this.descriptor.filters, this.lastRunTick, this.hasRun);
      if(pred === false) continue;
      if(pred === true) {
        total += c;
        continue;
      }
      for(let r = 0; r < c; r++) {
        if(pred(r)) total++;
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
      const c = arch.count;
      if(c === 0) continue;
      const ents = arch.entities;
      if(!this.descriptor.hasRowFilters) {
        for(let r = 0; r < c; r++) result.push(ents[r] as Entity);
        continue;
      }
      const pred = compileFiltersForArchetype(arch, this.descriptor.filters, this.lastRunTick, this.hasRun);
      if(pred === false) continue;
      if(pred === true) {
        for(let r = 0; r < c; r++) result.push(ents[r] as Entity);
        continue;
      }
      for(let r = 0; r < c; r++) {
        if(pred(r)) result.push(ents[r] as Entity);
      }
    }
    return result;
  }

  /**
   * Iterate all unordered pairs `[a, b]` of matching entities.
   * Both rows are borrowed for the current iteration step only.
   */
  pairs(): IterableIterator<[QueryRow<S>, QueryRow<S>]> {
    return this._pairsWhere(null);
  }

  /** Used by `FilteredQuery`. */
  * _pairsWhere(predicates: ReadonlyArray<QueryPredicate<S>> | null): IterableIterator<[QueryRow<S>, QueryRow<S>]> {
    const flat: Array<{ arch: Archetype, row: number }> = [];
    if(predicates) {
      this._scanWhere(predicates, (arch, row) => {
        flat.push({ arch, row });
        return false;
      });
    }
    const archetypes = predicates ? [] : this.getMatchingArchetypes();
    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      const c = arch.count;
      if(c === 0) continue;
      if(!this.descriptor.hasRowFilters) {
        for(let r = 0; r < c; r++) flat.push({ arch, row: r });
        continue;
      }
      const pred = compileFiltersForArchetype(arch, this.descriptor.filters, this.lastRunTick, this.hasRun);
      if(pred === false) continue;
      if(pred === true) {
        for(let r = 0; r < c; r++) flat.push({ arch, row: r });
        continue;
      }
      for(let r = 0; r < c; r++) {
        if(pred(r)) flat.push({ arch, row: r });
      }
    }

    const leftFrame = createCursorFrame<S>(this.world, this.descriptor.parsedTerms);
    const rightFrame = createCursorFrame<S>(this.world, this.descriptor.parsedTerms);
    const pairTuple: [QueryRow<S>, QueryRow<S>] = [leftFrame.row, rightFrame.row];

    for(let i = 0; i < flat.length; i++) {
      const a = flat[i]!;
      bindArchetypeCursors(leftFrame, a.arch);
      leftFrame.state.row = a.row;
      for(let j = i + 1; j < flat.length; j++) {
        const b = flat[j]!;
        bindArchetypeCursors(rightFrame, b.arch);
        rightFrame.state.row = b.row;
        yield pairTuple;
      }
    }
  }

  /** Used by `FilteredQuery`. Bind the shared lookup row to an archetype row. */
  _borrowRow(arch: Archetype, row: number): QueryRow<S> {
    const frame = this.getLookupFrame();
    bindArchetypeCursors(frame, arch);
    frame.state.row = row;
    return frame.row;
  }

  /** Used by `FilteredQuery`. */
  _getWhere(predicates: ReadonlyArray<QueryPredicate<S>>, entity: Entity): QueryRow<S> | undefined {
    if(!this.world._locateEntity(entity, this.location)) return undefined;
    const { arch, row } = this.location;
    if(!arch || !this.matchesArchetype(arch) || !this.matchesRow(arch, row)) return undefined;
    const probe = this.acquirePredicateFrame();
    try {
      bindArchetypeCursors(probe, arch);
      probe.state.row = row;
      if(!passesPredicates(predicates, probe.row)) return undefined;
    } finally {
      this.predicatePool.push(probe);
    }
    return this._borrowRow(arch, row);
  }

  /** Used by `FilteredQuery`. Visit matching rows in iteration order until `visit` returns true. */
  _scanWhere(predicates: ReadonlyArray<QueryPredicate<S>>, visit: (arch: Archetype, row: number) => boolean): void {
    const archetypes = this.getMatchingArchetypes();
    const probe = this.acquirePredicateFrame();
    try {
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        const c = arch.count;
        if(c === 0) continue;
        const test = this.descriptor.hasRowFilters
          ? compileFiltersForArchetype(arch, this.descriptor.filters, this.lastRunTick, this.hasRun)
          : true;
        if(test === false) continue;
        bindArchetypeCursors(probe, arch);
        for(let r = 0; r < c; r++) {
          if(test !== true && !test(r)) continue;
          probe.state.row = r;
          if(passesPredicates(predicates, probe.row) && visit(arch, r)) return;
        }
      }
    } finally {
      this.predicatePool.push(probe);
    }
  }

  /**
   * Used by `FilteredQuery`. Predicates read through a separate read-only frame, and the
   * yielded row's cursors are only bound to archetypes that have a match.
   */
  _iterateWhere(predicates: ReadonlyArray<QueryPredicate<S>>): IterableIterator<QueryRow<S>> {
    const archetypes = this.getMatchingArchetypes();
    let archCount = archetypes.length;
    const frame = this.acquireCursorFrame();
    const probe = this.acquirePredicateFrame();
    const state = frame.state;
    const probeState = probe.state;
    const probeRow = probe.row;
    const result: IteratorYieldResult<QueryRow<S>> = { value: frame.row, done: false };
    const predicateCount = predicates.length;
    const hasRowFilters = this.descriptor.hasRowFilters;
    const filters = this.descriptor.filters;
    const lastRunTick = this.lastRunTick;
    const hasRun = this.hasRun;

    let a = 0;
    let r = 0;
    let count = 0;
    let arch: Archetype;
    let bound = false;
    let test: true | ((row: number) => boolean) = true;
    let released = false;

    const release = (): void => {
      if(!released) {
        released = true;
        r = count = a = archCount = 0;
        this.releaseCursorFrame(frame);
        this.predicatePool.push(probe);
      }
    };

    function next(): IteratorResult<QueryRow<S>> {
      // A throwing next() never reaches return(), so release here
      try {
        while(true) {
          candidates: while(r < count) {
            const rowIdx = r++;
            if(test !== true && !test(rowIdx)) continue;
            probeState.row = rowIdx;
            // passesPredicates() inlined to save a call per entity
            for(let i = 0; i < predicateCount; i++) {
              const predicate = predicates[i]!;
              const pass = predicate(probeRow);
              if(pass !== true) {
                if(pass !== false) throwNonBoolean(pass);
                continue candidates;
              }
            }
            if(!bound) {
              bindArchetypeCursors(frame, arch);
              bound = true;
            }
            state.row = rowIdx;
            return result;
          }
          if(a >= archCount) {
            release();
            return DONE_RESULT;
          }
          arch = archetypes[a++]!;
          if(arch.count === 0) continue;
          const compiled = hasRowFilters ? compileFiltersForArchetype(arch, filters, lastRunTick, hasRun) : true;
          if(compiled === false) continue;
          test = compiled;
          bindArchetypeCursors(probe, arch);
          bound = false;
          count = arch.count;
          r = 0;
        }
      } catch (err) {
        release();
        throw err;
      }
    }

    return {
      [Symbol.iterator]() { return this; },
      next,
      return(): IteratorResult<QueryRow<S>> {
        release();
        return DONE_RESULT;
      }
    };
  }
}

/**
 * Lazy view of a `Query` narrowed by row predicates. It reads the source query's archetypes
 * and change-detection baseline at the time of each call.
 */
export class FilteredQuery<S extends QueryShape = QueryShape> implements Iterable<QueryRow<S>> {
  private readonly source: Query<S>;
  private readonly predicates: ReadonlyArray<QueryPredicate<S>>;

  constructor(source: Query<S>, predicates: ReadonlyArray<QueryPredicate<S>>) {
    this.source = source;
    this.predicates = predicates;
  }

  where(...predicates: Array<QueryPredicate<S>>): FilteredQuery<S> {
    return new FilteredQuery(this.source, [...this.predicates, ...checkPredicates(predicates)]);
  }

  [Symbol.iterator](): IterableIterator<QueryRow<S>> {
    return this.source._iterateWhere(this.predicates);
  }

  get(entity: Entity): QueryRow<S> | undefined {
    return this.source._getWhere(this.predicates, entity);
  }

  first(): QueryRow<S> | undefined {
    let match: { arch: Archetype, row: number } | undefined;
    this.source._scanWhere(this.predicates, (arch, row) => {
      match = { arch, row };
      return true;
    });
    return match && this.source._borrowRow(match.arch, match.row);
  }

  single(): QueryRow<S> {
    const matches: Array<{ arch: Archetype, row: number }> = [];
    this.source._scanWhere(this.predicates, (arch, row) => matches.push({ arch, row }) > 1);
    if(matches.length !== 1) {
      throw new Error(`Query.single() expected exactly 1 matching entity, found ${matches.length === 0 ? "0" : "more than 1"}`);
    }
    return this.source._borrowRow(matches[0]!.arch, matches[0]!.row);
  }

  count(): number {
    let total = 0;
    this.source._scanWhere(this.predicates, () => {
      total++;
      return false;
    });
    return total;
  }

  exists(): boolean {
    let found = false;
    this.source._scanWhere(this.predicates, () => found = true);
    return found;
  }

  entities(): Entity[] {
    const result: Entity[] = [];
    this.source._scanWhere(this.predicates, (arch, row) => {
      result.push(arch.entities[row] as Entity);
      return false;
    });
    return result;
  }

  pairs(): IterableIterator<[QueryRow<S>, QueryRow<S>]> {
    return this.source._pairsWhere(this.predicates);
  }
}
