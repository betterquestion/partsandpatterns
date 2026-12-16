#include "host_internal.h"
#include <math.h>

// Compact surviving row indices and per-camera visibility masks. The caller
// retains offscreen casters for the shadow pass and resolves managed materials.
static JSValue extract_meshes(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 8) return JS_ThrowTypeError(ctx, "Expected mesh columns, bounds and camera data");
  uint32_t count;
  if (JS_ToUint32(ctx, &count, argv[0])) return JS_EXCEPTION;
  const bool casters = JS_ToBool(ctx, argv[1]) > 0;
  JSValue refs[6], result = JS_EXCEPTION;
  size_t n[6], held = 0;
  const void *data[6];
  for (; held < 6; ++held) {
    JSValueConst arg = argv[2 + held];
    if (held < 3) data[held] = get_f32_view(ctx, arg, &refs[held], &n[held]);
    else if (held == 3) data[held] = get_u8_view(ctx, arg, &refs[held], &n[held]);
    else data[held] = get_u32_view(ctx, arg, &refs[held], &n[held]);
    if (!data[held]) goto done;
  }
  if (count > n[0]/16 || count > n[1]/4 || n[2] % 24 || n[2]/24 > 32 ||
      count > n[3] || count > n[4]/2 || n[5] != n[2]/24) {
    result = JS_ThrowRangeError(ctx, "Invalid mesh extraction column lengths");
    goto done;
  }
  const float *matrices = data[0], *planes = data[2];
  float *bounds = (float *)data[1];
  const uint8_t *visible = data[3];
  uint32_t *rows = (uint32_t *)data[4];
  const uint32_t *camera_layers = data[5];
  uint32_t written = 0;
  for (size_t row = 0; row < count; ++row) {
    float *b = bounds + row * 4;
    if (!visible[row] || b[3] < 0) continue;
    const float *m = matrices + row * 16;
    const double x = b[0], y = b[1], z = b[2];
    double center[3], largest = 0;
    for (int i = 0; i < 3; ++i) {
      center[i] = x*m[i] + y*m[i+4] + z*m[i+8] + m[i+12];
      const float *axis = m + i*4;
      double scale = (double)axis[0]*axis[0] + (double)axis[1]*axis[1] + (double)axis[2]*axis[2];
      if (scale > largest) largest = scale;
    }
    const double radius = b[3] * sqrt(largest);
    uint32_t mask = 0;
    const uint32_t layers = rows[2*row];
    for (size_t camera = 0; camera < n[5]; ++camera) {
      if (!(layers & camera_layers[camera])) continue;
      const float *p = planes + camera*24;
      int i = 0;
      for (; i < 6; ++i, p += 4) {
        if (center[0]*p[0] + center[1]*p[1] + center[2]*p[2] + p[3] < -radius) break;
      }
      if (i == 6) mask |= UINT32_C(1) << camera;
    }
    if (!mask && !casters && n[5]) continue;
    rows[2*written] = (uint32_t)row;
    rows[2*written+1] = mask;
    ++written;
    for (int i = 0; i < 3; ++i) b[i] = (float)center[i];
    b[3] = (float)radius;
  }
  result = JS_NewUint32(ctx, written);
done:
  while (held) JS_FreeValue(ctx, refs[--held]);
  return result;
}

// Modes are packed by the renderer: 0 inherits, 1 hides, 2 forces visible.
// The nearest explicit ancestor wins. Bound the walk even for corrupt cycles.
static JSValue propagate_visibility(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 7) return JS_ThrowTypeError(ctx, "Expected visibility columns and hierarchy");
  uint32_t offset, count, now;
  if (JS_ToUint32(ctx, &offset, argv[2]) || JS_ToUint32(ctx, &count, argv[3]) ||
      JS_ToUint32(ctx, &now, argv[6])) return JS_EXCEPTION;
  JSValue refs[4], result = JS_EXCEPTION;
  const void *data[4];
  size_t sizes[4], held = 0;
  for (; held < 4; ++held) {
    JSValueConst arg = argv[held < 2 ? held : held + 2];
    if (held % 2) data[held] = get_u32_view(ctx, arg, &refs[held], &sizes[held]);
    else data[held] = get_u8_view(ctx, arg, &refs[held], &sizes[held]);
    if (!data[held]) goto done;
  }
  if (sizes[0] != sizes[1] || offset > sizes[0] || count > sizes[0] - offset ||
      count > sizes[2] || count > sizes[3]) {
    result = JS_ThrowRangeError(ctx, "Invalid visibility column lengths");
    goto done;
  }
  const uint8_t *modes = data[0];
  const uint32_t *parents = data[1];
  uint8_t *visible = (uint8_t *)data[2];
  uint32_t *ticks = (uint32_t *)data[3];
  for (size_t row = 0; row < count; ++row) {
    size_t index = offset + row;
    for (size_t depth = 0; !modes[index] && depth < 4096; ++depth) {
      const uint32_t parent = parents[index];
      if (parent == UINT32_MAX) break;
      if (parent >= sizes[0]) {
        result = JS_ThrowRangeError(ctx, "Invalid visibility parent");
        goto done;
      }
      index = parent;
    }
    const uint8_t value = modes[index] != 1;
    if (visible[row] != value) {
      visible[row] = value;
      ticks[row] = now;
    }
  }
  result = JS_UNDEFINED;
done:
  while (held) JS_FreeValue(ctx, refs[--held]);
  return result;
}

void install_culling_bindings(JSContext *ctx, JSValue host_obj) {
  JS_SetPropertyStr(ctx, host_obj, "propagateVisibility", JS_NewCFunction(ctx, propagate_visibility, "propagateVisibility", 7));
  JS_SetPropertyStr(ctx, host_obj, "extractMeshes", JS_NewCFunction(ctx, extract_meshes, "extractMeshes", 8));
}
