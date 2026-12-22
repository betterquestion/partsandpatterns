// Filters whose kernels are compiled into the native host, so games need no C compiler.
// The host is read from its global because `math` may not import `platform`.
import type { Rect } from "./bounds.ts";
import {
  defineFilter,
  isColumnRef,
  throwIfColumnGroup,
  type ColumnElement,
  type ColumnRef,
  type FilterDescriptor,
  type FilterKernel
} from "./filter.ts";
import { readVec2X, readVec2Y, readVec3X, readVec3Y, readVec3Z, type Vec2Like, type Vec3Like } from "./vec.ts";

const BUILTIN_MODULE_ID = "partsandpatterns:filters";

interface FilterHostGlobal {
  readonly __partsAndPatternsHost?: {
    readonly cModules?: { bind(moduleId: string, name: string): unknown }
  }
}

// `Float32Column` and the like, which `math` may not import from `ecs`.
interface Column<TData extends Float32Array | Float64Array | Int32Array | Uint32Array> {
  readonly data: Pick<TData, typeof Symbol.toStringTag> & { readonly [index: number]: number },
  readonly offset: number,
  readonly stride: number,
  readonly length: number
}
type Float32Column = Column<Float32Array>;
type NumberColumn = Column<Float32Array | Float64Array | Int32Array | Uint32Array>;

/** `max` is only read by `between`, for which `limit` is the minimum. */
type CompareParams = [values: NumberColumn, limit: number, max: number, comparison: number];
type LessThanParams = [values: Float32Column, limit: number];
type WithinCircleParams = [x: Float32Column, y: Float32Column, centerX: number, centerY: number, radius: number];
type WithinRectParams = [
  x: Float32Column,
  y: Float32Column,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
];
type WithinSphereParams = [
  x: Float32Column,
  y: Float32Column,
  z: Float32Column,
  centerX: number,
  centerY: number,
  centerZ: number,
  radius: number
];

// Indexed by the values of `Comparison` in c_builtin_filters.c.
const COMPARISONS = ["less_than", "at_most", "greater_than", "at_least", "equal_to", "between"] as const;
const LESS_THAN = 0;
const AT_MOST = 1;
const GREATER_THAN = 2;
const AT_LEAST = 3;
const EQUAL_TO = 4;
const BETWEEN = 5;

function bindKernel(name: string, filter: string): unknown {
  const cModules = (globalThis as FilterHostGlobal).__partsAndPatternsHost?.cModules;
  if(!cModules) {
    throw new Error(`The built-in "${filter}" filter needs the Parts and Patterns native host, and none is available.`);
  }
  return cModules.bind(BUILTIN_MODULE_ID, name);
}

// Kernels are bound on first use, so that importing this module needs no host.
function compareFilter(element: ColumnElement) {
  let bound: FilterKernel<CompareParams> | undefined;
  return defineFilter<CompareParams>((selected, count, values, limit, max, comparison) => {
    bound ??= bindKernel(`compare_${element}`, COMPARISONS[comparison]!) as FilterKernel<CompareParams>;
    return bound(selected, count, values, limit, max, comparison);
  });
}

const compareFilters = {
  f32: compareFilter("f32"),
  f64: compareFilter("f64"),
  i32: compareFilter("i32"),
  u32: compareFilter("u32")
};

let boundLessThan: FilterKernel<LessThanParams> | undefined;
let boundWithinCircle: FilterKernel<WithinCircleParams> | undefined;
let boundWithinRect: FilterKernel<WithinRectParams> | undefined;
let boundWithinSphere: FilterKernel<WithinSphereParams> | undefined;

// The common case, with a kernel that is cheaper to call than the general one.
const lessThanF32Filter = defineFilter<LessThanParams>((selected, count, values, limit) => {
  boundLessThan ??= bindKernel("less_than", "less_than") as FilterKernel<LessThanParams>;
  return boundLessThan(selected, count, values, limit);
});

const withinCircleFilter = defineFilter<WithinCircleParams>((selected, count, x, y, centerX, centerY, radius) => {
  boundWithinCircle ??= bindKernel("within_circle", "within_circle") as FilterKernel<WithinCircleParams>;
  return boundWithinCircle(selected, count, x, y, centerX, centerY, radius);
});

const withinRectFilter = defineFilter<WithinRectParams>((selected, count, x, y, minX, minY, maxX, maxY) => {
  boundWithinRect ??= bindKernel("within_rect", "within_rect") as FilterKernel<WithinRectParams>;
  return boundWithinRect(selected, count, x, y, minX, minY, maxX, maxY);
});

const withinSphereFilter = defineFilter<WithinSphereParams>(
  (selected, count, x, y, z, centerX, centerY, centerZ, radius) => {
    boundWithinSphere ??= bindKernel("within_sphere", "within_sphere") as FilterKernel<WithinSphereParams>;
    return boundWithinSphere(selected, count, x, y, z, centerX, centerY, centerZ, radius);
  }
);

function requireColumn(filter: string, ref: ColumnRef): void {
  if(!isColumnRef(ref)) {
    throwIfColumnGroup(ref);
    throw new TypeError(`${filter}() expects a column reference, such as health.value, not a ${typeof ref}.`);
  }
}

function requireFloat32Column(filter: string, ref: ColumnRef): void {
  requireColumn(filter, ref);
  if(ref.element !== "f32") {
    throw new TypeError(`${filter}() only supports f32 columns, and "${ref.name}" is ${ref.element}.`);
  }
}

function requireRadius(filter: string, radius: number): void {
  if(radius < 0) {
    throw new RangeError(`${filter}() radius must not be negative, got ${radius}.`);
  }
}

function compare(
  filter: string,
  values: ColumnRef,
  limit: number,
  max: number,
  comparison: number
): FilterDescriptor {
  requireColumn(filter, values);
  return compareFilters[values.element](values, limit, max, comparison);
}

/** Rows where `value < limit`, compared in double as in TypeScript. NaN never matches. */
export function lessThan(values: ColumnRef, limit: number): FilterDescriptor {
  requireColumn("lessThan", values);
  if(values.element === "f32") return lessThanF32Filter(values as ColumnRef<"f32">, limit);
  return compare("lessThan", values, limit, 0, LESS_THAN);
}

/** Rows where `value <= limit`, compared in double as in TypeScript. NaN never matches. */
export function atMost(values: ColumnRef, limit: number): FilterDescriptor {
  return compare("atMost", values, limit, 0, AT_MOST);
}

/** Rows where `value > limit`, compared in double as in TypeScript. NaN never matches. */
export function greaterThan(values: ColumnRef, limit: number): FilterDescriptor {
  return compare("greaterThan", values, limit, 0, GREATER_THAN);
}

/** Rows where `value >= limit`, compared in double as in TypeScript. NaN never matches. */
export function atLeast(values: ColumnRef, limit: number): FilterDescriptor {
  return compare("atLeast", values, limit, 0, AT_LEAST);
}

/**
 * Rows where `value === wanted`, as in TypeScript. An f32 column holds `wanted` rounded to f32,
 * so `equalTo(x, 0.7)` does not match a stored 0.7: pass `Math.fround(0.7)`.
 */
export function equalTo(values: ColumnRef, wanted: number): FilterDescriptor {
  return compare("equalTo", values, wanted, 0, EQUAL_TO);
}

/** Rows where `value >= min && value <= max`. NaN never matches, and `min > max` matches nothing. */
export function between(values: ColumnRef, min: number, max: number): FilterDescriptor {
  return compare("between", values, min, max, BETWEEN);
}

/**
 * Rows whose point is inside the circle or on its edge. NaN never matches. `center` and
 * `radius` are read now, not when rows are filtered. A negative radius throws.
 */
export function withinCircle(
  x: ColumnRef<"f32">,
  y: ColumnRef<"f32">,
  center: Vec2Like,
  radius: number
): FilterDescriptor {
  requireFloat32Column("withinCircle", x);
  requireFloat32Column("withinCircle", y);
  requireRadius("withinCircle", radius);
  return withinCircleFilter(x, y, readVec2X(center), readVec2Y(center), radius);
}

/**
 * Rows whose point `area` contains, edges included, as `Rect.containsPoint` decides. NaN never
 * matches, and neither does anything when the width or height is negative. `area` is read now,
 * not when rows are filtered.
 */
export function withinRect(
  x: ColumnRef<"f32">,
  y: ColumnRef<"f32">,
  area: Readonly<Pick<Rect, "x" | "y" | "width" | "height">>
): FilterDescriptor {
  requireFloat32Column("withinRect", x);
  requireFloat32Column("withinRect", y);
  return withinRectFilter(x, y, area.x, area.y, area.x + area.width, area.y + area.height);
}

/**
 * Rows whose point is inside the sphere or on its surface. NaN never matches. `center` and
 * `radius` are read now, not when rows are filtered. A negative radius throws.
 */
export function withinSphere(
  x: ColumnRef<"f32">,
  y: ColumnRef<"f32">,
  z: ColumnRef<"f32">,
  center: Vec3Like,
  radius: number
): FilterDescriptor {
  requireFloat32Column("withinSphere", x);
  requireFloat32Column("withinSphere", y);
  requireFloat32Column("withinSphere", z);
  requireRadius("withinSphere", radius);
  return withinSphereFilter(x, y, z, readVec3X(center), readVec3Y(center), readVec3Z(center), radius);
}
