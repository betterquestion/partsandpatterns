/*
 * Kernels behind the built-in column filters in partsandpatterns/math. Each keeps the passing
 * rows of selected[0..count), compacted in place, and returns how many it kept.
 */
#include "host_internal.h"
#include "partsandpatterns_c_abi.h"

#define BUILTIN_MODULE_ID "partsandpatterns:filters"

/* Compared in double, like the same condition written in TypeScript. */
static uint32_t less_than(PnpMutableUint32View selected, uint32_t count, PnpFloat32View values, double limit) {
  if (count > selected.length) count = selected.length;
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected.data[i];
    if (row < values.length && (double)values.data[row] < limit) selected.data[kept++] = row;
  }
  return kept;
}

/* Computed in double, so that the edge agrees with the same condition written in TypeScript. */
static uint32_t within_circle(
  PnpMutableUint32View selected,
  uint32_t count,
  PnpFloat32View x,
  PnpFloat32View y,
  double center_x,
  double center_y,
  double radius
) {
  if (count > selected.length) count = selected.length;
  const double radius_squared = radius * radius;
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected.data[i];
    if (row >= x.length || row >= y.length) continue;
    const double dx = (double)x.data[row] - center_x;
    const double dy = (double)y.data[row] - center_y;
    if (dx * dx + dy * dy <= radius_squared) selected.data[kept++] = row;
  }
  return kept;
}

static PnpMutableUint32View selected_arg(const PnpArg *args) {
  return (PnpMutableUint32View){ (uint32_t *)args[0].view.data, args[0].view.length };
}

static PnpFloat32View f32_arg(const PnpArg *args, uint32_t index) {
  return (PnpFloat32View){ (const float *)args[index].view.data, args[index].view.length };
}

static void less_than_thunk(const PnpArg *args, PnpArg *ret) {
  ret->u32 = less_than(selected_arg(args), args[1].u32, f32_arg(args, 2), args[3].f64);
}

static void within_circle_thunk(const PnpArg *args, PnpArg *ret) {
  ret->u32 = within_circle(
    selected_arg(args), args[1].u32, f32_arg(args, 2), f32_arg(args, 3),
    args[4].f64, args[5].f64, args[6].f64
  );
}

static const uint8_t less_than_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_VIEW, PNP_TYPE_F64
};

static const uint8_t within_circle_params[] = {
  PNP_TYPE_MUT_U32_VIEW, PNP_TYPE_U32, PNP_TYPE_F32_VIEW, PNP_TYPE_F32_VIEW,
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
