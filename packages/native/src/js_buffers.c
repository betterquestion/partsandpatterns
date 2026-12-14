#include "host_internal.h"

static const uint8_t k_empty_u8 = 0;
static uint8_t k_empty_u8_mut = 0;
static const double k_empty_aligned = 0.0;

JSValue make_uint8_array(JSContext *ctx, const uint8_t *data, size_t len) {
  const uint8_t *src = (data && len > 0) ? data : &k_empty_u8;
  return JS_NewUint8ArrayCopy(ctx, src, len);
}

JSValue make_typed_array_enum(JSContext *ctx, JSTypedArrayEnum array_type, const void *data, size_t byte_len) {
  const uint8_t *src = (data && byte_len > 0) ? (const uint8_t *)data : &k_empty_u8;
  JSValue ab = JS_NewArrayBufferCopy(ctx, src, byte_len);
  if (JS_IsException(ab)) return ab;
  JSValue args[3] = { ab, JS_UNDEFINED, JS_UNDEFINED };
  JSValue ta = JS_NewTypedArray(ctx, 3, args, array_type);
  JS_FreeValue(ctx, ab);
  return ta;
}

bool js_to_bool_checked(JSContext *ctx, JSValueConst val, bool *out) {
  int b = JS_ToBool(ctx, val);
  if (b < 0) return false;
  *out = b != 0;
  return true;
}

const float *get_f32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
  *out_ab = JS_UNDEFINED;
  *out_count = 0;
  if (JS_GetTypedArrayType(val) != JS_TYPED_ARRAY_FLOAT32) {
    JS_ThrowTypeError(ctx, "Expected Float32Array");
    return NULL;
  }
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  *out_ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (JS_IsException(*out_ab)) {
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  if (bpe != sizeof(float) || (byte_offset % sizeof(float)) != 0 || (byte_len % sizeof(float)) != 0) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    JS_ThrowRangeError(ctx, "Misaligned or invalid Float32Array view");
    return NULL;
  }
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, *out_ab);
  if (!raw && ab_size > 0) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  if (byte_offset > ab_size || byte_len > ab_size - byte_offset) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    JS_ThrowRangeError(ctx, "Float32Array view out of bounds");
    return NULL;
  }
  *out_count = byte_len / sizeof(float);
  if (byte_len == 0) return (const float *)&k_empty_aligned;
  return (const float *)(raw + byte_offset);
}

const uint32_t *get_u32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
  *out_ab = JS_UNDEFINED;
  *out_count = 0;
  if (JS_GetTypedArrayType(val) != JS_TYPED_ARRAY_UINT32) {
    JS_ThrowTypeError(ctx, "Expected Uint32Array");
    return NULL;
  }
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  *out_ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (JS_IsException(*out_ab)) {
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  if (bpe != sizeof(uint32_t) || (byte_offset % sizeof(uint32_t)) != 0 || (byte_len % sizeof(uint32_t)) != 0) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    JS_ThrowRangeError(ctx, "Misaligned or invalid Uint32Array view");
    return NULL;
  }
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, *out_ab);
  if (!raw && ab_size > 0) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  if (byte_offset > ab_size || byte_len > ab_size - byte_offset) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    JS_ThrowRangeError(ctx, "Uint32Array view out of bounds");
    return NULL;
  }
  *out_count = byte_len / sizeof(uint32_t);
  if (byte_len == 0) return (const uint32_t *)&k_empty_aligned;
  return (const uint32_t *)(raw + byte_offset);
}

const uint8_t *get_u8_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
  *out_ab = JS_UNDEFINED;
  *out_count = 0;
  int ta_type = JS_GetTypedArrayType(val);
  if (ta_type != JS_TYPED_ARRAY_UINT8 && ta_type != JS_TYPED_ARRAY_UINT8C) {
    JS_ThrowTypeError(ctx, "Expected Uint8Array");
    return NULL;
  }
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  *out_ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (JS_IsException(*out_ab)) {
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  if (bpe != 1) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    JS_ThrowRangeError(ctx, "Invalid Uint8Array bytes_per_element");
    return NULL;
  }
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, *out_ab);
  if (!raw && ab_size > 0) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  if (byte_offset > ab_size || byte_len > ab_size - byte_offset) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    JS_ThrowRangeError(ctx, "Uint8Array view out of bounds");
    return NULL;
  }
  *out_count = byte_len;
  if (byte_len == 0) return &k_empty_u8;
  return raw + byte_offset;
}

uint8_t *get_byte_buffer_view(
  JSContext *ctx,
  JSValueConst val,
  bool allow_nullish,
  JSValue *out_ab,
  size_t *out_len,
  bool *out_ok
) {
  *out_ab = JS_UNDEFINED;
  *out_len = 0;
  *out_ok = false;

  if (allow_nullish && (JS_IsNull(val) || JS_IsUndefined(val))) {
    *out_ok = true;
    return NULL;
  }

  if (JS_GetTypedArrayType(val) >= 0) {
    size_t byte_offset = 0;
    size_t byte_len = 0;
    size_t bpe = 0;
    JSValue ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
    if (JS_IsException(ab)) return NULL;

    size_t ab_size = 0;
    uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, ab);
    if (!raw && ab_size > 0) {
      JS_FreeValue(ctx, ab);
      return NULL;
    }
    if (byte_offset > ab_size || byte_len > ab_size - byte_offset) {
      JS_FreeValue(ctx, ab);
      JS_ThrowRangeError(ctx, "TypedArray view out of bounds");
      return NULL;
    }
    *out_ab = ab;
    *out_len = byte_len;
    *out_ok = true;
    return byte_len == 0 ? &k_empty_u8_mut : (raw + byte_offset);
  }

  if (JS_IsArrayBuffer(val)) {
    size_t ab_size = 0;
    uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, val);
    if (!raw && ab_size > 0) {
      return NULL;
    }
    *out_len = ab_size;
    *out_ok = true;
    return ab_size == 0 ? &k_empty_u8_mut : raw;
  }

  JS_ThrowTypeError(ctx, "Expected TypedArray or ArrayBuffer");
  return NULL;
}
