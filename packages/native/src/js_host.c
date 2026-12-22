#include "host_internal.h"

static JSValue js_now_ms(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewFloat64(ctx, (double)SDL_GetTicksNS() / 1000000.0);
}

static JSValue js_console_print(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv, int magic) {
  (void)this_val;
  FILE *stream = magic == 0 ? stdout : stderr;
  for (int i = 0; i < argc; i++) {
    if (i > 0) fputc(' ', stream);
    const char *str = JS_ToCString(ctx, argv[i]);
    if (!str) return JS_EXCEPTION;
    fputs(str, stream);
    JS_FreeCString(ctx, str);
  }
  fputc('\n', stream);
  fflush(stream);
  return JS_UNDEFINED;
}

static JSValue js_sum_f32_buffer(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "sumFloat32Buffer requires a Float32Array");
  JSValue ab = JS_UNDEFINED;
  size_t count = 0;
  const float *floats = get_f32_view(ctx, argv[0], &ab, &count);
  if (!floats) return JS_EXCEPTION;
  double sum = 0.0;
  for (size_t i = 0; i < count; i++) {
    sum += (double)floats[i];
  }
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  return JS_NewFloat64(ctx, sum);
}

void format_sdl_version(char *buf, size_t size) {
  int ver = SDL_GetVersion();
  snprintf(buf, size, "%d.%d.%d", SDL_VERSIONNUM_MAJOR(ver), SDL_VERSIONNUM_MINOR(ver), SDL_VERSIONNUM_MICRO(ver));
}

void install_host_bindings(JSContext *ctx) {
  JSValue global = JS_GetGlobalObject(ctx);

  JSValue console_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, console_obj, "log", JS_NewCFunctionMagic(ctx, js_console_print, "log", 1, JS_CFUNC_generic_magic, 0));
  JS_SetPropertyStr(ctx, console_obj, "warn", JS_NewCFunctionMagic(ctx, js_console_print, "warn", 1, JS_CFUNC_generic_magic, 1));
  JS_SetPropertyStr(ctx, console_obj, "error", JS_NewCFunctionMagic(ctx, js_console_print, "error", 1, JS_CFUNC_generic_magic, 1));
  JS_SetPropertyStr(ctx, global, "console", console_obj);

  char sdl_ver[32];
  format_sdl_version(sdl_ver, sizeof(sdl_ver));

  JSValue host_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, host_obj, "nowMs", JS_NewCFunction(ctx, js_now_ms, "nowMs", 0));
  JS_SetPropertyStr(ctx, host_obj, "abiVersion", JS_NewInt32(ctx, PARTS_AND_PATTERNS_ABI_VERSION));
  JS_SetPropertyStr(ctx, host_obj, "jsRuntime", JS_NewString(ctx, "quickjs-ng"));
  JS_SetPropertyStr(ctx, host_obj, "sdlVersion", JS_NewString(ctx, sdl_ver));
  JS_SetPropertyStr(ctx, host_obj, "sumFloat32Buffer", JS_NewCFunction(ctx, js_sum_f32_buffer, "sumFloat32Buffer", 1));

  install_transform_bindings(ctx, host_obj);
  install_fs_bindings(ctx, host_obj);
  install_http_bindings(ctx, host_obj);
  install_gpu_bindings(ctx, host_obj);
  install_culling_bindings(ctx, host_obj);
  install_image_bindings(ctx, host_obj);
  install_font_bindings(ctx, host_obj);
  install_gltf_bindings(ctx, host_obj);
  install_audio_bindings(ctx, host_obj);
  install_addons_bindings(ctx, host_obj);
  install_c_modules_bindings(ctx, host_obj);
  install_window_bindings(ctx, host_obj);
  install_allocation_bindings(ctx, host_obj);

  JS_SetPropertyStr(ctx, global, "__partsAndPatternsHost", host_obj);
  JS_FreeValue(ctx, global);
}
