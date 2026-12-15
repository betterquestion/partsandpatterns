#include "host_internal.h"

static JSValue js_font_is_available(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_font_is_available());
}

static JSValue js_font_has_harfbuzz(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_font_has_harfbuzz());
}

static JSValue js_font_load(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "font.loadFont requires (fontId, bytes)");
  uint32_t font_id = 0;
  if (JS_ToUint32(ctx, &font_id, argv[0]) < 0) return JS_EXCEPTION;
  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[1], &ab, &len);
  if (!bytes) return JS_EXCEPTION;

  PartsAndPatternsFontInfo info;
  char err[256] = {0};
  bool ok = parts_and_patterns_font_load(font_id, bytes, len, &info, err, sizeof(err));
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "font.loadFont failed: %s", err[0] ? err : "unknown error");
  }

  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "familyName", JS_NewString(ctx, info.family_name));
  JS_SetPropertyStr(ctx, obj, "styleName", JS_NewString(ctx, info.style_name));
  JS_SetPropertyStr(ctx, obj, "hasHarfBuzz", JS_NewBool(ctx, info.has_harfbuzz));
  return obj;
}

static JSValue js_font_free(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "font.freeFont requires (fontId)");
  uint32_t font_id = 0;
  if (JS_ToUint32(ctx, &font_id, argv[0]) < 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_font_free(font_id));
}

static JSValue js_font_get_metrics(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "font.getMetrics requires (fontId, fontSize, [dpiScale], [style])");
  uint32_t font_id = 0;
  double font_size = 16.0;
  double dpi_scale = 1.0;
  uint32_t style = 0;
  if (JS_ToUint32(ctx, &font_id, argv[0]) < 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &font_size, argv[1]) < 0) return JS_EXCEPTION;
  if (argc >= 3 && !JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
    if (JS_ToFloat64(ctx, &dpi_scale, argv[2]) < 0) return JS_EXCEPTION;
  }
  if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
    if (JS_ToUint32(ctx, &style, argv[3]) < 0) return JS_EXCEPTION;
  }

  PartsAndPatternsFontMetrics m;
  if (!parts_and_patterns_font_get_metrics(font_id, (float)font_size, (float)dpi_scale, style, &m)) {
    return JS_NULL;
  }
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "ascent", JS_NewFloat64(ctx, m.ascent));
  JS_SetPropertyStr(ctx, obj, "descent", JS_NewFloat64(ctx, m.descent));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewFloat64(ctx, m.height));
  JS_SetPropertyStr(ctx, obj, "lineSkip", JS_NewFloat64(ctx, m.line_skip));
  return obj;
}

static JSValue js_font_measure_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 3) return JS_ThrowTypeError(ctx, "font.measureText requires (fontId, text, fontSize, [dpiScale], [style], [wrapWidth])");
  uint32_t font_id = 0;
  double font_size = 16.0;
  double dpi_scale = 1.0;
  uint32_t style = 0;
  double wrap_width = 0.0;
  if (JS_ToUint32(ctx, &font_id, argv[0]) < 0) return JS_EXCEPTION;
  const char *utf8 = JS_ToCString(ctx, argv[1]);
  if (!utf8) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &font_size, argv[2]) < 0) {
    JS_FreeCString(ctx, utf8);
    return JS_EXCEPTION;
  }
  if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
    if (JS_ToFloat64(ctx, &dpi_scale, argv[3]) < 0) {
      JS_FreeCString(ctx, utf8);
      return JS_EXCEPTION;
    }
  }
  if (argc >= 5 && !JS_IsUndefined(argv[4]) && !JS_IsNull(argv[4])) {
    if (JS_ToUint32(ctx, &style, argv[4]) < 0) {
      JS_FreeCString(ctx, utf8);
      return JS_EXCEPTION;
    }
  }
  if (argc >= 6 && !JS_IsUndefined(argv[5]) && !JS_IsNull(argv[5])) {
    if (JS_ToFloat64(ctx, &wrap_width, argv[5]) < 0) {
      JS_FreeCString(ctx, utf8);
      return JS_EXCEPTION;
    }
  }

  PartsAndPatternsTextMeasure m;
  bool ok = parts_and_patterns_font_measure_text(
    font_id, utf8, (float)font_size, (float)dpi_scale, style, (float)wrap_width, &m
  );
  JS_FreeCString(ctx, utf8);
  if (!ok) return JS_NULL;

  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "width", JS_NewFloat64(ctx, m.width));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewFloat64(ctx, m.height));
  JS_SetPropertyStr(ctx, obj, "ascent", JS_NewFloat64(ctx, m.ascent));
  JS_SetPropertyStr(ctx, obj, "descent", JS_NewFloat64(ctx, m.descent));
  JS_SetPropertyStr(ctx, obj, "lineSkip", JS_NewFloat64(ctx, m.line_skip));
  return obj;
}

static JSValue js_font_render_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 3) {
    return JS_ThrowTypeError(ctx, "font.renderText requires (fontId, text, fontSize, [dpiScale], [style], [align], [wrapWidth])");
  }
  uint32_t font_id = 0;
  double font_size = 16.0;
  double dpi_scale = 1.0;
  uint32_t style = 0;
  uint32_t align_u32 = 0;
  double wrap_width = 0.0;
  if (JS_ToUint32(ctx, &font_id, argv[0]) < 0) return JS_EXCEPTION;
  const char *utf8 = JS_ToCString(ctx, argv[1]);
  if (!utf8) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &font_size, argv[2]) < 0) {
    JS_FreeCString(ctx, utf8);
    return JS_EXCEPTION;
  }
  if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
    if (JS_ToFloat64(ctx, &dpi_scale, argv[3]) < 0) {
      JS_FreeCString(ctx, utf8);
      return JS_EXCEPTION;
    }
  }
  if (argc >= 5 && !JS_IsUndefined(argv[4]) && !JS_IsNull(argv[4])) {
    if (JS_ToUint32(ctx, &style, argv[4]) < 0) {
      JS_FreeCString(ctx, utf8);
      return JS_EXCEPTION;
    }
  }
  if (argc >= 6 && !JS_IsUndefined(argv[5]) && !JS_IsNull(argv[5])) {
    if (JS_ToUint32(ctx, &align_u32, argv[5]) < 0) {
      JS_FreeCString(ctx, utf8);
      return JS_EXCEPTION;
    }
  }
  if (argc >= 7 && !JS_IsUndefined(argv[6]) && !JS_IsNull(argv[6])) {
    if (JS_ToFloat64(ctx, &wrap_width, argv[6]) < 0) {
      JS_FreeCString(ctx, utf8);
      return JS_EXCEPTION;
    }
  }

  PartsAndPatternsTextAlign align = PP_TEXT_ALIGN_LEFT;
  if (align_u32 == 1) align = PP_TEXT_ALIGN_CENTER;
  else if (align_u32 == 2) align = PP_TEXT_ALIGN_RIGHT;

  PartsAndPatternsTextRaster raster;
  char err[256] = {0};
  bool ok = parts_and_patterns_font_render_text(
    font_id, utf8, (float)font_size, (float)dpi_scale, style, align, (float)wrap_width, &raster, err, sizeof(err)
  );
  JS_FreeCString(ctx, utf8);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "font.renderText failed: %s", err[0] ? err : "unknown error");
  }

  JSValue pixels_u8 = make_uint8_array(ctx, raster.pixels ? raster.pixels : (const uint8_t *)"", raster.pixel_bytes);
  uint32_t w = raster.width;
  uint32_t h = raster.height;
  float lw = raster.logical_width;
  float lh = raster.logical_height;
  parts_and_patterns_text_raster_free(&raster);
  if (JS_IsException(pixels_u8)) return pixels_u8;

  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) {
    JS_FreeValue(ctx, pixels_u8);
    return obj;
  }
  JS_SetPropertyStr(ctx, obj, "width", JS_NewUint32(ctx, w));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewUint32(ctx, h));
  JS_SetPropertyStr(ctx, obj, "logicalWidth", JS_NewFloat64(ctx, lw));
  JS_SetPropertyStr(ctx, obj, "logicalHeight", JS_NewFloat64(ctx, lh));
  JS_SetPropertyStr(ctx, obj, "pixels", pixels_u8);
  return obj;
}

void install_font_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue font_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, font_obj, "isAvailable", JS_NewCFunction(ctx, js_font_is_available, "isAvailable", 0));
  JS_SetPropertyStr(ctx, font_obj, "hasHarfBuzz", JS_NewCFunction(ctx, js_font_has_harfbuzz, "hasHarfBuzz", 0));
  JS_SetPropertyStr(ctx, font_obj, "loadFont", JS_NewCFunction(ctx, js_font_load, "loadFont", 2));
  JS_SetPropertyStr(ctx, font_obj, "freeFont", JS_NewCFunction(ctx, js_font_free, "freeFont", 1));
  JS_SetPropertyStr(ctx, font_obj, "getMetrics", JS_NewCFunction(ctx, js_font_get_metrics, "getMetrics", 4));
  JS_SetPropertyStr(ctx, font_obj, "measureText", JS_NewCFunction(ctx, js_font_measure_text, "measureText", 6));
  JS_SetPropertyStr(ctx, font_obj, "renderText", JS_NewCFunction(ctx, js_font_render_text, "renderText", 7));
  JS_SetPropertyStr(ctx, host_obj, "font", font_obj);
}
