// Column filters. A filter callback runs once and returns descriptors over column references.
// For each archetype, compiled kernels then narrow a list of candidate row numbers.

export interface ColumnViews {
  f32: Float32Array,
  f64: Float64Array,
  i8: Int8Array,
  u8: Uint8Array,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
  i64: BigInt64Array,
  u64: BigUint64Array
}

export type ColumnElement = keyof ColumnViews;
export type ColumnView = ColumnViews[ColumnElement];

const COLUMN_REF = Symbol("partsandpatterns.columnRef");

/** Stands for a whole column inside a filter callback. It is not a row value. */
export interface ColumnRef<E extends ColumnElement = ColumnElement, S extends number = number> {
  readonly [COLUMN_REF]: true,
  readonly element: E,
  /** Elements per row. */
  readonly stride: S,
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

export function columnRef<E extends ColumnElement, S extends number = 1>(
  element: E,
  name: string,
  stride: S = 1 as S
): ColumnRef<E, S> {
  const ref = { [COLUMN_REF]: true as const, [Symbol.toPrimitive]: columnToPrimitive, element, stride, name };
  return ref;
}

export function isColumnRef(value: unknown): value is ColumnRef {
  return typeof value === "object" && value !== null && COLUMN_REF in value;
}

/**
 * Keeps the rows of `selected[0..count)` that pass, compacted in place in the same order, and
 * returns how many it kept. It must not write to any column, so `defineFilter` only accepts
 * read-only column parameters: a `const` view in C, a `Readonly*Array` in TypeScript.
 */
export type FilterKernel<P extends unknown[] = any[]> = (selected: Uint32Array, count: number, ...args: P) => number;

interface ElementByTag {
  Float32Array: "f32",
  Float64Array: "f64",
  Int8Array: "i8",
  Uint8Array: "u8",
  Int16Array: "i16",
  Uint16Array: "u16",
  Int32Array: "i32",
  Uint32Array: "u32",
  BigInt64Array: "i64",
  BigUint64Array: "u64"
}

/** What a filter accepts for one kernel parameter: a column for a view, otherwise the scalar. */
export type FilterArg<T> =
  T extends number | boolean | bigint
    ? T
    : T extends { readonly [Symbol.toStringTag]: infer Tag extends keyof ElementByTag }
      ? ColumnRef<ElementByTag[Tag], 1>
      : never;

export type FilterArgs<P extends unknown[]> = { [K in keyof P]: FilterArg<P[K]> };

// Only writable typed arrays have `set`. `any` is left alone.
type IsWritableColumn<T> =
  0 extends 1 & T
    ? false
    : T extends { set(...args: never[]): unknown } ? true : false;

type ReadonlyColumnsOnly<P extends unknown[]> =
  true extends { [K in keyof P]: IsWritableColumn<P[K]> }[number]
    ? { readonly "filter kernels must take read-only column views": never }
    : unknown;

export type ColumnResolver = (ref: ColumnRef) => ColumnView;

export interface FilterDescriptor {
  readonly columns: readonly ColumnRef[],
  /** Narrow `selected[0..count)`, the candidates among `rowCount` rows, and return the new count. */
  apply(selected: Uint32Array, count: number, rowCount: number, resolve: ColumnResolver): number
}

class KernelFilter implements FilterDescriptor {
  readonly columns: ColumnRef[] = [];
  private readonly slots: number[] = [];
  private readonly kernel: FilterKernel;
  // Column positions are overwritten with each archetype's views before the kernel runs.
  private readonly args: any[];

  constructor(kernel: FilterKernel, args: unknown[]) {
    this.kernel = kernel;
    this.args = args;
    for(let i = 0; i < args.length; i++) {
      const arg = args[i];
      if(isColumnRef(arg)) {
        if(arg.stride !== 1) {
          throw new TypeError(`Column "${arg.name}" is strided (stride ${arg.stride}). Filters only read tightly packed columns.`);
        }
        this.columns.push(arg);
        this.slots.push(i);
      } else if(typeof arg !== "number" && typeof arg !== "boolean" && typeof arg !== "bigint") {
        throw new TypeError(`Filter argument ${i + 1} must be a column reference, number, boolean or bigint.`);
      }
    }
  }

  apply(selected: Uint32Array, count: number, rowCount: number, resolve: ColumnResolver): number {
    const args = this.args;
    for(let i = 0; i < this.slots.length; i++) {
      const ref = this.columns[i]!;
      const view = resolve(ref);
      if(view.length < rowCount) {
        throw new RangeError(`Column "${ref.name}" has ${view.length} rows, expected at least ${rowCount}.`);
      }
      args[this.slots[i]!] = view;
    }
    // Spreading allocates in QuickJS, so the common arities are spelled out.
    const kernel = this.kernel;
    let kept: number;
    switch(args.length) {
      case 1: kept = kernel(selected, count, args[0]); break;
      case 2: kept = kernel(selected, count, args[0], args[1]); break;
      case 3: kept = kernel(selected, count, args[0], args[1], args[2]); break;
      case 4: kept = kernel(selected, count, args[0], args[1], args[2], args[3]); break;
      case 5: kept = kernel(selected, count, args[0], args[1], args[2], args[3], args[4]); break;
      case 6: kept = kernel(selected, count, args[0], args[1], args[2], args[3], args[4], args[5]); break;
      default: kept = kernel(selected, count, ...args);
    }
    if(!(kept >= 0 && kept <= count)) {
      throw new RangeError(`Filter kernel returned ${kept} for ${count} candidate rows.`);
    }
    return kept;
  }
}

/**
 * Turn a kernel, usually a function imported from a `.c` file, into a filter. The filter takes
 * a column reference for each view parameter after `selected` and `count`, and a value for each
 * scalar parameter.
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
