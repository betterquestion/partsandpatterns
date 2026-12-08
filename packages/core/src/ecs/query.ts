import type { Archetype } from "./archetype.ts";
import {
  createCursorView,
  type AnyComponentDef,
  type BoundCursorView,
  type ReadonlyViewOf,
  type StructComponentDef,
  type TagComponentDef,
  type ViewOf
} from "./component.ts";
import type { Entity } from "./entity.ts";
import type { ColumnStorage } from "./fields.ts";
import { isMutMarker, type MutMarker } from "./resource.ts";
import type { World } from "./world.ts";

export interface OptionalTerm<T> {
  readonly __kind: "optional",
  readonly target: T
}

export function optional<T extends AnyComponentDef | MutMarker<StructComponentDef<any, any>>>(target: T): OptionalTerm<T> {
  return { __kind: "optional", target };
}

export type QueryTerm =
  | StructComponentDef<any, any>
  | TagComponentDef
  | MutMarker<StructComponentDef<any, any>>
  | OptionalTerm<StructComponentDef<any, any> | TagComponentDef | MutMarker<StructComponentDef<any, any>>>;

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

function matchesArchetypeFilter(arch: Archetype, filter: QueryFilter): boolean {
  switch(filter.__kind) {
    case "struct":
    case "tag":
      return arch.has(filter.id);
    case "changed":
      return arch.has(filter.component.id);
    case "and":
      for(const f of filter.filters) {
        if(!matchesArchetypeFilter(arch, f)) return false;
      }
      return true;
    case "or":
      for(const f of filter.filters) {
        if(matchesArchetypeFilter(arch, f)) return true;
      }
      return false;
    case "not":
      return !matchesArchetypeFilter(arch, filter.filter);
  }
}

function matchesRowFilter(arch: Archetype, row: number, filter: QueryFilter, lastRunTick: number): boolean {
  switch(filter.__kind) {
    case "struct":
    case "tag":
      return arch.has(filter.id);
    case "changed": {
      const ticks = arch.changedTicks.get(filter.component.id);
      return ticks !== undefined && ticks[row]! > lastRunTick;
    }
    case "and":
      for(const f of filter.filters) {
        if(!matchesRowFilter(arch, row, f, lastRunTick)) return false;
      }
      return true;
    case "or":
      for(const f of filter.filters) {
        if(matchesRowFilter(arch, row, f, lastRunTick)) return true;
      }
      return false;
    case "not":
      return !matchesRowFilter(arch, row, filter.filter, lastRunTick);
  }
}

export interface QueryChunk {
  readonly count: number,
  readonly entities: Float64Array,
  readonly columns: Record<string, Record<string, ColumnStorage> | undefined>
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

interface CursorSlot {
  readonly term: ParsedTerm,
  readonly cursor: BoundCursorView | null
}

function createRowCursors(terms: readonly ParsedTerm[]): { row: Record<string, unknown>, slots: CursorSlot[] } {
  const row: Record<string, unknown> = {};
  const slots: CursorSlot[] = [];
  for(const term of terms) {
    if(term.def.__kind === "struct") {
      const cursor = createCursorView(term.def);
      row[term.key] = cursor.view;
      slots.push({ term, cursor });
    } else {
      row[term.key] = true;
      slots.push({ term, cursor: null });
    }
  }
  return { row, slots };
}

function bindRowCursors(
  slots: readonly CursorSlot[],
  rowObj: Record<string, unknown>,
  arch: Archetype,
  rowIndex: number,
  world: World
): void {
  for(let i = 0; i < slots.length; i++) {
    const { term, cursor } = slots[i]!;
    if(!arch.has(term.def.id)) {
      rowObj[term.key] = undefined;
      continue;
    }
    if(cursor) {
      const cols = arch.columns.get(term.def.id)!;
      const onWrite = term.mutable
        ? () => { arch.markChanged(term.def.id, rowIndex, world.changeTick); }
        : null;
      cursor.bind(cols, rowIndex, onWrite, !term.mutable);
      rowObj[term.key] = cursor.view;
    } else {
      rowObj[term.key] = true;
    }
  }
}

export class Query<S extends QueryShape = QueryShape> implements Iterable<[Entity, QueryRow<S>]> {
  readonly descriptor: QueryDescriptor<S>;
  private readonly world: World;
  private cachedArchetypeVersion = -1;
  private matchingArchetypes: Archetype[] = [];
  private lastRunTick = 0;

  private readonly primaryCursors: { row: Record<string, unknown>, slots: CursorSlot[] };
  private readonly primaryTuple: [Entity, QueryRow<S>];

  constructor(world: World, descriptor: QueryDescriptor<S>) {
    this.world = world;
    this.descriptor = descriptor;
    this.primaryCursors = createRowCursors(descriptor.parsedTerms);
    this.primaryTuple = [0 as Entity, this.primaryCursors.row as QueryRow<S>];
  }

  /** Used by the scheduler to advance this query's change-detection baseline after a system runs. */
  _setLastRunTick(tick: number): void {
    this.lastRunTick = tick;
  }

  private getMatchingArchetypes(): readonly Archetype[] {
    if(this.cachedArchetypeVersion === this.world.archetypeVersion) {
      return this.matchingArchetypes;
    }
    const matched: Archetype[] = [];
    for(const arch of this.world._archetypes()) {
      let ok = true;
      for(const term of this.descriptor.parsedTerms) {
        if(!term.optional && !arch.has(term.def.id)) {
          ok = false;
          break;
        }
      }
      if(!ok) continue;
      for(const filter of this.descriptor.filters) {
        if(!matchesArchetypeFilter(arch, filter)) {
          ok = false;
          break;
        }
      }
      if(ok) matched.push(arch);
    }
    this.matchingArchetypes = matched;
    this.cachedArchetypeVersion = this.world.archetypeVersion;
    return matched;
  }

  private matchesRow(arch: Archetype, row: number): boolean {
    if(!this.descriptor.hasRowFilters) return true;
    for(const filter of this.descriptor.filters) {
      if(!matchesRowFilter(arch, row, filter, this.lastRunTick)) return false;
    }
    return true;
  }

  * [Symbol.iterator](): IterableIterator<[Entity, QueryRow<S>]> {
    const archetypes = this.getMatchingArchetypes();
    const { row: rowObj, slots } = this.primaryCursors;
    const tuple = this.primaryTuple;

    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      const count = arch.count;
      for(let r = 0; r < count; r++) {
        if(!this.matchesRow(arch, r)) continue;
        tuple[0] = arch.entities[r] as Entity;
        bindRowCursors(slots, rowObj, arch, r, this.world);
        yield tuple;
      }
    }
  }

  * chunks(): IterableIterator<QueryChunk> {
    const archetypes = this.getMatchingArchetypes();
    for(let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!;
      if(arch.count === 0) continue;
      const columns: Record<string, Record<string, ColumnStorage> | undefined> = {};
      for(const term of this.descriptor.parsedTerms) {
        if(term.def.__kind === "struct" && arch.has(term.def.id)) {
          columns[term.key] = arch.columns.get(term.def.id);
        } else {
          columns[term.key] = undefined;
        }
      }
      yield {
        count: arch.count,
        entities: arch.entities.subarray(0, arch.count),
        columns
      };
    }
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

    bindRowCursors(this.primaryCursors.slots, this.primaryCursors.row, matchedArch, matchedRow, this.world);
    this.primaryTuple[0] = entity;
    return this.primaryTuple;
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

    const leftCursors = createRowCursors(this.descriptor.parsedTerms);
    const rightCursors = createRowCursors(this.descriptor.parsedTerms);
    const leftTuple: [Entity, QueryRow<S>] = [0 as Entity, leftCursors.row as QueryRow<S>];
    const rightTuple: [Entity, QueryRow<S>] = [0 as Entity, rightCursors.row as QueryRow<S>];
    const pairTuple: [[Entity, QueryRow<S>], [Entity, QueryRow<S>]] = [leftTuple, rightTuple];

    for(let i = 0; i < flat.length; i++) {
      const a = flat[i]!;
      leftTuple[0] = a.arch.entities[a.row] as Entity;
      bindRowCursors(leftCursors.slots, leftCursors.row, a.arch, a.row, this.world);
      for(let j = i + 1; j < flat.length; j++) {
        const b = flat[j]!;
        rightTuple[0] = b.arch.entities[b.row] as Entity;
        bindRowCursors(rightCursors.slots, rightCursors.row, b.arch, b.row, this.world);
        yield pairTuple;
      }
    }
  }
}
