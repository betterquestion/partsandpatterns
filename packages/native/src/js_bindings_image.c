#include "host_internal.h"

static JSValue js_image_decode(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "image.decode requires a Uint8Array");
  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[0], &ab, &len);
  if (!bytes) return JS_EXCEPTION;
  if (len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "Expected non-empty Uint8Array");
  }
  SDL_IOStream *io = SDL_IOFromConstMem(bytes, len);
  SDL_Surface *loaded = io ? IMG_Load_IO(io, true) : NULL;
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (!loaded) {
    return JS_ThrowInternalError(ctx, "SDL3_image decode failed: %s", SDL_GetError());
  }
  SDL_Surface *rgba = SDL_ConvertSurface(loaded, SDL_PIXELFORMAT_RGBA32);
  SDL_DestroySurface(loaded);
  if (!rgba) {
    return JS_ThrowInternalError(ctx, "Failed to convert decoded image to RGBA32: %s", SDL_GetError());
  }

  uint32_t w = (uint32_t)rgba->w;
  uint32_t h = (uint32_t)rgba->h;
  size_t row_bytes = (size_t)w * 4;
  size_t total_bytes = row_bytes * (size_t)h;
  uint8_t *packed = (uint8_t *)malloc(total_bytes > 0 ? total_bytes : 1);
  if (!packed) {
    SDL_DestroySurface(rgba);
    return JS_ThrowOutOfMemory(ctx);
  }
  for (uint32_t y = 0; y < h; y++) {
    memcpy(packed + y * row_bytes, (const uint8_t *)rgba->pixels + y * (size_t)rgba->pitch, row_bytes);
  }
  SDL_DestroySurface(rgba);

  JSValue pixels_u8 = make_uint8_array(ctx, packed, total_bytes);
  free(packed);
  if (JS_IsException(pixels_u8)) return pixels_u8;

  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) {
    JS_FreeValue(ctx, pixels_u8);
    return obj;
  }
  JS_SetPropertyStr(ctx, obj, "width", JS_NewUint32(ctx, w));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewUint32(ctx, h));
  JS_SetPropertyStr(ctx, obj, "pixels", pixels_u8);
  return obj;
}

void install_image_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue img_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, img_obj, "decode", JS_NewCFunction(ctx, js_image_decode, "decode", 1));
  JS_SetPropertyStr(ctx, host_obj, "image", img_obj);
}
