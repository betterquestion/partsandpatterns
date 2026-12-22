#include "partsandpatterns_c_abi.h"
#include "host_internal.h"

#include <limits.h>

static _Alignas(8) uint8_t k_empty_view_sentinel[8] = { 0 };

static SDL_SharedObject **g_c_modules = NULL;
static size_t g_c_module_count = 0;
static size_t g_c_module_cap = 0;

static PnpExportDesc *g_c_exports = NULL;
static size_t g_c_export_count = 0;
static size_t g_c_export_cap = 0;

static bool g_static_exports_loaded = false;

/* Properties of the object passed for a column parameter. */
static JSAtom g_data_atom = JS_ATOM_NULL;
static JSAtom g_offset_atom = JS_ATOM_NULL;
static JSAtom g_stride_atom = JS_ATOM_NULL;
static JSAtom g_length_atom = JS_ATOM_NULL;

static bool is_valid_param_kind(uint8_t kind) {
  return kind >= PNP_TYPE_BOOL && kind <= PNP_TYPE_U32_COLUMN;
}

static bool is_column_kind(uint8_t kind) {
  return kind >= PNP_TYPE_F32_COLUMN && kind <= PNP_TYPE_U32_COLUMN;
}

static uint8_t column_view_kind(uint8_t kind) {
  switch (kind) {
    case PNP_TYPE_F32_COLUMN: return PNP_TYPE_F32_VIEW;
    case PNP_TYPE_F64_COLUMN: return PNP_TYPE_F64_VIEW;
    case PNP_TYPE_I32_COLUMN: return PNP_TYPE_I32_VIEW;
    default: return PNP_TYPE_U32_VIEW;
  }
}

static bool is_valid_return_kind(uint8_t kind) {
  return kind <= PNP_TYPE_U64;
}

static bool view_kind_info(uint8_t kind, int *out_ta_type, size_t *out_elem_size, const char **out_name) {
  switch (kind) {
    case PNP_TYPE_F32_VIEW:
    case PNP_TYPE_MUT_F32_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_FLOAT32;
      *out_elem_size = sizeof(float);
      *out_name = "Float32Array";
      return true;
    case PNP_TYPE_F64_VIEW:
    case PNP_TYPE_MUT_F64_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_FLOAT64;
      *out_elem_size = sizeof(double);
      *out_name = "Float64Array";
      return true;
    case PNP_TYPE_I8_VIEW:
    case PNP_TYPE_MUT_I8_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_INT8;
      *out_elem_size = sizeof(int8_t);
      *out_name = "Int8Array";
      return true;
    case PNP_TYPE_U8_VIEW:
    case PNP_TYPE_MUT_U8_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_UINT8;
      *out_elem_size = sizeof(uint8_t);
      *out_name = "Uint8Array";
      return true;
    case PNP_TYPE_I16_VIEW:
    case PNP_TYPE_MUT_I16_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_INT16;
      *out_elem_size = sizeof(int16_t);
      *out_name = "Int16Array";
      return true;
    case PNP_TYPE_U16_VIEW:
    case PNP_TYPE_MUT_U16_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_UINT16;
      *out_elem_size = sizeof(uint16_t);
      *out_name = "Uint16Array";
      return true;
    case PNP_TYPE_I32_VIEW:
    case PNP_TYPE_MUT_I32_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_INT32;
      *out_elem_size = sizeof(int32_t);
      *out_name = "Int32Array";
      return true;
    case PNP_TYPE_U32_VIEW:
    case PNP_TYPE_MUT_U32_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_UINT32;
      *out_elem_size = sizeof(uint32_t);
      *out_name = "Uint32Array";
      return true;
    case PNP_TYPE_I64_VIEW:
    case PNP_TYPE_MUT_I64_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_BIG_INT64;
      *out_elem_size = sizeof(int64_t);
      *out_name = "BigInt64Array";
      return true;
    case PNP_TYPE_U64_VIEW:
    case PNP_TYPE_MUT_U64_VIEW:
      *out_ta_type = JS_TYPED_ARRAY_BIG_UINT64;
      *out_elem_size = sizeof(uint64_t);
      *out_name = "BigUint64Array";
      return true;
    default:
      return false;
  }
}

static ptrdiff_t find_export_index(const char *module_id, const char *name) {
  if (!module_id || !name) return -1;
  for (size_t i = 0; i < g_c_export_count; i++) {
    if (strcmp(g_c_exports[i].module_id, module_id) == 0 &&
        strcmp(g_c_exports[i].name, name) == 0) {
      return (ptrdiff_t)i;
    }
  }
  return -1;
}

static bool reserve_export_capacity(size_t needed) {
  if (needed <= g_c_export_cap) return true;
  size_t new_cap = g_c_export_cap > 0 ? g_c_export_cap : 16;
  while (new_cap < needed) {
    if (new_cap > SIZE_MAX / 2) return false;
    new_cap *= 2;
  }
  if (new_cap > SIZE_MAX / sizeof(*g_c_exports)) return false;
  PnpExportDesc *grown = realloc(g_c_exports, new_cap * sizeof(*g_c_exports));
  if (!grown) return false;
  g_c_exports = grown;
  g_c_export_cap = new_cap;
  return true;
}

static bool reserve_module_capacity(size_t needed) {
  if (needed <= g_c_module_cap) return true;
  size_t new_cap = g_c_module_cap > 0 ? g_c_module_cap : 8;
  while (new_cap < needed) {
    if (new_cap > SIZE_MAX / 2) return false;
    new_cap *= 2;
  }
  if (new_cap > SIZE_MAX / sizeof(*g_c_modules)) return false;
  SDL_SharedObject **grown = realloc(g_c_modules, new_cap * sizeof(*g_c_modules));
  if (!grown) return false;
  g_c_modules = grown;
  g_c_module_cap = new_cap;
  return true;
}

static bool append_exports(const PnpExportDesc *descs, uint32_t count, const char *source_label) {
  if (count == 0) return true;
  if (!descs) {
    fprintf(stderr, "[c-modules:error] '%s' returned non-zero export count (%u) with NULL descriptor table\n", source_label, count);
    return false;
  }
  size_t prev_count = g_c_export_count;
  if ((size_t)count > (size_t)INT_MAX - prev_count) {
    fprintf(stderr, "[c-modules:error] '%s' exceeds maximum registered export count\n", source_label);
    return false;
  }
  if (!reserve_export_capacity(prev_count + (size_t)count)) {
    fprintf(stderr, "[c-modules:error] Out of memory registering exports from '%s'\n", source_label);
    return false;
  }
  for (uint32_t i = 0; i < count; i++) {
    const PnpExportDesc *d = &descs[i];
    if (!d->module_id || !d->module_id[0] || !d->name || !d->name[0] || !d->thunk) {
      fprintf(stderr, "[c-modules:error] '%s' contains an invalid export descriptor at index %u\n", source_label, i);
      g_c_export_count = prev_count;
      return false;
    }
    if (d->param_count > 0 && !d->param_types) {
      fprintf(stderr, "[c-modules:error] '%s' export '%s.%s' has NULL param_types\n", source_label, d->module_id, d->name);
      g_c_export_count = prev_count;
      return false;
    }
    for (uint32_t p = 0; p < d->param_count; p++) {
      if (!is_valid_param_kind(d->param_types[p])) {
        fprintf(stderr, "[c-modules:error] '%s' export '%s.%s' has invalid param type %u at index %u\n",
          source_label, d->module_id, d->name, (unsigned)d->param_types[p], p);
        g_c_export_count = prev_count;
        return false;
      }
    }
    if (!is_valid_return_kind(d->return_type)) {
      fprintf(stderr, "[c-modules:error] '%s' export '%s.%s' has invalid return type %u\n",
        source_label, d->module_id, d->name, (unsigned)d->return_type);
      g_c_export_count = prev_count;
      return false;
    }
    if (find_export_index(d->module_id, d->name) >= 0) {
      fprintf(stderr, "[c-modules:error] Duplicate export '%s.%s' in '%s'\n", d->module_id, d->name, source_label);
      g_c_export_count = prev_count;
      return false;
    }
    g_c_exports[g_c_export_count++] = *d;
  }
  return true;
}

static void ensure_static_exports_loaded(void) {
  if (g_static_exports_loaded) return;
  g_static_exports_loaded = true;
  uint32_t count = 0;
  const PnpExportDesc *descs = parts_and_patterns_builtin_filter_exports(&count);
  (void)append_exports(descs, count, "<builtin>");
  count = 0;
  descs = pnp_get_static_exports(&count);
  if (count > 0) {
    (void)append_exports(descs, count, "<static>");
  }
}

bool parts_and_patterns_c_modules_load(const char *path) {
  if (!path || !path[0]) {
    fprintf(stderr, "[c-modules:error] Invalid empty module path\n");
    return false;
  }
  ensure_static_exports_loaded();
  if (!reserve_module_capacity(g_c_module_count + 1)) {
    fprintf(stderr, "[c-modules:error] Out of memory tracking C module '%s'\n", path);
    return false;
  }
  SDL_SharedObject *lib = SDL_LoadObject(path);
  if (!lib) {
    const char *err = SDL_GetError();
    fprintf(stderr, "[c-modules:error] Failed to load C module '%s': %s\n", path, err ? err : "unknown error");
    return false;
  }
  SDL_FunctionPointer sym = SDL_LoadFunction(lib, "pnp_get_module_exports");
  if (!sym) {
    fprintf(stderr, "[c-modules:error] C module '%s' missing symbol 'pnp_get_module_exports'\n", path);
    SDL_UnloadObject(lib);
    return false;
  }
  PnpGetExportsFn get_exports = NULL;
  memcpy(&get_exports, &sym, sizeof(get_exports));
  uint32_t count = 0;
  const PnpExportDesc *descs = get_exports(&count);
  if (!append_exports(descs, count, path)) {
    SDL_UnloadObject(lib);
    return false;
  }
  g_c_modules[g_c_module_count++] = lib;
  return true;
}

void parts_and_patterns_c_modules_unload_all(void) {
  free(g_c_exports);
  g_c_exports = NULL;
  g_c_export_count = 0;
  g_c_export_cap = 0;

  for (size_t i = g_c_module_count; i > 0; i--) {
    if (g_c_modules[i - 1]) {
      SDL_UnloadObject(g_c_modules[i - 1]);
      g_c_modules[i - 1] = NULL;
    }
  }
  free(g_c_modules);
  g_c_modules = NULL;
  g_c_module_count = 0;
  g_c_module_cap = 0;

  g_static_exports_loaded = false;
}

static bool extract_checked_int(
  JSContext *ctx,
  JSValueConst val,
  double min_val,
  double max_val,
  const char *type_name,
  uint32_t param_index,
  double *out
) {
  if (!JS_IsNumber(val)) {
    JS_ThrowTypeError(ctx, "Expected finite integer number for %s parameter %u", type_name, param_index);
    return false;
  }
  double d = 0.0;
  if (JS_ToFloat64(ctx, &d, val) != 0) {
    return false;
  }
  if (!isfinite(d) || trunc(d) != d) {
    JS_ThrowRangeError(ctx, "Expected finite integer for %s parameter %u", type_name, param_index);
    return false;
  }
  if (d < min_val || d > max_val) {
    JS_ThrowRangeError(ctx, "Value out of range for %s parameter %u", type_name, param_index);
    return false;
  }
  *out = d;
  return true;
}

static bool extract_typed_view(
  JSContext *ctx,
  JSValueConst val,
  uint8_t kind,
  uint32_t param_index,
  JSValue *out_ab,
  PnpRawView *out_view
) {
  *out_ab = JS_UNDEFINED;
  out_view->data = NULL;
  out_view->length = 0;

  int expected_type = -1;
  size_t elem_size = 0;
  const char *type_name = NULL;
  if (!view_kind_info(kind, &expected_type, &elem_size, &type_name)) {
    JS_ThrowTypeError(ctx, "Invalid view parameter type %u at index %u", (unsigned)kind, param_index);
    return false;
  }

  if (JS_GetTypedArrayType(val) != expected_type) {
    JS_ThrowTypeError(ctx, "Expected %s for parameter %u", type_name, param_index);
    return false;
  }

  size_t byte_offset = 0;
  size_t byte_len = 0;
  size_t bpe = 0;
  JSValue ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (JS_IsException(ab)) {
    return false;
  }

  if (bpe != elem_size || (byte_offset % elem_size) != 0 || (byte_len % elem_size) != 0) {
    JS_FreeValue(ctx, ab);
    JS_ThrowRangeError(ctx, "Misaligned or invalid %s view for parameter %u", type_name, param_index);
    return false;
  }

  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, ab);
  if (!raw && (ab_size > 0 || JS_HasException(ctx))) {
    JS_FreeValue(ctx, ab);
    return false;
  }

  if (byte_offset > ab_size || byte_len > ab_size - byte_offset) {
    JS_FreeValue(ctx, ab);
    JS_ThrowRangeError(ctx, "%s view out of bounds for parameter %u", type_name, param_index);
    return false;
  }

  size_t count = byte_len / elem_size;
  if (count > (size_t)UINT32_MAX) {
    JS_FreeValue(ctx, ab);
    JS_ThrowRangeError(ctx, "%s length exceeds uint32_t maximum for parameter %u", type_name, param_index);
    return false;
  }

  *out_ab = ab;
  out_view->length = (uint32_t)count;
  out_view->data = byte_len == 0 ? (void *)k_empty_view_sentinel : (void *)(raw + byte_offset);
  return true;
}

/* A column argument as read from JS, before its typed array is looked at. */
typedef struct ColumnParts {
  JSValue data;
  uint32_t offset;
  uint32_t stride;
  uint32_t length;
} ColumnParts;

static bool read_column_uint(
  JSContext *ctx,
  JSValueConst column,
  JSAtom atom,
  const char *property,
  uint32_t min_val,
  uint32_t param_index,
  uint32_t *out
) {
  JSValue val = JS_GetProperty(ctx, column, atom);
  if (JS_IsException(val)) return false;
  if (JS_VALUE_GET_TAG(val) == JS_TAG_INT && JS_VALUE_GET_INT(val) >= (int32_t)min_val) {
    *out = (uint32_t)JS_VALUE_GET_INT(val);
    return true;
  }
  if (!JS_IsNumber(val)) {
    JS_FreeValue(ctx, val);
    JS_ThrowTypeError(ctx, "Expected number for %s of column parameter %u", property, param_index);
    return false;
  }
  double d = 0.0;
  if (JS_ToFloat64(ctx, &d, val) != 0) return false;
  if (!isfinite(d) || trunc(d) != d || d < (double)min_val || d > (double)UINT32_MAX) {
    JS_ThrowRangeError(ctx, "Expected an integer of at least %u for %s of column parameter %u",
      min_val, property, param_index);
    return false;
  }
  *out = (uint32_t)d;
  return true;
}

/* Reading properties can run getters, so this happens before any argument's buffer is used. */
static bool read_column(JSContext *ctx, JSValueConst val, uint32_t param_index, ColumnParts *out) {
  if (!JS_IsObject(val)) {
    JS_ThrowTypeError(ctx, "Expected a { data, offset, stride, length } column for parameter %u", param_index);
    return false;
  }
  if (!read_column_uint(ctx, val, g_offset_atom, "offset", 0u, param_index, &out->offset) ||
      !read_column_uint(ctx, val, g_stride_atom, "stride", 1u, param_index, &out->stride) ||
      !read_column_uint(ctx, val, g_length_atom, "length", 0u, param_index, &out->length)) {
    return false;
  }
  out->data = JS_GetProperty(ctx, val, g_data_atom);
  return !JS_IsException(out->data);
}

/* Check that every row of a column lies inside its typed array and point at row 0. */
static bool extract_column(
  JSContext *ctx,
  const ColumnParts *parts,
  uint8_t kind,
  uint32_t param_index,
  JSValue *out_ab,
  PnpRawColumn *out_column
) {
  const uint8_t view_kind = column_view_kind(kind);
  PnpRawView view;
  if (!extract_typed_view(ctx, parts->data, view_kind, param_index, out_ab, &view)) return false;
  out_column->data = view.data;
  out_column->length = parts->length;
  out_column->stride = parts->stride;
  if (parts->length == 0) {
    out_column->data = k_empty_view_sentinel;
    return true;
  }
  /* offset + (length - 1) * stride < view.length, arranged so that nothing can overflow. */
  if (parts->offset >= view.length || parts->length - 1u > (view.length - 1u - parts->offset) / parts->stride) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    JS_ThrowRangeError(ctx, "Column out of bounds for parameter %u: offset %u, stride %u and length %u do not fit in %u elements",
      param_index, parts->offset, parts->stride, parts->length, view.length);
    return false;
  }
  int ta_type = 0;
  size_t elem_size = 0;
  const char *type_name = NULL;
  (void)view_kind_info(view_kind, &ta_type, &elem_size, &type_name);
  out_column->data = (const uint8_t *)view.data + (size_t)parts->offset * elem_size;
  return true;
}

static void free_column_data(JSContext *ctx, const PnpExportDesc *desc, const ColumnParts *columns, uint32_t count) {
  for (uint32_t i = 0; i < count; i++) {
    if (is_column_kind(desc->param_types[i])) JS_FreeValue(ctx, columns[i].data);
  }
}

static JSValue js_c_module_call(
  JSContext *ctx,
  JSValueConst this_val,
  int argc,
  JSValueConst *argv,
  int magic,
  JSValueConst *func_data
) {
  (void)this_val;
  (void)func_data;

  if (magic < 0 || (size_t)magic >= g_c_export_count) {
    return JS_ThrowReferenceError(ctx, "C module export is no longer loaded");
  }
  const PnpExportDesc *desc = &g_c_exports[(size_t)magic];
  if (argc < 0 || (uint32_t)argc != desc->param_count) {
    return JS_ThrowTypeError(
      ctx,
      "C module export '%s.%s' expects %u argument(s), got %d",
      desc->module_id,
      desc->name,
      desc->param_count,
      argc
    );
  }

  PnpArg stack_args[16];
  JSValue stack_abs[16];
  ColumnParts stack_columns[16];
  PnpArg *args = stack_args;
  JSValue *kept_abs = stack_abs;
  ColumnParts *columns = stack_columns;
  bool heap_alloc = false;

  if (desc->param_count > 16) {
    args = calloc(desc->param_count, sizeof(*args));
    kept_abs = malloc(desc->param_count * sizeof(*kept_abs));
    columns = malloc(desc->param_count * sizeof(*columns));
    if (!args || !kept_abs || !columns) {
      free(args);
      free(kept_abs);
      free(columns);
      return JS_ThrowOutOfMemory(ctx);
    }
    heap_alloc = true;
  }

  size_t kept_count = 0;
  uint32_t read_count = 0;
  for (; read_count < desc->param_count; read_count++) {
    if (!is_column_kind(desc->param_types[read_count])) continue;
    if (!read_column(ctx, argv[read_count], read_count, &columns[read_count])) goto fail;
  }

  for (uint32_t i = 0; i < desc->param_count; i++) {
    uint8_t kind = desc->param_types[i];
    switch (kind) {
      case PNP_TYPE_BOOL:
        if (!JS_IsBool(argv[i])) {
          JS_ThrowTypeError(ctx, "Expected boolean for bool parameter %u", i);
          goto fail;
        }
        args[i].b = JS_ToBool(ctx, argv[i]) != 0;
        break;
      case PNP_TYPE_F32: {
        if (!JS_IsNumber(argv[i])) {
          JS_ThrowTypeError(ctx, "Expected number for f32 parameter %u", i);
          goto fail;
        }
        double d = 0.0;
        if (JS_ToFloat64(ctx, &d, argv[i]) != 0) goto fail;
        args[i].f32 = (float)d;
        break;
      }
      case PNP_TYPE_F64: {
        if (!JS_IsNumber(argv[i])) {
          JS_ThrowTypeError(ctx, "Expected number for f64 parameter %u", i);
          goto fail;
        }
        double d = 0.0;
        if (JS_ToFloat64(ctx, &d, argv[i]) != 0) goto fail;
        args[i].f64 = d;
        break;
      }
      case PNP_TYPE_I8: {
        double d = 0.0;
        if (!extract_checked_int(ctx, argv[i], (double)INT8_MIN, (double)INT8_MAX, "i8", i, &d)) goto fail;
        args[i].i32 = (int32_t)d;
        break;
      }
      case PNP_TYPE_U8: {
        double d = 0.0;
        if (!extract_checked_int(ctx, argv[i], 0.0, (double)UINT8_MAX, "u8", i, &d)) goto fail;
        args[i].u32 = (uint32_t)d;
        break;
      }
      case PNP_TYPE_I16: {
        double d = 0.0;
        if (!extract_checked_int(ctx, argv[i], (double)INT16_MIN, (double)INT16_MAX, "i16", i, &d)) goto fail;
        args[i].i32 = (int32_t)d;
        break;
      }
      case PNP_TYPE_U16: {
        double d = 0.0;
        if (!extract_checked_int(ctx, argv[i], 0.0, (double)UINT16_MAX, "u16", i, &d)) goto fail;
        args[i].u32 = (uint32_t)d;
        break;
      }
      case PNP_TYPE_I32: {
        double d = 0.0;
        if (!extract_checked_int(ctx, argv[i], (double)INT32_MIN, (double)INT32_MAX, "i32", i, &d)) goto fail;
        args[i].i32 = (int32_t)d;
        break;
      }
      case PNP_TYPE_U32: {
        double d = 0.0;
        if (!extract_checked_int(ctx, argv[i], 0.0, (double)UINT32_MAX, "u32", i, &d)) goto fail;
        args[i].u32 = (uint32_t)d;
        break;
      }
      case PNP_TYPE_I64: {
        if (!JS_IsBigInt(ctx, argv[i])) {
          JS_ThrowTypeError(ctx, "Expected BigInt for i64 parameter %u", i);
          goto fail;
        }
        int64_t v = 0;
        if (JS_ToBigInt64(ctx, &v, argv[i]) != 0) goto fail;
        JSValue check = JS_NewBigInt64(ctx, v);
        if (JS_IsException(check)) goto fail;
        bool exact = JS_IsStrictEqual(ctx, argv[i], check);
        JS_FreeValue(ctx, check);
        if (!exact) {
          JS_ThrowRangeError(ctx, "BigInt out of range for i64 parameter %u", i);
          goto fail;
        }
        args[i].i64 = v;
        break;
      }
      case PNP_TYPE_U64: {
        if (!JS_IsBigInt(ctx, argv[i])) {
          JS_ThrowTypeError(ctx, "Expected BigInt for u64 parameter %u", i);
          goto fail;
        }
        uint64_t v = 0;
        if (JS_ToBigUint64(ctx, &v, argv[i]) != 0) goto fail;
        JSValue check = JS_NewBigUint64(ctx, v);
        if (JS_IsException(check)) goto fail;
        bool exact = JS_IsStrictEqual(ctx, argv[i], check);
        JS_FreeValue(ctx, check);
        if (!exact) {
          JS_ThrowRangeError(ctx, "BigInt out of range for u64 parameter %u", i);
          goto fail;
        }
        args[i].u64 = v;
        break;
      }
      case PNP_TYPE_F32_VIEW:
      case PNP_TYPE_F64_VIEW:
      case PNP_TYPE_I8_VIEW:
      case PNP_TYPE_U8_VIEW:
      case PNP_TYPE_I16_VIEW:
      case PNP_TYPE_U16_VIEW:
      case PNP_TYPE_I32_VIEW:
      case PNP_TYPE_U32_VIEW:
      case PNP_TYPE_I64_VIEW:
      case PNP_TYPE_U64_VIEW:
      case PNP_TYPE_MUT_F32_VIEW:
      case PNP_TYPE_MUT_F64_VIEW:
      case PNP_TYPE_MUT_I8_VIEW:
      case PNP_TYPE_MUT_U8_VIEW:
      case PNP_TYPE_MUT_I16_VIEW:
      case PNP_TYPE_MUT_U16_VIEW:
      case PNP_TYPE_MUT_I32_VIEW:
      case PNP_TYPE_MUT_U32_VIEW:
      case PNP_TYPE_MUT_I64_VIEW:
      case PNP_TYPE_MUT_U64_VIEW: {
        JSValue ab = JS_UNDEFINED;
        if (!extract_typed_view(ctx, argv[i], kind, i, &ab, &args[i].view)) goto fail;
        kept_abs[kept_count++] = ab;
        break;
      }
      case PNP_TYPE_F32_COLUMN:
      case PNP_TYPE_F64_COLUMN:
      case PNP_TYPE_I32_COLUMN:
      case PNP_TYPE_U32_COLUMN: {
        JSValue ab = JS_UNDEFINED;
        if (!extract_column(ctx, &columns[i], kind, i, &ab, &args[i].column)) goto fail;
        kept_abs[kept_count++] = ab;
        break;
      }
      default:
        JS_ThrowTypeError(ctx, "Unsupported C module parameter type %u at index %u", (unsigned)kind, i);
        goto fail;
    }
  }

  PnpArg ret;
  memset(&ret, 0, sizeof(ret));
  desc->thunk(args, &ret);

  for (size_t k = 0; k < kept_count; k++) {
    JS_FreeValue(ctx, kept_abs[k]);
  }
  free_column_data(ctx, desc, columns, read_count);
  if (heap_alloc) {
    free(args);
    free(kept_abs);
    free(columns);
  }

  switch (desc->return_type) {
    case PNP_TYPE_VOID: return JS_UNDEFINED;
    case PNP_TYPE_BOOL: return JS_NewBool(ctx, ret.b);
    case PNP_TYPE_F32: return JS_NewFloat64(ctx, (double)ret.f32);
    case PNP_TYPE_F64: return JS_NewFloat64(ctx, ret.f64);
    case PNP_TYPE_I8: return JS_NewInt32(ctx, (int32_t)(int8_t)ret.i32);
    case PNP_TYPE_U8: return JS_NewUint32(ctx, (uint32_t)(uint8_t)ret.u32);
    case PNP_TYPE_I16: return JS_NewInt32(ctx, (int32_t)(int16_t)ret.i32);
    case PNP_TYPE_U16: return JS_NewUint32(ctx, (uint32_t)(uint16_t)ret.u32);
    case PNP_TYPE_I32: return JS_NewInt32(ctx, ret.i32);
    case PNP_TYPE_U32: return JS_NewUint32(ctx, ret.u32);
    case PNP_TYPE_I64: return JS_NewBigInt64(ctx, ret.i64);
    case PNP_TYPE_U64: return JS_NewBigUint64(ctx, ret.u64);
    default: return JS_ThrowTypeError(ctx, "Unsupported C module return type %u", (unsigned)desc->return_type);
  }

fail:
  for (size_t k = 0; k < kept_count; k++) {
    JS_FreeValue(ctx, kept_abs[k]);
  }
  free_column_data(ctx, desc, columns, read_count);
  if (heap_alloc) {
    free(args);
    free(kept_abs);
    free(columns);
  }
  return JS_EXCEPTION;
}

static JSValue js_c_modules_has(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_FALSE;
  const char *module_id = JS_ToCString(ctx, argv[0]);
  if (!module_id) return JS_EXCEPTION;
  const char *name = JS_ToCString(ctx, argv[1]);
  if (!name) {
    JS_FreeCString(ctx, module_id);
    return JS_EXCEPTION;
  }
  bool found = find_export_index(module_id, name) >= 0;
  JS_FreeCString(ctx, name);
  JS_FreeCString(ctx, module_id);
  return JS_NewBool(ctx, found);
}

static JSValue js_c_modules_bind(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) {
    return JS_ThrowTypeError(ctx, "cModules.bind(moduleId, name) requires moduleId and name");
  }
  const char *module_id = JS_ToCString(ctx, argv[0]);
  if (!module_id) return JS_EXCEPTION;
  const char *name = JS_ToCString(ctx, argv[1]);
  if (!name) {
    JS_FreeCString(ctx, module_id);
    return JS_EXCEPTION;
  }
  ptrdiff_t idx = find_export_index(module_id, name);
  if (idx < 0) {
    JSValue err = JS_ThrowReferenceError(ctx, "C module export '%s.%s' is not loaded", module_id, name);
    JS_FreeCString(ctx, name);
    JS_FreeCString(ctx, module_id);
    return err;
  }
  JS_FreeCString(ctx, name);
  JS_FreeCString(ctx, module_id);
  const PnpExportDesc *desc = &g_c_exports[(size_t)idx];
  return JS_NewCFunctionData(ctx, js_c_module_call, (int)desc->param_count, (int)idx, 0, NULL);
}

static JSValue js_c_modules_list(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  (void)argc;
  (void)argv;
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  for (size_t i = 0; i < g_c_export_count; i++) {
    JSValue item = JS_NewObject(ctx);
    if (JS_IsException(item)) {
      JS_FreeValue(ctx, arr);
      return JS_EXCEPTION;
    }
    JS_SetPropertyStr(ctx, item, "moduleId", JS_NewString(ctx, g_c_exports[i].module_id));
    JS_SetPropertyStr(ctx, item, "name", JS_NewString(ctx, g_c_exports[i].name));
    JS_SetPropertyUint32(ctx, arr, (uint32_t)i, item);
  }
  return arr;
}

void install_c_modules_bindings(JSContext *ctx, JSValue host_obj) {
  ensure_static_exports_loaded();
  JSValue c_modules_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, c_modules_obj, "bind", JS_NewCFunction(ctx, js_c_modules_bind, "bind", 2));
  JS_SetPropertyStr(ctx, c_modules_obj, "has", JS_NewCFunction(ctx, js_c_modules_has, "has", 2));
  JS_SetPropertyStr(ctx, c_modules_obj, "list", JS_NewCFunction(ctx, js_c_modules_list, "list", 0));
  JS_SetPropertyStr(ctx, host_obj, "cModules", c_modules_obj);
  g_data_atom = JS_NewAtom(ctx, "data");
  g_offset_atom = JS_NewAtom(ctx, "offset");
  g_stride_atom = JS_NewAtom(ctx, "stride");
  g_length_atom = JS_NewAtom(ctx, "length");
}

/* Atoms belong to the runtime, so they are freed before it rather than on unload. */
void release_c_modules_bindings(JSContext *ctx) {
  JS_FreeAtom(ctx, g_data_atom);
  JS_FreeAtom(ctx, g_offset_atom);
  JS_FreeAtom(ctx, g_stride_atom);
  JS_FreeAtom(ctx, g_length_atom);
  g_data_atom = g_offset_atom = g_stride_atom = g_length_atom = JS_ATOM_NULL;
}
