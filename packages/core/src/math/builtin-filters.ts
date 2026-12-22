// Filters whose kernels are compiled into the native host, so games need no C compiler.
// The host is read from its global because `math` may not import `platform`.
import { defineFilter, isColumnRef, type ColumnRef, type FilterDescriptor, type FilterKernel } from "./filter.ts";
import { readVec2X, readVec2Y, type Vec2Like } from "./vec.ts";

const BUILTIN_MODULE_ID = "partsandpatterns:filters";

interface FilterHostGlobal {
  readonly __partsAndPatternsHost?: {
    readonly cModules?: { bind(moduleId: string, name: string): unknown }
  }
}

// `ReadonlyFloat32Array`, which `math` may not import from `ecs`.
type Float32Column = Pick<Float32Array, "length" | typeof Symbol.toStringTag> & { readonly [index: number]: number };

type LessThanParams = [values: Float32Column, limit: number];
type WithinCircleParams = [x: Float32Column, y: Float32Column, centerX: number, centerY: number, radius: number];
type LessThanKernel = FilterKernel<LessThanParams>;
type WithinCircleKernel = FilterKernel<WithinCircleParams>;

function bindKernel(name: string): unknown {
  const cModules = (globalThis as FilterHostGlobal).__partsAndPatternsHost?.cModules;
  if(!cModules) {
    throw new Error(`The built-in "${name}" filter needs the Parts and Patterns native host, and none is available.`);
  }
  return cModules.bind(BUILTIN_MODULE_ID, name);
}

// Bound on first use, so that importing this module needs no host.
let boundLessThan: LessThanKernel | undefined;
let boundWithinCircle: WithinCircleKernel | undefined;

const lessThanFilter = defineFilter<LessThanParams>((selected, count, values, limit) => {
  boundLessThan ??= bindKernel("less_than") as LessThanKernel;
  return boundLessThan(selected, count, values, limit);
});

const withinCircleFilter = defineFilter<WithinCircleParams>((selected, count, x, y, centerX, centerY, radius) => {
  boundWithinCircle ??= bindKernel("within_circle") as WithinCircleKernel;
  return boundWithinCircle(selected, count, x, y, centerX, centerY, radius);
});

function requireFloat32Column(filter: string, ref: ColumnRef): void {
  if(!isColumnRef(ref)) {
    throw new TypeError(`${filter}() expects a column reference, such as health.value, not a ${typeof ref}.`);
  }
  if(ref.element !== "f32") {
    throw new TypeError(`${filter}() only supports f32 columns, and "${ref.name}" is ${ref.element}.`);
  }
  if(ref.stride !== 1) {
    throw new TypeError(`${filter}() does not support strided columns, and "${ref.name}" has stride ${ref.stride}.`);
  }
}

/** Rows where `value < limit`, compared in double as in TypeScript. NaN never matches. */
export function lessThan(values: ColumnRef<"f32", 1>, limit: number): FilterDescriptor {
  requireFloat32Column("lessThan", values);
  return lessThanFilter(values, limit);
}

/**
 * Rows whose point is inside the circle or on its edge. NaN never matches. `center` and
 * `radius` are read now, not when rows are filtered. A negative radius throws.
 */
export function withinCircle(
  x: ColumnRef<"f32", 1>,
  y: ColumnRef<"f32", 1>,
  center: Vec2Like,
  radius: number
): FilterDescriptor {
  requireFloat32Column("withinCircle", x);
  requireFloat32Column("withinCircle", y);
  if(radius < 0) {
    throw new RangeError(`withinCircle() radius must not be negative, got ${radius}.`);
  }
  return withinCircleFilter(x, y, readVec2X(center), readVec2Y(center), radius);
}
