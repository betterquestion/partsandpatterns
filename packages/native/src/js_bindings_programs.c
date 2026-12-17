#include "host_internal.h"
#include "gpu_programs.h"

static JSValue shader_format(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self; (void)argc; (void)argv;
  switch (pp_gpu_format()) {
    case SDL_GPU_SHADERFORMAT_SPIRV: return JS_NewString(ctx, "spirv");
    case SDL_GPU_SHADERFORMAT_MSL: return JS_NewString(ctx, "msl");
    case SDL_GPU_SHADERFORMAT_DXIL: return JS_NewString(ctx, "dxil");
    default: return JS_UNDEFINED;
  }
}

static JSValue storage(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  uint32_t id;
  if (argc < 2) return JS_FALSE;
  if (JS_ToUint32(ctx, &id, argv[0])) return JS_EXCEPTION;
  JSValue ab;
  size_t len;
  const uint8_t *data = get_u8_view(ctx, argv[1], &ab, &len);
  if (!data) return JS_EXCEPTION;
  bool ok = pp_upload_storage(id, data, len);
  JS_FreeValue(ctx, ab);
  return JS_NewBool(ctx, ok);
}

enum { UPLOAD, DISPATCH, DRAW, DELETE_SHADER, DELETE_STORAGE };

static JSValue program(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv, int op) {
  (void)self;
  if (op == DELETE_SHADER || op == DELETE_STORAGE) {
    uint32_t id;
    if (argc < 1) return JS_FALSE;
    if (JS_ToUint32(ctx, &id, argv[0])) return JS_EXCEPTION;
    if (op == DELETE_SHADER) pp_delete_program(id);
    else pp_delete_storage(id);
    return JS_UNDEFINED;
  }
  if (argc < (op == DISPATCH ? 2 : 3)) return JS_FALSE;
  JSValue a = JS_UNDEFINED, b = JS_UNDEFINED, c = JS_UNDEFINED;
  size_t count = 0, len = 0, extra = 0;
  JSValue result = JS_EXCEPTION;
  const uint32_t *info = get_u32_view(ctx, argv[0], &a, &count);
  const uint8_t *data = info ? get_u8_view(ctx, argv[1], &b, &len) : NULL;
  if (data) {
    if (op == UPLOAD) {
      const uint8_t *vs = get_u8_view(ctx, argv[2], &c, &extra);
      if (vs) result = JS_NewBool(ctx, pp_upload_program(info, count, data, len, vs, extra));
    } else if (op == DRAW) {
      const float *model = get_f32_view(ctx, argv[2], &c, &extra);
      if (model) {
        JSValue ref = JS_UNDEFINED;
        size_t length = 0;
        bool rigid = argc > 3 && !JS_IsUndefined(argv[3]);
        const float *previous = rigid ? get_f32_view(ctx, argv[3], &ref, &length) : NULL;
        if (!rigid || previous) result = JS_NewBool(ctx, extra == 16 && (!rigid || length == 16) &&
            pp_run_program(info, count, data, len, model, previous));
        JS_FreeValue(ctx, ref);
      }
    } else {
      result = JS_NewBool(ctx, pp_run_program(info, count, data, len, NULL, NULL));
    }
  }
  JS_FreeValue(ctx, c);
  JS_FreeValue(ctx, b);
  JS_FreeValue(ctx, a);
  return result;
}

void install_program_bindings(JSContext *ctx, JSValue gpu) {
  JS_SetPropertyStr(ctx, gpu, "shaderFormat", JS_NewCFunction(ctx, shader_format, "shaderFormat", 0));
  JS_SetPropertyStr(ctx, gpu, "uploadStorage", JS_NewCFunction(ctx, storage, "uploadStorage", 2));
  const char *names[] = { "uploadShader", "dispatchCompute", "drawCustom", "deleteShader", "deleteStorage" };
  const int arity[] = { 3, 2, 3, 1, 1 };
  for (int i = 0; i <= DELETE_STORAGE; i++) {
    JS_SetPropertyStr(ctx, gpu, names[i], JS_NewCFunctionMagic(ctx, program, names[i], arity[i], JS_CFUNC_generic_magic, i));
  }
}
