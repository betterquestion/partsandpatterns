/*
 * Kernels behind the built-in column filters in partsandpatterns/math. Each keeps the passing
 * rows of selected[0..count), compacted in place, and returns how many it kept.
 */
#include "host_internal.h"
#include "partsandpatterns_c_abi.h"

#define BUILTIN_MODULE_ID "partsandpatterns:filters"

/* Inlined into each caller, so that a constant stride of 1 compiles to a tightly packed loop. */
#if defined(__GNUC__) || defined(__clang__)
#define FILTER_LOOP static inline __attribute__((always_inline))
#elif defined(_MSC_VER)
#define FILTER_LOOP static __forceinline
#else
#define FILTER_LOOP static inline
#endif

/*
 * The loops store each candidate and then advance past it only if it passes. kept never exceeds i,
 * so no unread candidate is overwritten, and the cost does not depend on how predictable matches are.
 */

/* The values match those in builtin-filters.ts. */
typedef enum Comparison {
  COMPARE_LESS_THAN,
  COMPARE_AT_MOST,
  COMPARE_GREATER_THAN,
  COMPARE_AT_LEAST,
  COMPARE_EQUAL_TO,
  COMPARE_BETWEEN
} Comparison;

/* Every column element converts to double exactly, as it does when TypeScript reads it. */
FILTER_LOOP double value_at(const void *data, size_t index, PnpValueKind type) {
  switch (type) {
    case PNP_TYPE_F64_COLUMN: return ((const double *)data)[index];
    case PNP_TYPE_I32_COLUMN: return ((const int32_t *)data)[index];
    case PNP_TYPE_U32_COLUMN: return ((const uint32_t *)data)[index];
    default: return ((const float *)data)[index];
  }
}

/* `max` is only read by BETWEEN, for which `limit` is the minimum. NaN never passes. */
FILTER_LOOP bool passes(double value, Comparison comparison, double limit, double max) {
  switch (comparison) {
    case COMPARE_LESS_THAN: return value < limit;
    case COMPARE_AT_MOST: return value <= limit;
    case COMPARE_GREATER_THAN: return value > limit;
    case COMPARE_AT_LEAST: return value >= limit;
    case COMPARE_EQUAL_TO: return value == limit;
    default: return (value >= limit) & (value <= max);
  }
}

FILTER_LOOP uint32_t compare_loop(
  uint32_t *selected,
  uint32_t count,
  PnpRawColumn column,
  PnpValueKind type,
  size_t stride,
  Comparison comparison,
  double limit,
  double max
) {
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected[i];
    if (row >= column.length) continue;
    selected[kept] = row;
    kept += passes(value_at(column.data, row * stride, type), comparison, limit, max);
  }
  return kept;
}

/*
 * Switches once per call, so that each loop is compiled for one constant element type, stride and
 * comparison and none of them is tested per row.
 */
FILTER_LOOP uint32_t compare_by(
  uint32_t *selected,
  uint32_t count,
  PnpRawColumn column,
  PnpValueKind type,
  size_t stride,
  uint32_t comparison,
  double limit,
  double max
) {
#define COMPARE(which) compare_loop(selected, count, column, type, stride, which, limit, max)
  switch (comparison) {
    case COMPARE_LESS_THAN: return COMPARE(COMPARE_LESS_THAN);
    case COMPARE_AT_MOST: return COMPARE(COMPARE_AT_MOST);
    case COMPARE_GREATER_THAN: return COMPARE(COMPARE_GREATER_THAN);
    case COMPARE_AT_LEAST: return COMPARE(COMPARE_AT_LEAST);
    case COMPARE_EQUAL_TO: return COMPARE(COMPARE_EQUAL_TO);
    case COMPARE_BETWEEN: return COMPARE(COMPARE_BETWEEN);
    default: return 0;
  }
#undef COMPARE
}

/* Computed in double, so that the edge agrees with the same condition written in TypeScript. */
FILTER_LOOP uint32_t within_circle_loop(
  uint32_t *selected,
  uint32_t count,
  PnpFloat32Column x,
  size_t x_stride,
  PnpFloat32Column y,
  size_t y_stride,
  double center_x,
  double center_y,
  double radius
) {
  const double radius_squared = radius * radius;
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected[i];
    if (row >= x.length || row >= y.length) continue;
    const double dx = (double)x.data[row * x_stride] - center_x;
    const double dy = (double)y.data[row * y_stride] - center_y;
    selected[kept] = row;
    kept += dx * dx + dy * dy <= radius_squared;
  }
  return kept;
}

static uint32_t within_circle(
  PnpMutableUint32View selected,
  uint32_t count,
  PnpFloat32Column x,
  PnpFloat32Column y,
  double center_x,
  double center_y,
  double radius
) {
  if (count > selected.length) count = selected.length;
  if (x.stride == 1u && y.stride == 1u) {
    return within_circle_loop(selected.data, count, x, 1u, y, 1u, center_x, center_y, radius);
  }
  return within_circle_loop(selected.data, count, x, x.stride, y, y.stride, center_x, center_y, radius);
}

/* Inclusive, like Rect.containsPoint in TypeScript. */
FILTER_LOOP uint32_t within_rect_loop(
  uint32_t *selected,
  uint32_t count,
  PnpFloat32Column x,
  size_t x_stride,
  PnpFloat32Column y,
  size_t y_stride,
  double min_x,
  double min_y,
  double max_x,
  double max_y
) {
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected[i];
    if (row >= x.length || row >= y.length) continue;
    const double px = x.data[row * x_stride];
    const double py = y.data[row * y_stride];
    selected[kept] = row;
    kept += (px >= min_x) & (px <= max_x) & (py >= min_y) & (py <= max_y);
  }
  return kept;
}

static uint32_t within_rect(
  PnpMutableUint32View selected,
  uint32_t count,
  PnpFloat32Column x,
  PnpFloat32Column y,
  double min_x,
  double min_y,
  double max_x,
  double max_y
) {
  if (count > selected.length) count = selected.length;
  if (x.stride == 1u && y.stride == 1u) {
    return within_rect_loop(selected.data, count, x, 1u, y, 1u, min_x, min_y, max_x, max_y);
  }
  return within_rect_loop(selected.data, count, x, x.stride, y, y.stride, min_x, min_y, max_x, max_y);
}

FILTER_LOOP uint32_t within_sphere_loop(
  uint32_t *selected,
  uint32_t count,
  PnpFloat32Column x,
  size_t x_stride,
  PnpFloat32Column y,
  size_t y_stride,
  PnpFloat32Column z,
  size_t z_stride,
  double center_x,
  double center_y,
  double center_z,
  double radius
) {
  const double radius_squared = radius * radius;
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected[i];
    if (row >= x.length || row >= y.length || row >= z.length) continue;
    const double dx = (double)x.data[row * x_stride] - center_x;
    const double dy = (double)y.data[row * y_stride] - center_y;
    const double dz = (double)z.data[row * z_stride] - center_z;
    selected[kept] = row;
    kept += dx * dx + dy * dy + dz * dz <= radius_squared;
  }
  return kept;
}

static uint32_t within_sphere(
  PnpMutableUint32View selected,
  uint32_t count,
  PnpFloat32Column x,
  PnpFloat32Column y,
  PnpFloat32Column z,
  double center_x,
  double center_y,
  double center_z,
  double radius
) {
  if (count > selected.length) count = selected.length;
  if (x.stride == 1u && y.stride == 1u && z.stride == 1u) {
    return within_sphere_loop(selected.data, count, x, 1u, y, 1u, z, 1u, center_x, center_y, center_z, radius);
  }
  return within_sphere_loop(
    selected.data, count, x, x.stride, y, y.stride, z, z.stride, center_x, center_y, center_z, radius
  );
}

static PnpMutableUint32View selected_arg(const PnpArg *args) {
  return (PnpMutableUint32View){ (uint32_t *)args[0].view.data, args[0].view.length };
}

static PnpFloat32Column f32_column_arg(const PnpArg *args, uint32_t index) {
  const PnpRawColumn column = args[index].column;
  return (PnpFloat32Column){ (const float *)column.data, column.length, column.stride };
}

FILTER_LOOP void compare_thunk(const PnpArg *args, PnpArg *ret, PnpValueKind type) {
  const PnpMutableUint32View selected = selected_arg(args);
  const uint32_t count = args[1].u32 > selected.length ? selected.length : args[1].u32;
  const PnpRawColumn column = args[2].column;
  const double limit = args[3].f64;
  const double max = args[4].f64;
  const uint32_t comparison = args[5].u32;
  if (column.stride == 1u) {
    ret->u32 = compare_by(selected.data, count, column, type, 1u, comparison, limit, max);
  } else {
    ret->u32 = compare_by(selected.data, count, column, type, column.stride, comparison, limit, max);
  }
}

/*
 * lessThan on f32 columns has a kernel of its own: without a maximum and a comparison to marshal,
 * it costs less to call, which shows when entities are spread over many small archetypes.
 */
static void less_than_thunk(const PnpArg *args, PnpArg *ret) {
  const PnpMutableUint32View selected = selected_arg(args);
  const uint32_t count = args[1].u32 > selected.length ? selected.length : args[1].u32;
  const PnpRawColumn column = args[2].column;
  const double limit = args[3].f64;
  if (column.stride == 1u) {
    ret->u32 = compare_loop(selected.data, count, column, PNP_TYPE_F32_COLUMN, 1u, COMPARE_LESS_THAN, limit, 0);
  } else {
    ret->u32 = compare_loop(
      selected.data, count, column, PNP_TYPE_F32_COLUMN, column.stride, COMPARE_LESS_THAN, limit, 0
    );
  }
}

static void compare_f32_thunk(const PnpArg *args, PnpArg *ret) {
  compare_thunk(args, ret, PNP_TYPE_F32_COLUMN);
}

static void compare_f64_thunk(const PnpArg *args, PnpArg *ret) {
  compare_thunk(args, ret, PNP_TYPE_F64_COLUMN);
}

static void compare_i32_thunk(const PnpArg *args, PnpArg *ret) {
  compare_thunk(args, ret, PNP_TYPE_I32_COLUMN);
}

static void compare_u32_thunk(const PnpArg *args, PnpArg *ret) {
  compare_thunk(args, ret, PNP_TYPE_U32_COLUMN);
}

static void within_circle_thunk(const PnpArg *args, PnpArg *ret) {
  ret->u32 = within_circle(
    selected_arg(args), args[1].u32, f32_column_arg(args, 2), f32_column_arg(args, 3),
    args[4].f64, args[5].f64, args[6].f64
  );
}

static void within_rect_thunk(const PnpArg *args, PnpArg *ret) {
  ret->u32 = within_rect(
    selected_arg(args), args[1].u32, f32_column_arg(args, 2), f32_column_arg(args, 3),
    args[4].f64, args[5].f64, args[6].f64, args[7].f64
  );
}

static void within_sphere_thunk(const PnpArg *args, PnpArg *ret) {
  ret->u32 = within_sphere(
    selected_arg(args), args[1].u32, f32_column_arg(args, 2), f32_column_arg(args, 3), f32_column_arg(args, 4),
    args[5].f64, args[6].f64, args[7].f64, args[8].f64
  );
}

#define COMPARE_PARAMS(column_type) \
  { PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, column_type, PNP_TYPE_F64, PNP_TYPE_F64, PNP_TYPE_U32 }

static const uint8_t compare_f32_params[] = COMPARE_PARAMS(PNP_TYPE_F32_COLUMN);
static const uint8_t compare_f64_params[] = COMPARE_PARAMS(PNP_TYPE_F64_COLUMN);
static const uint8_t compare_i32_params[] = COMPARE_PARAMS(PNP_TYPE_I32_COLUMN);
static const uint8_t compare_u32_params[] = COMPARE_PARAMS(PNP_TYPE_U32_COLUMN);

static const uint8_t less_than_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_COLUMN, PNP_TYPE_F64
};

static const uint8_t within_circle_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_COLUMN, PNP_TYPE_F32_COLUMN,
  PNP_TYPE_F64, PNP_TYPE_F64, PNP_TYPE_F64
};

static const uint8_t within_rect_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_COLUMN, PNP_TYPE_F32_COLUMN,
  PNP_TYPE_F64, PNP_TYPE_F64, PNP_TYPE_F64, PNP_TYPE_F64
};

static const uint8_t within_sphere_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_COLUMN, PNP_TYPE_F32_COLUMN, PNP_TYPE_F32_COLUMN,
  PNP_TYPE_F64, PNP_TYPE_F64, PNP_TYPE_F64, PNP_TYPE_F64
};

static const PnpExportDesc builtin_filters[] = {
  { BUILTIN_MODULE_ID, "less_than", 4u, less_than_params, (uint8_t)PNP_TYPE_U32, less_than_thunk },
  { BUILTIN_MODULE_ID, "compare_f32", 6u, compare_f32_params, (uint8_t)PNP_TYPE_U32, compare_f32_thunk },
  { BUILTIN_MODULE_ID, "compare_f64", 6u, compare_f64_params, (uint8_t)PNP_TYPE_U32, compare_f64_thunk },
  { BUILTIN_MODULE_ID, "compare_i32", 6u, compare_i32_params, (uint8_t)PNP_TYPE_U32, compare_i32_thunk },
  { BUILTIN_MODULE_ID, "compare_u32", 6u, compare_u32_params, (uint8_t)PNP_TYPE_U32, compare_u32_thunk },
  { BUILTIN_MODULE_ID, "within_circle", 7u, within_circle_params, (uint8_t)PNP_TYPE_U32, within_circle_thunk },
  { BUILTIN_MODULE_ID, "within_rect", 8u, within_rect_params, (uint8_t)PNP_TYPE_U32, within_rect_thunk },
  { BUILTIN_MODULE_ID, "within_sphere", 9u, within_sphere_params, (uint8_t)PNP_TYPE_U32, within_sphere_thunk }
};

const PnpExportDesc *parts_and_patterns_builtin_filter_exports(uint32_t *out_count) {
  *out_count = (uint32_t)(sizeof(builtin_filters) / sizeof(builtin_filters[0]));
  return builtin_filters;
}
