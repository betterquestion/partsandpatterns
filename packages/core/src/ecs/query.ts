import {
  acquireSelection,
  columnGroup,
  columnRef,
  evaluateFilters,
  releaseSelection,
  testRow,
  type ColumnElement,
  type ColumnRef,
  type ColumnView,
  type FilterDescriptor,
  type RowSelection
} from "../math/filter.ts";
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
import type {
  ColumnStorage,
  FieldColumnStorage,
  FieldDescriptor,
  FieldKind,
  ReadonlyFieldColumnStorage
} from "./fields.ts";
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

/** Row passed to a `find()` or `count()` condition. Valid only during the call. */
export type ConditionRow<S extends QueryShape> = {
  readonly $entity: Entity
} & {
  readonly [K in keyof S]: UnwrapReadonlyTerm<S[K]>
};

export type QueryCondition<S extends QueryShape> = (row: ConditionRow<S>) => boolean;

/** A field that `where()` cannot filter on, such as a `bool` or `managed` one. */
export interface UnfilterableField<K extends FieldKind = FieldKind> {
  readonly unfilterable: K
}

interface FilterElementByKind {
  f32: "f32",
  u32: "u32",
  i32: "i32",
  handle: "u32",
  entityRef: "f64"
}

/** The components of a composite field, each a column of its own, such as `position.x`. */
export type FilterColumnGroup<N extends string> = {
  readonly [C in N]: ColumnRef<"f32">
};

interface FilterComponentsByKind {
  vec2: "x" | "y",
  vec3: "x" | "y" | "z",
  vec4: "x" | "y" | "z" | "w",
  quat: "x" | "y" | "z" | "w",
  color: "r" | "g" | "b" | "a"
}

type FilterColumnOfKind<K extends FieldKind> =
  K extends keyof FilterElementByKind
    ? ColumnRef<FilterElementByKind[K]>
    : K extends keyof FilterComponentsByKind
      ? FilterColumnGroup<FilterComponentsByKind[K]>
      : K extends "mat4"
        ? { readonly translation: FilterColumnGroup<"x" | "y" | "z"> }
        : UnfilterableField<K>;

type FilterColumn<F> =
  F extends FieldDescriptor<any, any, infer K>
    ? FieldKind extends K ? ColumnRef<ColumnElement> : FilterColumnOfKind<K>
    : never;

type TermFilterColumns<T> =
  T extends OptionalTerm<infer Inner>
    ? TermFilterColumns<Inner>
    : T extends MutMarker<infer C>
      ? TermFilterColumns<C>
      : T extends StructComponentDef<infer Schema>
        ? { readonly [F in keyof Schema]: FilterColumn<Schema[F]> }
        : never;

/** Column references passed to a `where()` callback, by query field. Tags have none. */
export type FilterColumns<S extends QueryShape> = {
  readonly [K in keyof S as [TermFilterColumns<S[K]>] extends [never] ? never : K]: TermFilterColumns<S[K]>
};

export type FilterBuilder<S extends QueryShape> =
  (columns: FilterColumns<S>) => FilterDescriptor | readonly [FilterDescriptor, ...FilterDescriptor[]];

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
 * - `TypedArray` columns are zero-copy views of the first `count * field.stride`
 *   elements of the archetype's backing buffers, so only live rows are exposed.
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
  readonly trackRevision: boolean,
  readonly cursor: BoundCursorView | null
}

interface CursorFrame<S extends QueryShape> {
  readonly state: CursorState,
  readonly row: QueryRow<S>,
  readonly slots: readonly CursorSlot[],
  boundArch: Archetype | null,
  boundCapacity: number
}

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
      slots.push({
        key: term.key,
        compId: term.def.id,
        mutable: term.mutable,
        trackRevision: term.mutable && Boolean(term.def._trackRevision),
        cursor
      });
    } else {
      row[term.key] = true;
      slots.push({ key: term.key, compId: term.def.id, mutable: false, trackRevision: false, cursor: null });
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
      if(slot.trackRevision) {
        slot.cursor.bindArchetype(cols, ticks, arch.componentRevisions, arch.getComponentSlot(compId));
      } else {
        slot.cursor.bindArchetype(cols, ticks);
      }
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

const FILTER_ELEMENTS: Partial<Record<FieldKind, ColumnElement>> = {
  f32: "f32",
  u32: "u32",
  i32: "i32",
  handle: "u32",
  entityRef: "f64"
};

/** Components of the composite fields, in storage order. */
const FILTER_COMPONENTS: Partial<Record<FieldKind, readonly string[]>> = {
  vec2: ["x", "y"],
  vec3: ["x", "y", "z"],
  vec4: ["x", "y", "z", "w"],
  quat: ["x", "y", "z", "w"],
  color: ["r", "g", "b", "a"]
};

/** Matrices are column-major, so the translation is elements 12, 13 and 14. */
const MAT4_TRANSLATION_OFFSET = 12;

interface QueryColumnRef extends ColumnRef {
  readonly compId: number,
  readonly field: string
}

interface FilterColumnTable {
  readonly columns: Record<string, Record<string, unknown>>,
  /** The references belonging to this query. */
  readonly refs: ReadonlySet<ColumnRef>,
  readonly optionalIds: ReadonlySet<number>
}

function createFilterColumns(terms: readonly ParsedTerm[]): FilterColumnTable {
  const columns: Record<string, Record<string, unknown>> = {};
  const refs = new Set<ColumnRef>();
  const optionalIds = new Set<number>();
  for(const term of terms) {
    const def = term.def;
    if(def.__kind !== "struct") continue;
    if(term.optional) optionalIds.add(def.id);
    const fields: Record<string, unknown> = {};
    for(const field of def.fieldNames) {
      const kind = def.schema[field]!.kind as FieldKind;
      const stride = def.schema[field]!.stride;
      const name = `${term.key}.${field}`;
      function createRef(element: ColumnElement, refName: string, offset: number): ColumnRef {
        const ref = Object.assign(columnRef(element, refName, stride, offset), { compId: def.id, field });
        refs.add(ref);
        return ref;
      }
      function createGroup(groupName: string, components: readonly string[], offset: number): object {
        const group: Record<string, ColumnRef> = {};
        for(let i = 0; i < components.length; i++) {
          const component = components[i]!;
          group[component] = createRef("f32", `${groupName}.${component}`, offset + i);
        }
        return columnGroup(group, groupName, `${groupName}.${components[0]}`);
      }
      const element = FILTER_ELEMENTS[kind];
      const components = FILTER_COMPONENTS[kind];
      if(element) {
        fields[field] = createRef(element, name, 0);
      } else if(components) {
        fields[field] = createGroup(name, components, 0);
      } else if(kind === "mat4") {
        const translation = createGroup(`${name}.translation`, ["x", "y", "z"], MAT4_TRANSLATION_OFFSET);
        fields[field] = columnGroup({ translation }, name, `${name}.translation.x`);
      } else {
        Object.defineProperty(fields, field, {
          get(): never {
            throw new TypeError(
              `Query.where() cannot filter on "${name}": ${kind} fields are not scalar numeric columns. ` +
              "Use an if in a for...of loop, find(condition) or count(condition)."
            );
          }
        });
      }
    }
    columns[term.key] = fields;
  }
  return { columns, refs, optionalIds };
}

function isFilterDescriptor(value: unknown): value is FilterDescriptor {
  if(typeof value !== "object" || value === null) return false;
  const filter = value as Partial<FilterDescriptor>;
  return Array.isArray(filter.columns) && typeof filter.apply === "function";
}

/** The column filters of a `where()` view, applied to one archetype at a time. */
class ColumnFilters {
  private arch: Archetype | null = null;
  readonly filters: readonly FilterDescriptor[];
  /** Referenced components that an archetype may lack. */
  readonly optionalIds: readonly number[];

  constructor(filters: readonly FilterDescriptor[], optionalIds: readonly number[]) {
    this.filters = filters;
    this.optionalIds = optionalIds;
  }

  private readonly resolve = (ref: ColumnRef): ColumnView => {
    const { compId, field } = ref as QueryColumnRef;
    return this.arch!.columns.get(compId)![field] as ColumnView;
  };

  private lacksColumns(arch: Archetype): boolean {
    const optionalIds = this.optionalIds;
    for(let i = 0; i < optionalIds.length; i++) {
      if(!arch.has(optionalIds[i]!)) return true;
    }
    return false;
  }

  /** Leave the passing rows of `arch` in `selection.rows` and return how many there are. */
  select(arch: Archetype, selection: RowSelection): number {
    if(this.lacksColumns(arch)) return 0;
    // A kernel written in TypeScript could traverse this view again.
    const previous = this.arch;
    this.arch = arch;
    try {
      return evaluateFilters(this.filters, arch.count, this.resolve, selection);
    } finally {
      this.arch = previous;
    }
  }

  test(arch: Archetype, row: number): boolean {
    if(this.lacksColumns(arch)) return false;
    const selection = acquireSelection();
    const previous = this.arch;
    this.arch = arch;
    try {
      return testRow(this.filters, row, arch.count, this.resolve, selection);
    } finally {
      this.arch = previous;
      releaseSelection(selection);
    }
  }
}

/** What `chunks()` needs of a struct term, looked up once per query. */
interface ChunkTerm {
  readonly key: string,
  /** Null for a tag, which has no columns. */
  readonly compId: number | null,
  readonly fieldNames: readonly string[],
  readonly strides: readonly number[]
}

interface ChunkPlan<S extends QueryShape> {
  readonly terms: readonly ChunkTerm[],
  /** Components whose live rows are marked changed when a chunk is yielded. */
  readonly writeIds: readonly number[],
  /**
   * The chunk last built for each archetype. The key is `arch.entities`, which the archetype
   * replaces together with its columns when it grows. Dropping it then frees the chunk, and with
   * it the outgrown buffers that the chunk views.
   */
  readonly cache: WeakMap<Float64Array, QueryChunk<S>>
}

function createChunkPlan<S extends QueryShape>(parsedTerms: readonly ParsedTerm[]): ChunkPlan<S> {
  const terms: ChunkTerm[] = [];
  const writeIds: number[] = [];
  for(const { key, def, mutable } of parsedTerms) {
    if(def.__kind !== "struct") {
      terms.push({ key, compId: null, fieldNames: [], strides: [] });
      continue;
    }
    const strides = def.fieldNames.map(name => def.schema[name]!.stride);
    terms.push({ key, compId: def.id, fieldNames: def.fieldNames, strides });
    if(mutable) writeIds.push(def.id);
  }
  return { terms, writeIds, cache: new WeakMap() };
}

// A rebuild of every chunk has to stay cheap. Indexed loops and views constructed over the
// buffer take markedly less time in QuickJS than iterators and subarray().
function buildChunk<S extends QueryShape>(arch: Archetype, terms: readonly ChunkTerm[], count: number): QueryChunk<S> {
  const columns: Record<string, Record<string, ColumnStorage> | undefined> = {};
  for(let t = 0; t < terms.length; t++) {
    const { key, compId, fieldNames, strides } = terms[t]!;
    const rawCols = compId === null ? undefined : arch.columns.get(compId);
    if(rawCols === undefined) {
      columns[key] = undefined;
      continue;
    }
    const liveCols: Record<string, ColumnStorage> = {};
    for(let f = 0; f < fieldNames.length; f++) {
      const fieldName = fieldNames[f]!;
      const col = rawCols[fieldName]!;
      liveCols[fieldName] = Array.isArray(col)
        ? col
        : new (col.constructor as Float32ArrayConstructor)(col.buffer, col.byteOffset, count * strides[f]!);
    }
    columns[key] = liveCols;
  }
  const entities = arch.entities;
  return {
    count,
    entities: new Float64Array(entities.buffer, entities.byteOffset, count) as ChunkEntities,
    columns: columns as QueryChunkColumns<S>
  };
}

function conditionResultError(result: unknown): Error {
  return new Error(`Query condition must return a boolean, got ${result === null ? "null" : typeof result}`);
}

function singleMissingError(): Error {
  return new Error("Query.single() expected exactly 1 matching entity, found 0");
}

function singleExceededError(): Error {
  return new Error("Query.single() expected exactly 1 matching entity, found more than 1");
}

/**
 * A query narrowed by column filters, returned by `where()`. Rows, mutability, change marking
 * and storage order are those of the query it came from, which stays usable.
 *
 * Filters run one archetype at a time, when a traversal reaches it, and again on every
 * traversal. Writing a filtered field of a later row in the current archetype therefore does
 * not filter that row again.
 *
 * `get()`, `first()`, `find()` and `single()` share the lookup row of the source query.
 */
export interface QueryView<S extends QueryShape = QueryShape> extends Iterable<QueryRow<S>> {
  get(entity: Entity): QueryRow<S> | undefined,
  first(): QueryRow<S> | undefined,
  find(condition: QueryCondition<S>): QueryRow<S> | undefined,
  single(): QueryRow<S>,
  /** Number of matching entities, or of those that also pass `condition`. */
  count(condition?: QueryCondition<S>): number,
  exists(): boolean,
  entities(): Entity[],
  pairs(): IterableIterator<[QueryRow<S>, QueryRow<S>]>,
  /** Narrow further. The same as passing all the filters to one `where()`. */
  where(build: FilterBuilder<S>): QueryView<S>
}

/**
 * Live query over entities matching a component shape and optional filters.
 *
 * Borrowing lifetimes:
 * - Each `for (const row of query)` loop borrows a single cursor row object for the duration of
 *   the current iteration step. Advancing the loop (or completing/breaking out of it) invalidates
 *   the previous step's borrowed row and component views. Nested iteration on the same `Query`
 *   acquires an independent cursor frame, so outer rows remain valid across inner loops.
 * - `get()`, `first()`, `find()`, and `single()` share an independent lookup cursor frame that
 *   does not interfere with active `for..of` iterators, and remains valid until the next `get()`,
 *   `first()`, `find()`, `single()`, or structural world mutation.
 * - `pairs()` borrows two independent row objects (`[a, b]`) that remain valid for the current
 *   step only.
 *
 * A `where()` view is another `Query` with column filters, which takes its matching
 * archetypes, change baseline and cursor frames from the query it was made from.
 */
export class Query<S extends QueryShape = QueryShape> implements QueryView<S> {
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
  private readonly conditionPool: Array<CursorFrame<S>> = [];
  private readonlyTerms?: readonly ParsedTerm[];
  private filterColumns?: FilterColumnTable;
  private chunkPlan?: ChunkPlan<S>;
  /** The query a `where()` view was made from, otherwise this query. */
  private readonly root: Query<S>;
  private readonly columnFilters: ColumnFilters | undefined;

  constructor(world: World, descriptor: QueryDescriptor<S>);
  /** @internal Used by `where()`. */
  constructor(world: World, descriptor: QueryDescriptor<S>, root: Query<S>, columnFilters: ColumnFilters);
  constructor(world: World, descriptor: QueryDescriptor<S>, root?: Query<S>, columnFilters?: ColumnFilters) {
    this.world = world;
    this.descriptor = descriptor;
    this.root = root ?? this;
    this.columnFilters = columnFilters;
    if(root) {
      this.singleChangedCompId = root.singleChangedCompId;
      return;
    }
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
    return this.root.cursorPool.pop() ?? createCursorFrame<S>(this.world, this.descriptor.parsedTerms);
  }

  private releaseCursorFrame(frame: CursorFrame<S>): void {
    this.root.cursorPool.push(frame);
  }

  private getLookupFrame(): CursorFrame<S> {
    return this.root.lookupFrame ??= createCursorFrame<S>(this.world, this.descriptor.parsedTerms);
  }

  private borrowRow(arch: Archetype, row: number): QueryRow<S> {
    const frame = this.getLookupFrame();
    bindArchetypeCursors(frame, arch);
    frame.state.row = row;
    return frame.row;
  }

  /** Used by the scheduler to advance this query's change-detection baseline after a system runs. */
  _setLastRunTick(tick: number): void {
    this.lastRunTick = tick >>> 0;
    this.hasRun = true;
  }

  private getMatchingArchetypes(): readonly Archetype[] {
    const root = this.root;
    if(root.cachedArchetypeVersion === this.world.archetypeVersion) {
      return root.matchingArchetypes;
    }
    const matched: Archetype[] = [];
    for(const arch of this.world._archetypes()) {
      if(this.matchesArchetype(arch)) matched.push(arch);
    }
    root.matchingArchetypes = matched;
    root.cachedArchetypeVersion = this.world.archetypeVersion;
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

  /**
   * Borrow a matching row until the next `get()`, `first()`, `find()`, `single()`, or structural
   * change. Independent of active `for..of` iteration.
   */
  get(entity: Entity): QueryRow<S> | undefined {
    if(!this.world._locateEntity(entity, this.location)) return undefined;
    const { arch, row } = this.location;
    if(!arch || !this.matchesArchetype(arch) || !this.matchesRow(arch, row)) return undefined;
    if(this.columnFilters !== undefined && !this.columnFilters.test(arch, row)) return undefined;
    return this.borrowRow(arch, row);
  }

  private matchesRow(arch: Archetype, row: number): boolean {
    if(!this.descriptor.hasRowFilters) return true;
    for(const filter of this.descriptor.filters) {
      if(!matchesRowFilter(arch, row, filter, this.root.lastRunTick, this.root.hasRun)) return false;
    }
    return true;
  }

  [Symbol.iterator](): IterableIterator<QueryRow<S>> {
    if(this.columnFilters !== undefined) return this.iterateSelected(this.columnFilters);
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
      const hasRun = this.root.hasRun;
      const base = this.root.lastRunTick >>> 0;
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
    const lastRunTick = this.root.lastRunTick;
    const hasRun = this.root.hasRun;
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

  /** Which rows of `arch` pass the descriptor's row-level filters, such as `changed()`. */
  private rowPredicate(arch: Archetype): RowPredicate {
    if(!this.descriptor.hasRowFilters) return true;
    return compileFiltersForArchetype(arch, this.descriptor.filters, this.root.lastRunTick, this.root.hasRun);
  }

  private iterateSelected(columnFilters: ColumnFilters): IterableIterator<QueryRow<S>> {
    const archetypes = this.getMatchingArchetypes();
    const archCount = archetypes.length;
    const frame = this.acquireCursorFrame();
    const selection = acquireSelection();
    const state = frame.state;
    const result: IteratorYieldResult<QueryRow<S>> = { value: frame.row, done: false };
    const lastRunTick = this.root.lastRunTick;
    const hasRun = this.root.hasRun;
    const { filters, hasRowFilters } = this.descriptor;

    let a = 0;
    let i = 0;
    let count = 0;
    let rows = selection.rows;
    let pred: RowPredicate = true;
    let released = false;

    const release = (): void => {
      if(!released) {
        released = true;
        // Another traversal may borrow the frame and selection now, so stay finished.
        a = archCount;
        i = count = 0;
        this.releaseCursorFrame(frame);
        releaseSelection(selection);
      }
    };

    function next(): IteratorResult<QueryRow<S>> {
      while(true) {
        while(i < count) {
          const row = rows[i++]!;
          if(pred !== true && !(pred as (row: number) => boolean)(row)) continue;
          state.row = row;
          return result;
        }
        if(a >= archCount) {
          release();
          return DONE_RESULT;
        }
        const arch = archetypes[a++]!;
        if(arch.count === 0) continue;
        if(hasRowFilters) {
          pred = compileFiltersForArchetype(arch, filters, lastRunTick, hasRun);
          if(pred === false) continue;
        }
        let selected: number;
        try {
          selected = columnFilters.select(arch, selection);
        } catch (err) {
          // `for...of` does not call return() when next() throws.
          release();
          throw err;
        }
        if(selected === 0) continue;
        bindArchetypeCursors(frame, arch);
        rows = selection.rows;
        count = selected;
        i = 0;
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
   * Call `visit` for each row passing every filter, in storage order, until it returns true.
   * Only used with column filters.
   */
  private visitSelected(columnFilters: ColumnFilters, visit: (arch: Archetype, row: number) => boolean): void {
    const archetypes = this.getMatchingArchetypes();
    const selection = acquireSelection();
    try {
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        if(arch.count === 0) continue;
        const pred = this.rowPredicate(arch);
        if(pred === false) continue;
        const selected = columnFilters.select(arch, selection);
        const rows = selection.rows;
        for(let i = 0; i < selected; i++) {
          const row = rows[i]!;
          if(pred !== true && !pred(row)) continue;
          if(visit(arch, row)) return;
        }
      }
    } finally {
      releaseSelection(selection);
    }
  }

  private countSelected(columnFilters: ColumnFilters): number {
    const archetypes = this.getMatchingArchetypes();
    const selection = acquireSelection();
    let total = 0;
    try {
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        if(arch.count === 0) continue;
        const pred = this.rowPredicate(arch);
        if(pred === false) continue;
        const selected = columnFilters.select(arch, selection);
        if(pred === true) {
          total += selected;
          continue;
        }
        const rows = selection.rows;
        for(let i = 0; i < selected; i++) {
          if(pred(rows[i]!)) total++;
        }
      }
      return total;
    } finally {
      releaseSelection(selection);
    }
  }

  /** Put the first matching row in `location`. Only used with column filters. */
  private locateSelected(columnFilters: ColumnFilters): boolean {
    let found = false;
    this.visitSelected(columnFilters, (arch, row) => {
      this.location.arch = arch;
      this.location.row = row;
      return found = true;
    });
    return found;
  }

  private singleSelected(columnFilters: ColumnFilters): QueryRow<S> {
    let found = false;
    this.visitSelected(columnFilters, (arch, row) => {
      if(found) throw singleExceededError();
      this.location.arch = arch;
      this.location.row = row;
      found = true;
      return false;
    });
    if(!found) throw singleMissingError();
    return this.borrowRow(this.location.arch!, this.location.row);
  }

  /**
   * Narrow this query by column filters, such as `({ health }) => lessThan(health.value, 25)`.
   * The callback runs once, now, over references to whole columns, and returns one filter or a
   * non-empty array of filters that must all pass. Numeric fields can be filtered, composite ones
   * by component, such as `position.x`, and matrices by `matrix.translation.x`. An entity lacking
   * an optional component never matches a filter on its fields.
   */
  where(build: FilterBuilder<S>): QueryView<S> {
    if(typeof build !== "function" || "__kind" in build) {
      throw new TypeError(
        "Query.where() takes a callback returning column filters, such as ({ health }) => lessThan(health.value, 25). " +
        "Component filters go on the descriptor, as in query(...).where(Tag)."
      );
    }
    const table = this.root.filterColumns ??= createFilterColumns(this.descriptor.parsedTerms);
    const built: unknown = build(table.columns as unknown as FilterColumns<S>);
    const added: readonly unknown[] = Array.isArray(built) ? built : [built];
    if(added.length === 0) {
      throw new TypeError("Query.where() callback returned an empty array. Return at least one filter.");
    }
    const previous = this.columnFilters;
    const filters: FilterDescriptor[] = previous ? [...previous.filters] : [];
    const optionalIds: number[] = previous ? [...previous.optionalIds] : [];
    for(const filter of added) {
      if(!isFilterDescriptor(filter)) {
        throw new TypeError(
          `Query.where() callback must return filters, such as lessThan(health.value, 25), not ${filter === null ? "null" : typeof filter}. ` +
          "It runs once over whole columns. For a condition on row values, use an if in a for...of loop, " +
          "find(condition) or count(condition)."
        );
      }
      for(const ref of filter.columns) {
        if(!table.refs.has(ref)) {
          throw new TypeError(
            `Query.where(): column "${ref.name}" does not belong to this query. Use the references passed to the callback.`
          );
        }
        const { compId } = ref as QueryColumnRef;
        if(table.optionalIds.has(compId) && !optionalIds.includes(compId)) optionalIds.push(compId);
      }
      filters.push(filter);
    }
    return new Query<S>(this.world, this.descriptor, this.root, new ColumnFilters(filters, optionalIds));
  }

  /**
   * Yield borrowed SoA column chunks for each matching non-empty archetype.
   *
   * Live-row slicing:
   * - `TypedArray` columns are zero-copy views of the first
   *   `chunk.count * field.stride` elements of the archetype's backing buffers,
   *   never exposing uninitialized capacity past `chunk.count`.
   * - `managed` columns expose the archetype's backing array directly (zero-copy;
   *   JS arrays lack `.subarray`), so `.length` equals archetype capacity and
   *   callers must only index rows `[0, chunk.count)`.
   *
   * Bulk change tracking:
   * - Yielding a chunk marks live rows `[0, chunk.count)` of every present
   *   `mut(...)` component column as changed at `world.changeTick`.
   * - Read-only columns are not marked changed.
   * - Unyielded chunks are not marked until yielded.
   * - Every scan marks, including one that yields a chunk yielded before.
   *
   * Reuse:
   * - Until an archetype's count changes or it grows, later calls yield the same chunk object
   *   for it. A chunk is never changed after it is yielded, so do not assign to it either.
   *
   * Borrowing lifetime:
   * - Returned views borrow the archetype's live backing storage and remain
   *   valid only until the next structural world change that reallocates or
   *   swap-removes rows in that archetype (e.g. spawn past capacity, despawn,
   *   or adding/removing components).
   */
  chunks(): IterableIterator<QueryChunk<S>, void> {
    if(this.columnFilters !== undefined) {
      throw new Error("Query.chunks() is not available on a where() view. Iterate the view instead.");
    }
    if(this.descriptor.hasRowFilters) {
      throw new Error("Query.chunks() does not support row-level filters such as changed(...). Iterate the Query directly instead.");
    }
    const archetypes = this.getMatchingArchetypes();
    const { terms, writeIds, cache } = this.chunkPlan ??= createChunkPlan<S>(this.descriptor.parsedTerms);
    const world = this.world;
    return (function* () {
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        const count = arch.count;
        if(count === 0) continue;
        // Raw column writes bypass cursor setters. Mark only the live rows we lend out.
        for(let i = 0; i < writeIds.length; i++) {
          const id = writeIds[i]!;
          arch.changedTicks.get(id)?.fill(world.changeTick, 0, count);
          arch.bumpComponentRevision(id);
        }
        let chunk = cache.get(arch.entities);
        if(chunk === undefined || chunk.count !== count) {
          chunk = buildChunk<S>(arch, terms, count);
          cache.set(arch.entities, chunk);
        }
        yield chunk;
      }
    })();
  }

  /**
   * Borrow the first matching row until the next `get()`, `first()`, `find()`, `single()`, or
   * structural change. Independent of active `for..of` iteration.
   */
  first(): QueryRow<S> | undefined {
    if(this.columnFilters !== undefined) {
      if(!this.locateSelected(this.columnFilters)) return undefined;
      return this.borrowRow(this.location.arch!, this.location.row);
    }
    const archetypes = this.getMatchingArchetypes();
    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      const c = arch.count;
      if(c === 0) continue;
      const pred = this.rowPredicate(arch);
      if(pred === false) continue;
      if(pred === true) return this.borrowRow(arch, 0);
      for(let r = 0; r < c; r++) {
        if(pred(r)) return this.borrowRow(arch, r);
      }
    }
    return undefined;
  }

  /**
   * Run `condition` on matching entities in storage order, stopping once `limit` of them pass.
   * Returns how many passed. On reaching `limit`, `location` holds the last one.
   */
  private scan(condition: QueryCondition<S>, limit: number): number {
    const archetypes = this.getMatchingArchetypes();
    const columnFilters = this.columnFilters;
    const selection = columnFilters === undefined ? undefined : acquireSelection();
    const conditionPool = this.root.conditionPool;
    // A separate read-only frame, so conditions cannot write or move a borrowed row
    const frame = conditionPool.pop() ?? createCursorFrame<S>(
      this.world,
      this.root.readonlyTerms ??= this.descriptor.parsedTerms.map(term => ({ ...term, mutable: false }))
    );
    const state = frame.state;
    const row = frame.row as ConditionRow<S>;
    let total = 0;
    try {
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        const c = arch.count;
        if(c === 0) continue;
        const pred = this.rowPredicate(arch);
        if(pred === false) continue;
        // Two loops, so that unfiltered queries pay nothing for selections
        if(selection === undefined) {
          bindArchetypeCursors(frame, arch);
          for(let r = 0; r < c; r++) {
            if(pred !== true && !pred(r)) continue;
            state.row = r;
            const pass = condition(row);
            if(pass === true) {
              if(++total === limit) {
                this.location.arch = arch;
                this.location.row = r;
                return total;
              }
            } else if(pass !== false) {
              throw conditionResultError(pass);
            }
          }
        } else {
          const selected = columnFilters!.select(arch, selection);
          if(selected === 0) continue;
          bindArchetypeCursors(frame, arch);
          const rows = selection.rows;
          for(let i = 0; i < selected; i++) {
            const r = rows[i]!;
            if(pred !== true && !pred(r)) continue;
            state.row = r;
            const pass = condition(row);
            if(pass === true) {
              if(++total === limit) {
                this.location.arch = arch;
                this.location.row = r;
                return total;
              }
            } else if(pass !== false) {
              throw conditionResultError(pass);
            }
          }
        }
      }
      return total;
    } finally {
      conditionPool.push(frame);
      if(selection !== undefined) releaseSelection(selection);
    }
  }

  /**
   * Borrow the first row in storage order that passes `condition`, with the same lifetime as
   * `first()`. The condition sees a read-only row, so only writes to the result mark changes.
   */
  find(condition: QueryCondition<S>): QueryRow<S> | undefined {
    if(typeof condition !== "function") {
      throw new Error("Query.find() requires a condition. Use first() for any match.");
    }
    if(this.scan(condition, 1) === 0) return undefined;
    return this.borrowRow(this.location.arch!, this.location.row);
  }

  /**
   * Borrow the sole matching row, throwing if 0 or more than 1 entity matches.
   * Valid until the next `get()`, `first()`, `find()`, `single()`, or structural change.
   * Independent of active `for..of` iteration.
   */
  single(): QueryRow<S> {
    if(this.columnFilters !== undefined) return this.singleSelected(this.columnFilters);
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
          throw singleExceededError();
        }
        found = true;
        matchedArch = arch;
        matchedRow = 0;
        continue;
      }
      const pred = this.rowPredicate(arch);
      if(pred === false) continue;
      if(pred === true) {
        if(found || c > 1) {
          throw singleExceededError();
        }
        found = true;
        matchedArch = arch;
        matchedRow = 0;
        continue;
      }
      for(let r = 0; r < c; r++) {
        if(!pred(r)) continue;
        if(found) {
          throw singleExceededError();
        }
        found = true;
        matchedArch = arch;
        matchedRow = r;
      }
    }

    if(!found || !matchedArch) throw singleMissingError();

    return this.borrowRow(matchedArch, matchedRow);
  }

  /** Number of matching entities, or of those that also pass `condition`. */
  count(condition?: QueryCondition<S>): number {
    if(condition !== undefined) return this.scan(condition, Infinity);
    if(this.columnFilters !== undefined) return this.countSelected(this.columnFilters);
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
      const pred = this.rowPredicate(arch);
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
    if(this.columnFilters !== undefined) return this.locateSelected(this.columnFilters);
    return this.count() > 0;
  }

  entities(): Entity[] {
    const result: Entity[] = [];
    if(this.columnFilters !== undefined) {
      this.visitSelected(this.columnFilters, (arch, row) => {
        result.push(arch.entities[row] as Entity);
        return false;
      });
      return result;
    }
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
      const pred = this.rowPredicate(arch);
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
  * pairs(): IterableIterator<[QueryRow<S>, QueryRow<S>]> {
    const flat: Array<{ arch: Archetype, row: number }> = [];
    if(this.columnFilters === undefined) {
      const archetypes = this.getMatchingArchetypes();
      for(let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!;
        const c = arch.count;
        if(c === 0) continue;
        const pred = this.rowPredicate(arch);
        if(pred === false) continue;
        if(pred === true) {
          for(let r = 0; r < c; r++) flat.push({ arch, row: r });
          continue;
        }
        for(let r = 0; r < c; r++) {
          if(pred(r)) flat.push({ arch, row: r });
        }
      }
    } else {
      this.visitSelected(this.columnFilters, (arch, row) => {
        flat.push({ arch, row });
        return false;
      });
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
}
