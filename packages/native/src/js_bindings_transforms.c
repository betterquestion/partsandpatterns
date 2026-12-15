#include "host_internal.h"

static void compose(float *out, const float *p, const float *q, const float *s, const float *parent) {
  const double x = q[0], y = q[1], z = q[2], w = q[3];
  const float local[16] = {
    (1 - 2*(y*y + z*z))*s[0], 2*(x*y + w*z)*s[0], 2*(x*z - w*y)*s[0], 0,
    2*(x*y - w*z)*s[1], (1 - 2*(x*x + z*z))*s[1], 2*(y*z + w*x)*s[1], 0,
    2*(x*z + w*y)*s[2], 2*(y*z - w*x)*s[2], (1 - 2*(x*x + y*y))*s[2], 0,
    p[0], p[1], p[2], 1
  };
  if (!parent) {
    memcpy(out, local, sizeof(local));
    return;
  }
  for (int col = 0; col < 16; col += 4) {
    for (int i = 0; i < 4; ++i) {
      double sum = 0;
      for (int j = 0; j < 4; ++j) sum += (double)parent[i + j*4] * local[col + j];
      out[col + i] = (float)sum;
    }
  }
}

// Each batch covers one child archetype and one parent archetype at a single depth.
static JSValue propagate(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 12) return JS_ThrowTypeError(ctx, "Expected transform columns and ticks");
  uint32_t last, now;
  if (JS_ToUint32(ctx, &last, argv[8]) || JS_ToUint32(ctx, &now, argv[9])) return JS_EXCEPTION;
  const bool first = JS_ToBool(ctx, argv[10]) != 0;
  JSValue refs[8], result = JS_EXCEPTION;
  size_t n[8], held = 0;
  const void *data[8];
  for (; held < 8; ++held) {
    data[held] = held < 5 ? (const void *)get_f32_view(ctx, argv[held], &refs[held], &n[held])
                          : (const void *)get_u32_view(ctx, argv[held], &refs[held], &n[held]);
    if (!data[held]) goto done;
  }
  const float *position = data[0], *rotation = data[1], *scale = data[2], *parents = data[4];
  float *global = (float *)data[3];
  const uint32_t *changed = data[5], *parent_ticks = data[7];
  uint32_t *ticks = (uint32_t *)data[6];
  JSValue plan_ref;
  size_t length;
  const uint32_t *plan = get_u32_view(ctx, argv[11], &plan_ref, &length);
  if (!plan) goto done;
  uint32_t count = 0;
  if (length % 2) goto invalid;
  for (size_t i = 0; i < length; i += 2) {
    const size_t r = plan[i], a = plan[i+1];
    if (r >= n[0]/3 || r >= n[1]/4 || r >= n[2]/3 || r >= n[3]/16 || r >= n[5] || r >= n[6] ||
        (a != UINT32_MAX && (a >= n[4]/16 || a >= n[7]))) goto invalid;
    const uint32_t age = changed[r] - last;
    if (!first && !(age && age < 0x80000000u) && (a == UINT32_MAX || parent_ticks[a] != now)) continue;
    compose(global + r*16, position + r*3, rotation + r*4, scale + r*3, a == UINT32_MAX ? NULL : parents + a*16);
    ticks[r] = now;
    ++count;
  }
  result = JS_NewUint32(ctx, count);
  goto release;
invalid:
  result = JS_ThrowRangeError(ctx, "Invalid transform row");
release:
  JS_FreeValue(ctx, plan_ref);
done:
  while (held) JS_FreeValue(ctx, refs[--held]);
  return result;
}

void install_transform_bindings(JSContext *ctx, JSValue host_obj) {
  JS_SetPropertyStr(ctx, host_obj, "propagateTransforms", JS_NewCFunction(ctx, propagate, "propagateTransforms", 12));
}
