// Column filters. A filter callback runs once and returns descriptors over column references.
// For each archetype, compiled kernels then narrow a list of candidate row numbers.

export interface ColumnViews {
  f32: Float32Array,
  f64: Float64Array,
  i32: Int32Array,
  u32: Uint32Array
}

export type ColumnElement = keyof ColumnViews;
export type ColumnView = ColumnViews[ColumnElement];

const COLUMN_REF = Symbol("partsandpatterns.columnRef");
const COLUMN_GROUP = Symbol("partsandpatterns.columnGroup");

/** Stands for a whole column inside a filter callback. It is not a row value. */
export interface ColumnRef<E extends ColumnElement = ColumnElement> {
  readonly [COLUMN_REF]: true,
  readonly element: E,
  /** Element of row 0 within the column's typed array. */
  readonly offset: number,
  /** Elements from one row to the next. */
  readonly stride: number,
  /** Used in error messages, such as `health.value`. */
  readonly name: string
}

// `health.value < 25` inside a filter callback would otherwise be silently false.
function columnToPrimitive(this: ColumnRef, hint: string): string {
  if(hint === "string") return `column ${this.name}`;
  throw new TypeError(
    `"${this.name}" is a whole column, not a row value, so it cannot be compared or used in arithmetic. ` +
    "Return a filter such as lessThan(), or for a condition on row values use an if in a for...of loop, " +
    "find(condition) or count(condition)."
  );
}

export function columnRef<E extends ColumnElement>(element: E, name: string, stride = 1, offset = 0): ColumnRef<E> {
  const ref = { [COLUMN_REF]: true as const, [Symbol.toPrimitive]: columnToPrimitive, element, offset, stride, name };
  return ref;
}

export function isColumnRef(value: unknown): value is ColumnRef {
  return typeof value === "object" && value !== null && COLUMN_REF in value;
}

interface ColumnGroup {
  readonly [COLUMN_GROUP]: { readonly name: string, readonly example: string }
}

function columnGroupError(value: ColumnGroup): TypeError {
  const { name, example } = value[COLUMN_GROUP];
  return new TypeError(`"${name}" is a group of columns, not a column. Use one of them, such as ${example}.`);
}

function columnGroupToPrimitive(this: ColumnGroup, hint: string): string {
  if(hint === "string") return `columns ${this[COLUMN_GROUP].name}`;
  throw columnGroupError(this);
}

/**
 * Mark `parts`, the columns of a composite field such as `transform.position`, so that using the
 * whole where one column belongs fails with a message naming `example`.
 */
export function columnGroup<T extends object>(parts: T, name: string, example: string): T {
  return Object.defineProperties(parts, {
    [COLUMN_GROUP]: { value: { name, example } },
    [Symbol.toPrimitive]: { value: columnGroupToPrimitive }
  });
}

/** Explain a value that is not a column reference, if it is a group of them. */
export function throwIfColumnGroup(value: unknown): void {
  if(typeof value === "object" && value !== null && COLUMN_GROUP in value) {
    throw columnGroupError(value as ColumnGroup);
  }
}

/**
 * Keeps the rows of `selected[0..count)` that pass, compacted in place in the same order, and
 * returns how many it kept. It must not write to any column, so `defineFilter` only accepts
 * columns, which are read-only: `PnpFloat32Column` and the like in C, `Float32Column` and the
 * like from `partsandpatterns/ecs` in TypeScript.
 */
export type FilterKernel<P extends unknown[] = any[]> = (selected: Uint32Array, count: number, ...args: P) => number;

interface ElementByTag {
  Float32Array: "f32",
  Float64Array: "f64",
  Int32Array: "i32",
  Uint32Array: "u32"
}

/** The shape of `Float32Column` and the like, which `math` may not import from `ecs`. */
interface ColumnShape<TData> {
  readonly data: TData,
  readonly offset: number,
  readonly stride: number,
  readonly length: number
}

/** What a filter accepts for one kernel parameter: a column reference for a column, otherwise the scalar. */
export type FilterArg<T> =
  T extends number | boolean | bigint
    ? T
    : T extends ColumnShape<{ readonly [Symbol.toStringTag]: infer Tag extends keyof ElementByTag }>
      ? ColumnRef<ElementByTag[Tag]>
      : never;

export type FilterArgs<P extends unknown[]> = { [K in keyof P]: FilterArg<P[K]> };

// Scalars and columns over data without `set`, which only writable typed arrays have. `any` is left alone.
type IsKernelArg<T> =
  0 extends 1 & T
    ? true
    : T extends number | boolean | bigint
      ? true
      : T extends ColumnShape<infer TData>
        ? TData extends { set(...args: never[]): unknown } ? false : true
        : false;

type ReadonlyColumnsOnly<P extends unknown[]> =
  false extends { [K in keyof P]: IsKernelArg<P[K]> }[number]
    ? { readonly "filter kernels must take read-only columns, such as Float32Column, not views": never }
    : unknown;

export type ColumnResolver = (ref: ColumnRef) => ColumnView;

export interface FilterDescriptor {
  readonly columns: readonly ColumnRef[],
  /** Narrow `selected[0..count)`, the candidates among `rowCount` rows, and return the new count. */
  apply(selected: Uint32Array, count: number, rowCount: number, resolve: ColumnResolver): number
}

/** What a kernel receives for a column. One object per argument, rebound for each archetype. */
interface BoundColumn {
  data: ColumnView,
  readonly offset: number,
  readonly stride: number,
  length: number
}

const UNBOUND = new Float32Array(0);

class KernelFilter implements FilterDescriptor {
  readonly columns: ColumnRef[] = [];
  private readonly slots: number[] = [];
  private readonly kernel: FilterKernel;
  // Column positions hold the BoundColumns of `bound`.
  private readonly args: any[];
  private readonly bound: BoundColumn[] = [];
  private running = false;

  constructor(kernel: FilterKernel, args: unknown[]) {
    this.kernel = kernel;
    this.args = args;
    for(let i = 0; i < args.length; i++) {
      const arg = args[i];
      if(isColumnRef(arg)) {
        this.columns.push(arg);
        this.slots.push(i);
        const column: BoundColumn = { data: UNBOUND, offset: arg.offset, stride: arg.stride, length: 0 };
        this.bound.push(column);
        args[i] = column;
      } else if(typeof arg !== "number" && typeof arg !== "boolean" && typeof arg !== "bigint") {
        throwIfColumnGroup(arg);
        throw new TypeError(`Filter argument ${i + 1} must be a column reference, number, boolean or bigint.`);
      }
    }
  }

  apply(selected: Uint32Array, count: number, rowCount: number, resolve: ColumnResolver): number {
    // A kernel written in TypeScript may run this filter again, which must not rebind its columns.
    // If a kernel throws, `running` stays set and later calls copy: slower, but still correct.
    const running = this.running;
    let args = this.args;
    let bound = this.bound;
    if(running) {
      args = [...args];
      bound = bound.map(column => ({ ...column }));
      for(let i = 0; i < bound.length; i++) args[this.slots[i]!] = bound[i];
    }
    const columns = this.columns;
    const lastRow = rowCount - 1;
    for(let i = 0; i < bound.length; i++) {
      const column = bound[i]!;
      const view = resolve(columns[i]!);
      if(column.offset + lastRow * column.stride >= view.length && rowCount > 0) {
        const rows = Math.max(0, Math.ceil((view.length - column.offset) / column.stride));
        throw new RangeError(`Column "${columns[i]!.name}" has ${rows} rows, expected at least ${rowCount}.`);
      }
      column.data = view;
      column.length = rowCount;
    }
    // Spreading allocates in QuickJS, so the common arities are spelled out.
    const kernel = this.kernel;
    let kept: number;
    this.running = true;
    switch(args.length) {
      case 1: kept = kernel(selected, count, args[0]); break;
      case 2: kept = kernel(selected, count, args[0], args[1]); break;
      case 3: kept = kernel(selected, count, args[0], args[1], args[2]); break;
      case 4: kept = kernel(selected, count, args[0], args[1], args[2], args[3]); break;
      case 5: kept = kernel(selected, count, args[0], args[1], args[2], args[3], args[4]); break;
      case 6: kept = kernel(selected, count, args[0], args[1], args[2], args[3], args[4], args[5]); break;
      case 7: kept = kernel(selected, count, args[0], args[1], args[2], args[3], args[4], args[5], args[6]); break;
      default: kept = kernel(selected, count, ...args);
    }
    this.running = running;
    if(!(kept >= 0 && kept <= count)) {
      throw new RangeError(`Filter kernel returned ${kept} for ${count} candidate rows.`);
    }
    return kept;
  }
}

/**
 * Turn a kernel, usually a function imported from a `.c` file, into a filter. The filter takes
 * a column reference for each column parameter after `selected` and `count`, and a value for
 * each scalar parameter.
 */
export function defineFilter<P extends unknown[]>(
  kernel: FilterKernel<P> & ReadonlyColumnsOnly<P>
): (...args: FilterArgs<P>) => FilterDescriptor {
  return function filter(...args) {
    return new KernelFilter(kernel as unknown as FilterKernel, args as unknown[]);
  };
}

/** A reusable list of passing row numbers: `rows[0..count)`. */
export class RowSelection {
  rows = new Uint32Array(0);
  count = 0;
}

const freeSelections: RowSelection[] = [];

/** Borrow a selection nothing else is using, so that evaluations can nest. */
export function acquireSelection(): RowSelection {
  return freeSelections.pop() ?? new RowSelection();
}

export function releaseSelection(selection: RowSelection): void {
  if(!freeSelections.includes(selection)) freeSelections.push(selection);
}

// identities[n] holds 0 .. 2^n - 1, so a selection is initialised by `set` without a subarray.
const identities: Uint32Array[] = [];

function createIdentity(level: number): Uint32Array {
  const identity = new Uint32Array(2 ** level);
  for(let i = 0; i < identity.length; i++) identity[i] = i;
  return identities[level] = identity;
}

/** Run every filter over rows `0 .. rowCount - 1` and leave the rows that pass all of them in `selection`. */
export function evaluateFilters(
  filters: readonly FilterDescriptor[],
  rowCount: number,
  resolve: ColumnResolver,
  selection: RowSelection
): number {
  let count = rowCount;
  if(count > 0) {
    const level = 32 - Math.clz32(count - 1);
    const identity = identities[level] ?? createIdentity(level);
    if(selection.rows.length < identity.length) selection.rows = new Uint32Array(identity.length);
    const rows = selection.rows;
    rows.set(identity);
    for(let i = 0; i < filters.length && count > 0; i++) {
      count = filters[i]!.apply(rows, count, rowCount, resolve);
    }
  }
  selection.count = count;
  return count;
}

/** Whether `row`, one of `rowCount` rows, passes every filter on its own. */
export function testRow(
  filters: readonly FilterDescriptor[],
  row: number,
  rowCount: number,
  resolve: ColumnResolver,
  selection: RowSelection
): boolean {
  if(selection.rows.length === 0) selection.rows = new Uint32Array(1);
  const rows = selection.rows;
  rows[0] = row;
  let count = 1;
  for(let i = 0; i < filters.length && count > 0; i++) {
    count = filters[i]!.apply(rows, count, rowCount, resolve);
  }
  selection.count = count;
  return count > 0;
}
