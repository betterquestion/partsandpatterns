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
#else
#define FILTER_LOOP static inline
#endif

/*
 * The loops store each candidate and then advance past it only if it passes. kept never exceeds i,
 * so no unread candidate is overwritten, and the cost does not depend on how predictable matches are.
 */

/* Compared in double, like the same condition written in TypeScript. */
FILTER_LOOP uint32_t less_than_loop(
  uint32_t *selected,
  uint32_t count,
  const float *values,
  uint32_t length,
  size_t stride,
  double limit
) {
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected[i];
    if (row >= length) continue;
    selected[kept] = row;
    kept += (double)values[row * stride] < limit;
  }
  return kept;
}

static uint32_t less_than(PnpMutableUint32View selected, uint32_t count, PnpFloat32Column values, double limit) {
  if (count > selected.length) count = selected.length;
  if (values.stride == 1u) return less_than_loop(selected.data, count, values.data, values.length, 1u, limit);
  return less_than_loop(selected.data, count, values.data, values.length, values.stride, limit);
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

static PnpMutableUint32View selected_arg(const PnpArg *args) {
  return (PnpMutableUint32View){ (uint32_t *)args[0].view.data, args[0].view.length };
}

static PnpFloat32Column f32_column_arg(const PnpArg *args, uint32_t index) {
  const PnpRawColumn column = args[index].column;
  return (PnpFloat32Column){ (const float *)column.data, column.length, column.stride };
}

static void less_than_thunk(const PnpArg *args, PnpArg *ret) {
  ret->u32 = less_than(selected_arg(args), args[1].u32, f32_column_arg(args, 2), args[3].f64);
}

static void within_circle_thunk(const PnpArg *args, PnpArg *ret) {
  ret->u32 = within_circle(
    selected_arg(args), args[1].u32, f32_column_arg(args, 2), f32_column_arg(args, 3),
    args[4].f64, args[5].f64, args[6].f64
  );
}

static const uint8_t less_than_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_COLUMN, PNP_TYPE_F64
};

static const uint8_t within_circle_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_COLUMN, PNP_TYPE_F32_COLUMN,
  PNP_TYPE_F64, PNP_TYPE_F64, PNP_TYPE_F64
};

static const PnpExportDesc builtin_filters[] = {
  { BUILTIN_MODULE_ID, "less_than", 4u, less_than_params, (uint8_t)PNP_TYPE_U32, less_than_thunk },
  { BUILTIN_MODULE_ID, "within_circle", 7u, within_circle_params, (uint8_t)PNP_TYPE_U32, within_circle_thunk }
};

const PnpExportDesc *parts_and_patterns_builtin_filter_exports(uint32_t *out_count) {
  *out_count = (uint32_t)(sizeof(builtin_filters) / sizeof(builtin_filters[0]));
  return builtin_filters;
}
