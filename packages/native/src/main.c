#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "parts_and_patterns_host.h"
#include "parts_and_patterns_audio.h"
#include "parts_and_patterns_gltf.h"
#include "parts_and_patterns_gpu.h"
#include "parts_and_patterns_plugin_loader.h"
#include "parts_and_patterns_worker_io.h"

#include "quickjs.h"
#include <SDL3/SDL.h>
#include <SDL3_image/SDL_image.h>

#include <ctype.h>
#include <errno.h>
#include <math.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#ifdef _WIN32
#include <direct.h>
#include <io.h>
#define parts_and_patterns_mkdir(path) _mkdir(path)
#define pp_fileno _fileno
#define pp_fstat _fstat64
#define pp_stat_t struct __stat64
#define pp_is_reg_file(mode) (((mode) & _S_IFMT) == _S_IFREG)
#else
#include <unistd.h>
#define parts_and_patterns_mkdir(path) mkdir((path), 0755)
#define pp_fileno fileno
#define pp_fstat fstat
#define pp_stat_t struct stat
#define pp_is_reg_file(mode) S_ISREG(mode)
#endif

#define MAX_PENDING_FS 1024
#define MAX_GAMEPADS 16
#define MAX_READ_FILE_BYTES (256U * 1024U * 1024U)

typedef struct PendingFsPromise {
  uint32_t request_id;
  JSValue resolve_fn;
  JSValue reject_fn;
  bool active;
} PendingFsPromise;

typedef struct OpenGamepadSlot {
  bool in_use;
  SDL_JoystickID id;
  SDL_Gamepad *pad;
} OpenGamepadSlot;

typedef struct HostState {
  char asset_root[1024];
  char save_root[1024];
  char reload_bundle[1024];
  char asset_signal[1024];
  SDL_Window *window;
  PartsAndPatternsCursorMode cursor_mode;
  bool quit_requested;
  uint32_t next_req_id;
  PendingFsPromise pending_fs[MAX_PENDING_FS];
  OpenGamepadSlot gamepads[MAX_GAMEPADS];
} HostState;

static HostState g_host = {
  .asset_root = ".",
  .save_root = ".partsandpatterns-save",
  .reload_bundle = "",
  .asset_signal = "",
  .window = NULL,
  .cursor_mode = PARTS_AND_PATTERNS_CURSOR_VISIBLE,
  .quit_requested = false,
  .next_req_id = 1
};

static const uint8_t k_empty_u8 = 0;
static uint8_t k_empty_u8_mut = 0;
static const double k_empty_aligned = 0.0;

static bool is_safe_rel_path_len(const char *rel, size_t len) {
  if (!rel || len == 0) return false;
  if (memchr(rel, '\0', len) != NULL) return false;
  if (rel[0] == '/' || rel[0] == '\\') return false;
  if (len >= 2 && isalpha((unsigned char)rel[0]) && rel[1] == ':') return false;

  size_t i = 0;
  while (i < len) {
    size_t start = i;
    while (i < len && rel[i] != '/' && rel[i] != '\\') i++;
    size_t seg_len = i - start;
    if (seg_len == 2 && rel[start] == '.' && rel[start + 1] == '.') {
      return false;
    }
    if (i < len) i++;
  }
  return true;
}

static bool join_sandbox_path_len(const char *root, const char *rel, size_t rel_len, char *out, size_t out_size) {
  if (!is_safe_rel_path_len(rel, rel_len)) return false;
  int n = snprintf(out, out_size, "%s/%.*s", root, (int)rel_len, rel);
  return n > 0 && (size_t)n < out_size;
}

static void ensure_parent_dirs(const char *full_path) {
  char tmp[1024];
  size_t len = strlen(full_path);
  if (len >= sizeof(tmp)) return;
  memcpy(tmp, full_path, len + 1);
  for (char *p = tmp + 1; *p; p++) {
    if (*p == '/' || *p == '\\') {
      char saved = *p;
      *p = '\0';
      parts_and_patterns_mkdir(tmp);
      *p = saved;
    }
  }
}

static uint8_t *read_file_all(const char *path, size_t *out_len) {
  SDL_PathInfo info;
  if (!SDL_GetPathInfo(path, &info) || info.type != SDL_PATHTYPE_FILE) {
    return NULL;
  }
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  pp_stat_t st;
  if (pp_fstat(pp_fileno(f), &st) != 0 || !pp_is_reg_file(st.st_mode)) {
    fclose(f);
    return NULL;
  }
  if (st.st_size < 0 || (uint64_t)st.st_size > (uint64_t)MAX_READ_FILE_BYTES) {
    fclose(f);
    return NULL;
  }
  size_t sz = (size_t)st.st_size;
  uint8_t *buf = (uint8_t *)malloc(sz + 1);
  if (!buf) {
    fclose(f);
    return NULL;
  }
  size_t total_read = 0;
  while (total_read < sz) {
    size_t n = fread(buf + total_read, 1, sz - total_read, f);
    if (n == 0) break;
    total_read += n;
  }
  bool read_err = ferror(f) != 0;
  fclose(f);
  if (read_err) {
    free(buf);
    return NULL;
  }
  buf[total_read] = '\0';
  *out_len = total_read;
  return buf;
}

static JSValue make_uint8_array(JSContext *ctx, const uint8_t *data, size_t len) {
  const uint8_t *src = (data && len > 0) ? data : &k_empty_u8;
  return JS_NewUint8ArrayCopy(ctx, src, len);
}

static JSValue make_typed_array_enum(JSContext *ctx, JSTypedArrayEnum array_type, const void *data, size_t byte_len) {
  const uint8_t *src = (data && byte_len > 0) ? (const uint8_t *)data : &k_empty_u8;
  JSValue ab = JS_NewArrayBufferCopy(ctx, src, byte_len);
  if (JS_IsException(ab)) return ab;
  JSValue args[3] = { ab, JS_UNDEFINED, JS_UNDEFINED };
  JSValue ta = JS_NewTypedArray(ctx, 3, args, array_type);
  JS_FreeValue(ctx, ab);
  return ta;
}

static bool js_to_bool_checked(JSContext *ctx, JSValueConst val, bool *out) {
  int b = JS_ToBool(ctx, val);
  if (b < 0) return false;
  *out = b != 0;
  return true;
}

static uint8_t *get_byte_buffer_view(
  JSContext *ctx,
  JSValueConst val,
  bool allow_nullish,
  JSValue *out_ab,
  size_t *out_len,
  bool *out_ok
);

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

static JSValue js_fs_read_bytes_from(JSContext *ctx, const char *root, JSValueConst arg) {
  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, arg);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path_len(root, rel, rel_len, full, sizeof(full))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe sandbox path");
  }
  JS_FreeCString(ctx, rel);

  size_t len = 0;
  uint8_t *data = read_file_all(full, &len);
  if (!data) {
    return JS_ThrowReferenceError(ctx, "File not found: %s", full);
  }
  JSValue u8 = make_uint8_array(ctx, data, len);
  free(data);
  return u8;
}

static JSValue js_fs_read_text_from(JSContext *ctx, const char *root, JSValueConst arg) {
  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, arg);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path_len(root, rel, rel_len, full, sizeof(full))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe sandbox path");
  }
  JS_FreeCString(ctx, rel);

  size_t len = 0;
  uint8_t *data = read_file_all(full, &len);
  if (!data) {
    return JS_ThrowReferenceError(ctx, "File not found: %s", full);
  }
  JSValue str = JS_NewStringLen(ctx, (const char *)data, len);
  free(data);
  return str;
}

static JSValue js_fs_read_asset_bytes(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "readAssetBytes requires a path");
  return js_fs_read_bytes_from(ctx, g_host.asset_root, argv[0]);
}

static JSValue js_fs_read_asset_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "readAssetText requires a path");
  return js_fs_read_text_from(ctx, g_host.asset_root, argv[0]);
}

static JSValue js_fs_read_asset_bytes_async(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "readAssetBytesAsync requires a path");
  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, argv[0]);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path_len(g_host.asset_root, rel, rel_len, full, sizeof(full))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe sandbox path");
  }
  JS_FreeCString(ctx, rel);

  int slot = -1;
  for (int i = 0; i < MAX_PENDING_FS; i++) {
    if (!g_host.pending_fs[i].active) {
      slot = i;
      break;
    }
  }
  if (slot < 0) {
    return JS_ThrowInternalError(ctx, "Too many concurrent async fs requests");
  }

  JSValue funcs[2];
  JSValue promise = JS_NewPromiseCapability(ctx, funcs);
  if (JS_IsException(promise)) return promise;

  uint32_t req_id = g_host.next_req_id++;
  g_host.pending_fs[slot].request_id = req_id;
  g_host.pending_fs[slot].resolve_fn = funcs[0];
  g_host.pending_fs[slot].reject_fn = funcs[1];
  g_host.pending_fs[slot].active = true;

  if (!worker_io_enqueue_fs_read(req_id, full)) {
    JS_FreeValue(ctx, funcs[0]);
    JS_FreeValue(ctx, funcs[1]);
    g_host.pending_fs[slot].active = false;
    JS_FreeValue(ctx, promise);
    return JS_ThrowInternalError(ctx, "Worker I/O queue full");
  }

  return promise;
}

static JSValue js_fs_asset_exists(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, argv[0]);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  bool ok = join_sandbox_path_len(g_host.asset_root, rel, rel_len, full, sizeof(full));
  JS_FreeCString(ctx, rel);
  if (!ok) return JS_FALSE;
  SDL_PathInfo info;
  if (!SDL_GetPathInfo(full, &info) || info.type != SDL_PATHTYPE_FILE) return JS_FALSE;
  return JS_TRUE;
}

static JSValue js_fs_read_save_bytes(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "readSaveBytes requires a path");
  return js_fs_read_bytes_from(ctx, g_host.save_root, argv[0]);
}

static JSValue js_fs_write_save_bytes(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "writeSaveBytes requires (path, bytes)");
  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, argv[0]);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path_len(g_host.save_root, rel, rel_len, full, sizeof(full))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe save path");
  }
  JS_FreeCString(ctx, rel);

  JSValue ab = JS_UNDEFINED;
  size_t byte_len = 0;
  bool view_ok = false;
  uint8_t *ptr = get_byte_buffer_view(ctx, argv[1], false, &ab, &byte_len, &view_ok);
  if (!view_ok) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_EXCEPTION;
  }

  ensure_parent_dirs(full);
  FILE *f = fopen(full, "wb");
  if (!f) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_ThrowInternalError(ctx, "Failed to open save file for writing: %s", strerror(errno));
  }
  size_t written = byte_len > 0 ? fwrite(ptr, 1, byte_len, f) : 0;
  int close_rc = fclose(f);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (written != byte_len || close_rc != 0) {
    return JS_ThrowInternalError(ctx, "Short write to save file");
  }
  return JS_UNDEFINED;
}

static const float *get_f32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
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

static const uint32_t *get_u32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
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

static const uint8_t *get_u8_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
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

static void free_js_http_headers(WorkerHttpHeader *headers, size_t count) {
  if (!headers) return;
  for (size_t i = 0; i < count; i++) {
    free(headers[i].name);
    free(headers[i].value);
  }
  free(headers);
}

static JSValue js_http_request(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "http.request requires (method, url, options?)");
  const char *method = JS_ToCString(ctx, argv[0]);
  if (!method) return JS_EXCEPTION;
  const char *url = JS_ToCString(ctx, argv[1]);
  if (!url) {
    JS_FreeCString(ctx, method);
    return JS_EXCEPTION;
  }

  WorkerHttpRequestParams params;
  memset(&params, 0, sizeof(params));
  params.method = method;
  params.url = url;

  WorkerHttpHeader *headers = NULL;
  size_t header_count = 0;
  JSValue body_ab = JS_UNDEFINED;
  const char *body_str = NULL;

  if (argc >= 3 && !JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
    if (!JS_IsObject(argv[2])) {
      JS_FreeCString(ctx, method);
      JS_FreeCString(ctx, url);
      return JS_ThrowTypeError(ctx, "http.request options must be an object");
    }

    JSValue headers_val = JS_GetPropertyStr(ctx, argv[2], "headers");
    if (JS_IsException(headers_val)) goto fail_exc;
    if (!JS_IsUndefined(headers_val) && !JS_IsNull(headers_val)) {
      if (!JS_IsObject(headers_val)) {
        JS_FreeValue(ctx, headers_val);
        JS_ThrowTypeError(ctx, "http.request options.headers must be an object");
        goto fail_exc;
      }
      JSPropertyEnum *props = NULL;
      uint32_t prop_count = 0;
      if (JS_GetOwnPropertyNames(ctx, &props, &prop_count, headers_val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
        JS_FreeValue(ctx, headers_val);
        goto fail_exc;
      }
      if (prop_count > 0) {
        headers = (WorkerHttpHeader *)calloc(prop_count, sizeof(WorkerHttpHeader));
        if (!headers) {
          JS_FreePropertyEnum(ctx, props, prop_count);
          JS_FreeValue(ctx, headers_val);
          JS_ThrowOutOfMemory(ctx);
          goto fail_exc;
        }
        for (uint32_t i = 0; i < prop_count; i++) {
          const char *k = JS_AtomToCString(ctx, props[i].atom);
          if (!k) {
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            goto fail_exc;
          }
          JSValue v_val = JS_GetProperty(ctx, headers_val, props[i].atom);
          if (JS_IsException(v_val)) {
            JS_FreeCString(ctx, k);
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            goto fail_exc;
          }
          const char *v = JS_ToCString(ctx, v_val);
          JS_FreeValue(ctx, v_val);
          if (!v) {
            JS_FreeCString(ctx, k);
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            goto fail_exc;
          }
          size_t klen = strlen(k);
          size_t vlen = strlen(v);
          headers[header_count].name = (char *)malloc(klen + 1);
          headers[header_count].value = (char *)malloc(vlen + 1);
          if (!headers[header_count].name || !headers[header_count].value) {
            free(headers[header_count].name);
            free(headers[header_count].value);
            headers[header_count].name = NULL;
            headers[header_count].value = NULL;
            JS_FreeCString(ctx, k);
            JS_FreeCString(ctx, v);
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            JS_ThrowOutOfMemory(ctx);
            goto fail_exc;
          }
          memcpy(headers[header_count].name, k, klen + 1);
          memcpy(headers[header_count].value, v, vlen + 1);
          header_count++;
          JS_FreeCString(ctx, k);
          JS_FreeCString(ctx, v);
        }
      }
      JS_FreePropertyEnum(ctx, props, prop_count);
    }
    JS_FreeValue(ctx, headers_val);

    JSValue body_val = JS_GetPropertyStr(ctx, argv[2], "body");
    if (JS_IsException(body_val)) goto fail_exc;
    if (!JS_IsUndefined(body_val) && !JS_IsNull(body_val)) {
      if (JS_IsString(body_val)) {
        size_t slen = 0;
        body_str = JS_ToCStringLen(ctx, &slen, body_val);
        JS_FreeValue(ctx, body_val);
        if (!body_str) goto fail_exc;
        params.body = (const uint8_t *)body_str;
        params.body_len = slen;
        params.has_body = true;
      } else {
        size_t blen = 0;
        bool view_ok = false;
        uint8_t *bptr = get_byte_buffer_view(ctx, body_val, false, &body_ab, &blen, &view_ok);
        JS_FreeValue(ctx, body_val);
        if (!view_ok) goto fail_exc;
        params.body = bptr;
        params.body_len = blen;
        params.has_body = true;
      }
    } else {
      JS_FreeValue(ctx, body_val);
    }

    JSValue timeout_val = JS_GetPropertyStr(ctx, argv[2], "timeoutMs");
    if (JS_IsException(timeout_val)) goto fail_exc;
    if (!JS_IsUndefined(timeout_val) && !JS_IsNull(timeout_val)) {
      uint32_t tms = 0;
      if (JS_ToUint32(ctx, &tms, timeout_val) != 0) {
        JS_FreeValue(ctx, timeout_val);
        goto fail_exc;
      }
      params.timeout_ms = tms;
    }
    JS_FreeValue(ctx, timeout_val);

    JSValue ctimeout_val = JS_GetPropertyStr(ctx, argv[2], "connectTimeoutMs");
    if (JS_IsException(ctimeout_val)) goto fail_exc;
    if (!JS_IsUndefined(ctimeout_val) && !JS_IsNull(ctimeout_val)) {
      uint32_t ctms = 0;
      if (JS_ToUint32(ctx, &ctms, ctimeout_val) != 0) {
        JS_FreeValue(ctx, ctimeout_val);
        goto fail_exc;
      }
      params.connect_timeout_ms = ctms;
    }
    JS_FreeValue(ctx, ctimeout_val);

    JSValue max_resp_val = JS_GetPropertyStr(ctx, argv[2], "maxResponseBytes");
    if (JS_IsException(max_resp_val)) goto fail_exc;
    if (!JS_IsUndefined(max_resp_val) && !JS_IsNull(max_resp_val)) {
      int64_t mrb = 0;
      if (JS_ToInt64(ctx, &mrb, max_resp_val) != 0) {
        JS_FreeValue(ctx, max_resp_val);
        goto fail_exc;
      }
      if (mrb < 0) {
        JS_FreeValue(ctx, max_resp_val);
        JS_ThrowRangeError(ctx, "maxResponseBytes must be non-negative");
        goto fail_exc;
      }
      params.max_response_bytes = (size_t)mrb;
    }
    JS_FreeValue(ctx, max_resp_val);
  }

  params.headers = headers;
  params.header_count = header_count;

  uint32_t req_id = g_host.next_req_id++;
  bool ok = worker_io_enqueue_http_ex(req_id, &params);

  free_js_http_headers(headers, header_count);
  if (body_str) JS_FreeCString(ctx, body_str);
  if (!JS_IsUndefined(body_ab)) JS_FreeValue(ctx, body_ab);
  JS_FreeCString(ctx, method);
  JS_FreeCString(ctx, url);

  if (!ok) {
    return JS_ThrowInternalError(ctx, "Failed to enqueue HTTP request (invalid arguments or queue full)");
  }
  return JS_NewUint32(ctx, req_id);

fail_exc:
  free_js_http_headers(headers, header_count);
  if (body_str) JS_FreeCString(ctx, body_str);
  if (!JS_IsUndefined(body_ab)) JS_FreeValue(ctx, body_ab);
  JS_FreeCString(ctx, method);
  JS_FreeCString(ctx, url);
  return JS_EXCEPTION;
}

static JSValue js_http_cancel(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t req_id = 0;
  if (JS_ToUint32(ctx, &req_id, argv[0]) != 0) return JS_EXCEPTION;
  worker_io_cancel(req_id);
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

static JSValue js_request_quit(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)ctx; (void)this_val; (void)argc; (void)argv;
  g_host.quit_requested = true;
  return JS_UNDEFINED;
}

static void get_window_metrics_values(int *lw, int *lh, int *pw, int *ph, double *dpi_scale, double *display_scale) {
  *lw = 0;
  *lh = 0;
  *pw = 0;
  *ph = 0;
  *dpi_scale = 1.0;
  *display_scale = 1.0;
  if (!g_host.window) return;

  SDL_GetWindowSize(g_host.window, lw, lh);
  SDL_GetWindowSizeInPixels(g_host.window, pw, ph);
  if (*pw <= 0) *pw = *lw;
  if (*ph <= 0) *ph = *lh;

  float density = SDL_GetWindowPixelDensity(g_host.window);
  float dscale = SDL_GetWindowDisplayScale(g_host.window);
  if (dscale > 0.0f) *display_scale = (double)dscale;
  if (density > 0.0f) {
    *dpi_scale = (double)density;
  } else if (*lw > 0 && *pw > 0) {
    *dpi_scale = (double)(*pw) / (double)(*lw);
  }
}

static JSValue js_get_window_size(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  int w = 0, h = 0;
  if (g_host.window) {
    SDL_GetWindowSize(g_host.window, &w, &h);
  }
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "width", JS_NewInt32(ctx, w));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, h));
  return obj;
}

static JSValue js_get_window_metrics(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  int lw = 0, lh = 0, pw = 0, ph = 0;
  double dpi_scale = 1.0, display_scale = 1.0;
  get_window_metrics_values(&lw, &lh, &pw, &ph, &dpi_scale, &display_scale);
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "logicalWidth", JS_NewInt32(ctx, lw));
  JS_SetPropertyStr(ctx, obj, "logicalHeight", JS_NewInt32(ctx, lh));
  JS_SetPropertyStr(ctx, obj, "pixelWidth", JS_NewInt32(ctx, pw));
  JS_SetPropertyStr(ctx, obj, "pixelHeight", JS_NewInt32(ctx, ph));
  JS_SetPropertyStr(ctx, obj, "dpiScale", JS_NewFloat64(ctx, dpi_scale));
  JS_SetPropertyStr(ctx, obj, "displayScale", JS_NewFloat64(ctx, display_scale));
  return obj;
}

static bool apply_window_cursor_mode(PartsAndPatternsCursorMode mode) {
  g_host.cursor_mode = mode;
  if (!g_host.window) return true;

  switch (mode) {
    case PARTS_AND_PATTERNS_CURSOR_VISIBLE:
      SDL_SetWindowRelativeMouseMode(g_host.window, false);
      SDL_SetWindowMouseGrab(g_host.window, false);
      SDL_SetWindowMouseRect(g_host.window, NULL);
      SDL_ShowCursor();
      return true;
    case PARTS_AND_PATTERNS_CURSOR_HIDDEN:
      SDL_SetWindowRelativeMouseMode(g_host.window, false);
      SDL_SetWindowMouseGrab(g_host.window, false);
      SDL_SetWindowMouseRect(g_host.window, NULL);
      SDL_HideCursor();
      return true;
    case PARTS_AND_PATTERNS_CURSOR_LOCKED: {
      SDL_SetWindowMouseRect(g_host.window, NULL);
      SDL_SetWindowMouseGrab(g_host.window, false);
      bool rel_ok = SDL_SetWindowRelativeMouseMode(g_host.window, true);
      if (!rel_ok) {
        SDL_HideCursor();
      }
      return rel_ok;
    }
    case PARTS_AND_PATTERNS_CURSOR_CONFINED: {
      SDL_SetWindowRelativeMouseMode(g_host.window, false);
      SDL_ShowCursor();
      int w = 0, h = 0;
      SDL_GetWindowSize(g_host.window, &w, &h);
      SDL_Rect rect = { 0, 0, w > 0 ? w : 1, h > 0 ? h : 1 };
      bool rect_ok = SDL_SetWindowMouseRect(g_host.window, &rect);
      bool grab_ok = SDL_SetWindowMouseGrab(g_host.window, true);
      return rect_ok || grab_ok;
    }
    default:
      return false;
  }
}

static JSValue js_set_cursor_mode(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "setCursorMode requires a CursorMode value");
  int32_t mode = 0;
  if (JS_ToInt32(ctx, &mode, argv[0]) != 0) return JS_EXCEPTION;
  if (mode < PARTS_AND_PATTERNS_CURSOR_VISIBLE || mode > PARTS_AND_PATTERNS_CURSOR_CONFINED) {
    return JS_ThrowRangeError(ctx, "Invalid CursorMode value: %d", mode);
  }
  bool ok = apply_window_cursor_mode((PartsAndPatternsCursorMode)mode);
  return JS_NewBool(ctx, ok);
}

static JSValue js_get_cursor_mode(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewInt32(ctx, (int32_t)g_host.cursor_mode);
}

static JSValue js_set_text_input_enabled(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "setTextInputEnabled requires a boolean");
  bool enabled = false;
  if (!js_to_bool_checked(ctx, argv[0], &enabled)) return JS_EXCEPTION;
  if (!g_host.window) return JS_FALSE;
  bool ok = enabled ? SDL_StartTextInput(g_host.window) : SDL_StopTextInput(g_host.window);
  return JS_NewBool(ctx, ok);
}

static SDL_Gamepad *find_open_gamepad(SDL_JoystickID id) {
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (g_host.gamepads[i].in_use && g_host.gamepads[i].id == id) {
      return g_host.gamepads[i].pad;
    }
  }
  return NULL;
}

static SDL_Gamepad *open_gamepad_slot(SDL_JoystickID id) {
  SDL_Gamepad *existing = find_open_gamepad(id);
  if (existing) return existing;
  SDL_Gamepad *pad = SDL_OpenGamepad(id);
  if (!pad) return NULL;
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (!g_host.gamepads[i].in_use) {
      g_host.gamepads[i].in_use = true;
      g_host.gamepads[i].id = id;
      g_host.gamepads[i].pad = pad;
      return pad;
    }
  }
  SDL_CloseGamepad(pad);
  return NULL;
}

static void close_gamepad_slot(SDL_JoystickID id) {
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (g_host.gamepads[i].in_use && g_host.gamepads[i].id == id) {
      if (g_host.gamepads[i].pad) {
        SDL_CloseGamepad(g_host.gamepads[i].pad);
      }
      g_host.gamepads[i].in_use = false;
      g_host.gamepads[i].id = 0;
      g_host.gamepads[i].pad = NULL;
      return;
    }
  }
}

static void close_all_gamepads(void) {
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (g_host.gamepads[i].in_use) {
      if (g_host.gamepads[i].pad) {
        SDL_CloseGamepad(g_host.gamepads[i].pad);
      }
      g_host.gamepads[i].in_use = false;
      g_host.gamepads[i].id = 0;
      g_host.gamepads[i].pad = NULL;
    }
  }
}

static JSValue js_rumble_gamepad(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_ThrowTypeError(ctx, "rumbleGamepad requires (gamepadId, lowFrequency, highFrequency, durationMs)");
  uint32_t gamepad_id = 0;
  double low_f = 0.0, high_f = 0.0, dur_ms = 0.0;
  if (JS_ToUint32(ctx, &gamepad_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &low_f, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &high_f, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &dur_ms, argv[3]) != 0) return JS_EXCEPTION;

  SDL_Gamepad *pad = find_open_gamepad((SDL_JoystickID)gamepad_id);
  if (!pad) return JS_FALSE;

  if (!isfinite(low_f) || low_f < 0.0) low_f = 0.0;
  if (low_f > 1.0) low_f = 1.0;
  if (!isfinite(high_f) || high_f < 0.0) high_f = 0.0;
  if (high_f > 1.0) high_f = 1.0;
  if (!isfinite(dur_ms) || dur_ms < 0.0) dur_ms = 0.0;
  if (dur_ms > 60000.0) dur_ms = 60000.0;

  Uint16 low_u16 = (Uint16)(low_f * 65535.0 + 0.5);
  Uint16 high_u16 = (Uint16)(high_f * 65535.0 + 0.5);
  Uint32 duration_u32 = (Uint32)(dur_ms + 0.5);
  bool ok = SDL_RumbleGamepad(pad, low_u16, high_u16, duration_u32);
  return JS_NewBool(ctx, ok);
}

static void pump_fs_completions(JSContext *ctx) {
  WorkerCompletion comp;
  while (worker_io_pop_fs_completion(&comp)) {
    for (int i = 0; i < MAX_PENDING_FS; i++) {
      if (g_host.pending_fs[i].active && g_host.pending_fs[i].request_id == comp.request_id) {
        JSValue res_fn = g_host.pending_fs[i].resolve_fn;
        JSValue rej_fn = g_host.pending_fs[i].reject_fn;
        g_host.pending_fs[i].active = false;

        if (comp.ok) {
          JSValue u8 = make_uint8_array(ctx, comp.data, comp.data_len);
          if (JS_IsException(u8)) {
            JSValue exc = JS_GetException(ctx);
            JSValue ret = JS_Call(ctx, rej_fn, JS_UNDEFINED, 1, &exc);
            if (JS_IsException(ret)) {
              JS_FreeValue(ctx, JS_GetException(ctx));
            } else {
              JS_FreeValue(ctx, ret);
            }
            JS_FreeValue(ctx, exc);
          } else {
            JSValue ret = JS_Call(ctx, res_fn, JS_UNDEFINED, 1, &u8);
            if (JS_IsException(ret)) {
              JS_FreeValue(ctx, JS_GetException(ctx));
            } else {
              JS_FreeValue(ctx, ret);
            }
            JS_FreeValue(ctx, u8);
          }
        } else {
          JSValue err = JS_NewError(ctx);
          if (!JS_IsException(err)) {
            JS_SetPropertyStr(ctx, err, "message", JS_NewString(ctx, comp.error));
          } else {
            JS_FreeValue(ctx, JS_GetException(ctx));
            err = JS_NewString(ctx, comp.error);
          }
          JSValue ret = JS_Call(ctx, rej_fn, JS_UNDEFINED, 1, &err);
          if (JS_IsException(ret)) {
            JS_FreeValue(ctx, JS_GetException(ctx));
          } else {
            JS_FreeValue(ctx, ret);
          }
          JS_FreeValue(ctx, err);
        }
        JS_FreeValue(ctx, res_fn);
        JS_FreeValue(ctx, rej_fn);
        break;
      }
    }
    worker_completion_free(&comp);
  }
}

static JSValue js_http_poll(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;

  WorkerCompletion comp;
  uint32_t http_idx = 0;
  while (worker_io_pop_http_completion(&comp)) {
    JSValue item = JS_NewObject(ctx);
    if (JS_IsException(item)) {
      worker_completion_free(&comp);
      JS_FreeValue(ctx, arr);
      return JS_EXCEPTION;
    }
    JS_SetPropertyStr(ctx, item, "requestId", JS_NewUint32(ctx, comp.request_id));
    if (comp.ok) {
      JSValue body_u8 = make_uint8_array(ctx, comp.data, comp.data_len);
      if (JS_IsException(body_u8)) {
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JSValue headers_obj = JS_NewObject(ctx);
      if (JS_IsException(headers_obj)) {
        JS_FreeValue(ctx, body_u8);
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      for (size_t i = 0; i < comp.header_count; i++) {
        if (comp.headers[i].name && comp.headers[i].value) {
          JSValue val_str = JS_NewString(ctx, comp.headers[i].value);
          if (JS_IsException(val_str)) {
            JS_FreeValue(ctx, headers_obj);
            JS_FreeValue(ctx, body_u8);
            JS_FreeValue(ctx, item);
            worker_completion_free(&comp);
            JS_FreeValue(ctx, arr);
            return JS_EXCEPTION;
          }
          JS_SetPropertyStr(ctx, headers_obj, comp.headers[i].name, val_str);
        }
      }
      JSValue status_text = JS_NewString(ctx, comp.http_status_text);
      if (JS_IsException(status_text)) {
        JS_FreeValue(ctx, headers_obj);
        JS_FreeValue(ctx, body_u8);
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JS_SetPropertyStr(ctx, item, "status", JS_NewInt32(ctx, comp.http_status));
      JS_SetPropertyStr(ctx, item, "statusText", status_text);
      JS_SetPropertyStr(ctx, item, "headers", headers_obj);
      JS_SetPropertyStr(ctx, item, "body", body_u8);
    } else {
      JSValue err_str = JS_NewString(ctx, comp.error);
      if (JS_IsException(err_str)) {
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JS_SetPropertyStr(ctx, item, "error", err_str);
    }
    JS_SetPropertyUint32(ctx, arr, http_idx++, item);
    worker_completion_free(&comp);
  }
  return arr;
}

static bool has_pending_fs_promises(void) {
  for (int i = 0; i < MAX_PENDING_FS; i++) {
    if (g_host.pending_fs[i].active) return true;
  }
  return false;
}

static void free_pending_fs_promises(JSContext *ctx) {
  for (int i = 0; i < MAX_PENDING_FS; i++) {
    if (g_host.pending_fs[i].active) {
      JS_FreeValue(ctx, g_host.pending_fs[i].resolve_fn);
      JS_FreeValue(ctx, g_host.pending_fs[i].reject_fn);
      g_host.pending_fs[i].active = false;
    }
  }
}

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

typedef struct JsGltfExternalBuffers {
  PartsAndPatternsGltfExternalBuffer *entries;
  JSValue *ab_refs;
  const char **uris;
  size_t count;
} JsGltfExternalBuffers;

static void free_js_gltf_external_buffers(JSContext *ctx, JsGltfExternalBuffers *bufs) {
  if (!bufs) return;
  for (size_t i = 0; i < bufs->count; i++) {
    if (bufs->uris && bufs->uris[i]) {
      JS_FreeCString(ctx, bufs->uris[i]);
    }
    if (bufs->ab_refs && !JS_IsUndefined(bufs->ab_refs[i])) {
      JS_FreeValue(ctx, bufs->ab_refs[i]);
    }
  }
  free(bufs->entries);
  free(bufs->ab_refs);
  free(bufs->uris);
  memset(bufs, 0, sizeof(*bufs));
}

static bool extract_js_gltf_external_buffers(
  JSContext *ctx,
  JSValueConst val,
  JsGltfExternalBuffers *out
) {
  memset(out, 0, sizeof(*out));
  if (JS_IsUndefined(val) || JS_IsNull(val)) {
    return true;
  }
  if (!JS_IsObject(val)) {
    JS_ThrowTypeError(ctx, "externalBuffers must be an object mapping URI to Uint8Array");
    return false;
  }

  JSPropertyEnum *props = NULL;
  uint32_t prop_count = 0;
  if (JS_GetOwnPropertyNames(ctx, &props, &prop_count, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    return false;
  }
  if (prop_count == 0) {
    JS_FreePropertyEnum(ctx, props, prop_count);
    return true;
  }

  out->entries = (PartsAndPatternsGltfExternalBuffer *)calloc(prop_count, sizeof(PartsAndPatternsGltfExternalBuffer));
  out->ab_refs = (JSValue *)calloc(prop_count, sizeof(JSValue));
  out->uris = (const char **)calloc(prop_count, sizeof(const char *));
  if (!out->entries || !out->ab_refs || !out->uris) {
    JS_FreePropertyEnum(ctx, props, prop_count);
    free_js_gltf_external_buffers(ctx, out);
    JS_ThrowOutOfMemory(ctx);
    return false;
  }
  for (uint32_t i = 0; i < prop_count; i++) {
    out->ab_refs[i] = JS_UNDEFINED;
  }
  out->count = prop_count;

  for (uint32_t i = 0; i < prop_count; i++) {
    const char *uri = JS_AtomToCString(ctx, props[i].atom);
    if (!uri) {
      JS_FreePropertyEnum(ctx, props, prop_count);
      free_js_gltf_external_buffers(ctx, out);
      return false;
    }
    out->uris[i] = uri;

    JSValue prop_val = JS_GetProperty(ctx, val, props[i].atom);
    if (JS_IsException(prop_val)) {
      JS_FreePropertyEnum(ctx, props, prop_count);
      free_js_gltf_external_buffers(ctx, out);
      return false;
    }

    size_t blen = 0;
    const uint8_t *bptr = get_u8_view(ctx, prop_val, &out->ab_refs[i], &blen);
    JS_FreeValue(ctx, prop_val);
    if (!bptr) {
      JS_FreePropertyEnum(ctx, props, prop_count);
      free_js_gltf_external_buffers(ctx, out);
      return false;
    }

    out->entries[i].uri = uri;
    out->entries[i].bytes = bptr;
    out->entries[i].byte_len = blen;
  }

  JS_FreePropertyEnum(ctx, props, prop_count);
  return true;
}

static JSValue make_js_parsed_mesh(JSContext *ctx, const PartsAndPatternsParsedMesh *parsed) {
  JSValue pos = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->positions, parsed->vertex_count * 3 * sizeof(float));
  if (JS_IsException(pos)) return pos;
  JSValue norm = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->normals, parsed->vertex_count * 3 * sizeof(float));
  if (JS_IsException(norm)) { JS_FreeValue(ctx, pos); return norm; }
  JSValue uv = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->uvs, parsed->vertex_count * 2 * sizeof(float));
  if (JS_IsException(uv)) { JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); return uv; }
  JSValue tan = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->tangents, parsed->vertex_count * 4 * sizeof(float));
  if (JS_IsException(tan)) { JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); JS_FreeValue(ctx, uv); return tan; }
  JSValue idx = make_typed_array_enum(ctx, JS_TYPED_ARRAY_UINT32, parsed->indices, parsed->index_count * sizeof(uint32_t));
  if (JS_IsException(idx)) {
    JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); JS_FreeValue(ctx, uv); JS_FreeValue(ctx, tan);
    return idx;
  }

  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) {
    JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); JS_FreeValue(ctx, uv); JS_FreeValue(ctx, tan); JS_FreeValue(ctx, idx);
    return obj;
  }
  JS_SetPropertyStr(ctx, obj, "positions", pos);
  JS_SetPropertyStr(ctx, obj, "normals", norm);
  JS_SetPropertyStr(ctx, obj, "uvs", uv);
  JS_SetPropertyStr(ctx, obj, "tangents", tan);
  JS_SetPropertyStr(ctx, obj, "indices", idx);
  JS_SetPropertyStr(ctx, obj, "materialIndex", JS_NewInt32(ctx, parsed->material_index));
  return obj;
}

static JSValue make_js_float_array(JSContext *ctx, const float *vals, size_t count) {
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  for (size_t i = 0; i < count; i++) {
    JS_SetPropertyUint32(ctx, arr, (uint32_t)i, JS_NewFloat64(ctx, (double)vals[i]));
  }
  return arr;
}

static JSValue make_js_u32_array(JSContext *ctx, const uint32_t *vals, size_t count) {
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  for (size_t i = 0; i < count; i++) {
    JS_SetPropertyUint32(ctx, arr, (uint32_t)i, JS_NewUint32(ctx, vals[i]));
  }
  return arr;
}

static JSValue js_gltf_parse_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "gltf.parseMesh requires (bytes, meshIndex?, primitiveIndex?, externalBuffers?)");
  uint32_t mesh_index = 0;
  if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
    if (JS_ToUint32(ctx, &mesh_index, argv[1]) != 0) return JS_EXCEPTION;
  }
  int32_t primitive_index = -1;
  if (argc >= 3 && !JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
    if (JS_ToInt32(ctx, &primitive_index, argv[2]) != 0) return JS_EXCEPTION;
  }
  JsGltfExternalBuffers ext_bufs;
  memset(&ext_bufs, 0, sizeof(ext_bufs));
  if (argc >= 4 && !extract_js_gltf_external_buffers(ctx, argv[3], &ext_bufs)) {
    return JS_EXCEPTION;
  }

  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[0], &ab, &len);
  if (!bytes || len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    free_js_gltf_external_buffers(ctx, &ext_bufs);
    if (!bytes) return JS_EXCEPTION;
    return JS_ThrowTypeError(ctx, "Expected non-empty Uint8Array");
  }

  PartsAndPatternsParsedMesh parsed;
  char err[256] = { 0 };
  bool ok = parts_and_patterns_gltf_parse_mesh_ex(
    bytes,
    len,
    mesh_index,
    primitive_index,
    ext_bufs.entries,
    ext_bufs.count,
    &parsed,
    err,
    sizeof(err)
  );
  JS_FreeValue(ctx, ab);
  free_js_gltf_external_buffers(ctx, &ext_bufs);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "glTF parse error: %s", err);
  }

  JSValue obj = make_js_parsed_mesh(ctx, &parsed);
  parts_and_patterns_parsed_mesh_free(&parsed);
  return obj;
}

static JSValue js_gltf_parse_scene(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "gltf.parseScene requires (bytes, externalBuffers?)");

  JsGltfExternalBuffers ext_bufs;
  memset(&ext_bufs, 0, sizeof(ext_bufs));
  if (argc >= 2 && !extract_js_gltf_external_buffers(ctx, argv[1], &ext_bufs)) {
    return JS_EXCEPTION;
  }

  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[0], &ab, &len);
  if (!bytes || len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    free_js_gltf_external_buffers(ctx, &ext_bufs);
    if (!bytes) return JS_EXCEPTION;
    return JS_ThrowTypeError(ctx, "Expected non-empty Uint8Array");
  }

  PartsAndPatternsParsedGltf parsed;
  char err[256] = { 0 };
  bool ok = parts_and_patterns_gltf_parse_scene(
    bytes,
    len,
    ext_bufs.entries,
    ext_bufs.count,
    &parsed,
    err,
    sizeof(err)
  );
  JS_FreeValue(ctx, ab);
  free_js_gltf_external_buffers(ctx, &ext_bufs);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "glTF scene parse error: %s", err);
  }

  JSValue root = JS_NewObject(ctx);
  if (JS_IsException(root)) {
    parts_and_patterns_parsed_gltf_free(&parsed);
    return root;
  }
  JS_SetPropertyStr(ctx, root, "defaultSceneIndex", JS_NewInt32(ctx, parsed.default_scene_index));

  JSValue meshes_arr = JS_NewArray(ctx);
  for (size_t m = 0; m < parsed.mesh_count; m++) {
    const PartsAndPatternsGltfMesh *mesh = &parsed.meshes[m];
    JSValue m_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, m_obj, "name", JS_NewString(ctx, mesh->name ? mesh->name : ""));
    JSValue prims_arr = JS_NewArray(ctx);
    for (size_t p = 0; p < mesh->primitive_count; p++) {
      JSValue p_obj = make_js_parsed_mesh(ctx, &mesh->primitives[p]);
      if (JS_IsException(p_obj)) {
        JS_FreeValue(ctx, prims_arr);
        JS_FreeValue(ctx, m_obj);
        JS_FreeValue(ctx, meshes_arr);
        JS_FreeValue(ctx, root);
        parts_and_patterns_parsed_gltf_free(&parsed);
        return p_obj;
      }
      JS_SetPropertyUint32(ctx, prims_arr, (uint32_t)p, p_obj);
    }
    JS_SetPropertyStr(ctx, m_obj, "primitives", prims_arr);
    JS_SetPropertyUint32(ctx, meshes_arr, (uint32_t)m, m_obj);
  }
  JS_SetPropertyStr(ctx, root, "meshes", meshes_arr);

  JSValue mats_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.material_count; i++) {
    const PartsAndPatternsGltfMaterial *mat = &parsed.materials[i];
    JSValue mat_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, mat_obj, "name", JS_NewString(ctx, mat->name ? mat->name : ""));
    JS_SetPropertyStr(ctx, mat_obj, "baseColorFactor", make_js_float_array(ctx, mat->base_color_factor, 4));
    JS_SetPropertyStr(ctx, mat_obj, "emissiveFactor", make_js_float_array(ctx, mat->emissive_factor, 3));
    JS_SetPropertyStr(ctx, mat_obj, "metallicFactor", JS_NewFloat64(ctx, (double)mat->metallic_factor));
    JS_SetPropertyStr(ctx, mat_obj, "roughnessFactor", JS_NewFloat64(ctx, (double)mat->roughness_factor));
    const char *alpha_str = "opaque";
    if (mat->alpha_mode == PARTS_AND_PATTERNS_GLTF_ALPHA_MASK) alpha_str = "mask";
    else if (mat->alpha_mode == PARTS_AND_PATTERNS_GLTF_ALPHA_BLEND) alpha_str = "blend";
    JS_SetPropertyStr(ctx, mat_obj, "alphaMode", JS_NewString(ctx, alpha_str));
    JS_SetPropertyStr(ctx, mat_obj, "alphaCutoff", JS_NewFloat64(ctx, (double)mat->alpha_cutoff));
    JS_SetPropertyStr(ctx, mat_obj, "normalScale", JS_NewFloat64(ctx, (double)mat->normal_scale));
    JS_SetPropertyStr(ctx, mat_obj, "occlusionStrength", JS_NewFloat64(ctx, (double)mat->occlusion_strength));
    JS_SetPropertyStr(ctx, mat_obj, "doubleSided", JS_NewBool(ctx, mat->double_sided));
    JS_SetPropertyStr(ctx, mat_obj, "unlit", JS_NewBool(ctx, mat->unlit));
    JS_SetPropertyStr(ctx, mat_obj, "baseColorImageIndex", JS_NewInt32(ctx, mat->base_color_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "metallicRoughnessImageIndex", JS_NewInt32(ctx, mat->metallic_roughness_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "normalImageIndex", JS_NewInt32(ctx, mat->normal_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "occlusionImageIndex", JS_NewInt32(ctx, mat->occlusion_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "emissiveImageIndex", JS_NewInt32(ctx, mat->emissive_image_index));
    JS_SetPropertyUint32(ctx, mats_arr, (uint32_t)i, mat_obj);
  }
  JS_SetPropertyStr(ctx, root, "materials", mats_arr);

  JSValue imgs_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.image_count; i++) {
    const PartsAndPatternsGltfImage *img = &parsed.images[i];
    JSValue img_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, img_obj, "name", JS_NewString(ctx, img->name ? img->name : ""));
    JS_SetPropertyStr(ctx, img_obj, "uri", img->uri ? JS_NewString(ctx, img->uri) : JS_NULL);
    JS_SetPropertyStr(ctx, img_obj, "mimeType", img->mime_type ? JS_NewString(ctx, img->mime_type) : JS_NULL);
    if (img->bytes && img->byte_len > 0) {
      JSValue b_arr = make_uint8_array(ctx, img->bytes, img->byte_len);
      if (JS_IsException(b_arr)) {
        JS_FreeValue(ctx, img_obj);
        JS_FreeValue(ctx, imgs_arr);
        JS_FreeValue(ctx, root);
        parts_and_patterns_parsed_gltf_free(&parsed);
        return b_arr;
      }
      JS_SetPropertyStr(ctx, img_obj, "bytes", b_arr);
    } else {
      JS_SetPropertyStr(ctx, img_obj, "bytes", JS_NULL);
    }
    JS_SetPropertyUint32(ctx, imgs_arr, (uint32_t)i, img_obj);
  }
  JS_SetPropertyStr(ctx, root, "images", imgs_arr);

  JSValue nodes_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.node_count; i++) {
    const PartsAndPatternsGltfNode *node = &parsed.nodes[i];
    JSValue node_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, node_obj, "name", JS_NewString(ctx, node->name ? node->name : ""));
    JS_SetPropertyStr(ctx, node_obj, "parentIndex", JS_NewInt32(ctx, node->parent_index));
    JS_SetPropertyStr(ctx, node_obj, "meshIndex", JS_NewInt32(ctx, node->mesh_index));
    JS_SetPropertyStr(ctx, node_obj, "translation", make_js_float_array(ctx, node->translation, 3));
    JS_SetPropertyStr(ctx, node_obj, "rotation", make_js_float_array(ctx, node->rotation, 4));
    JS_SetPropertyStr(ctx, node_obj, "scale", make_js_float_array(ctx, node->scale, 3));
    JS_SetPropertyStr(ctx, node_obj, "children", make_js_u32_array(ctx, node->children, node->child_count));
    JS_SetPropertyUint32(ctx, nodes_arr, (uint32_t)i, node_obj);
  }
  JS_SetPropertyStr(ctx, root, "nodes", nodes_arr);

  JSValue scenes_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.scene_count; i++) {
    const PartsAndPatternsGltfSceneDef *sc = &parsed.scenes[i];
    JSValue sc_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, sc_obj, "name", JS_NewString(ctx, sc->name ? sc->name : ""));
    JS_SetPropertyStr(ctx, sc_obj, "rootNodes", make_js_u32_array(ctx, sc->root_nodes, sc->root_node_count));
    JS_SetPropertyUint32(ctx, scenes_arr, (uint32_t)i, sc_obj);
  }
  JS_SetPropertyStr(ctx, root, "scenes", scenes_arr);

  parts_and_patterns_parsed_gltf_free(&parsed);
  return root;
}

static JSValue js_gpu_upload_texture(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_FALSE;
  uint32_t tex_id = 0, w = 0, h = 0;
  if (JS_ToUint32(ctx, &tex_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToUint32(ctx, &w, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToUint32(ctx, &h, argv[2]) != 0) return JS_EXCEPTION;
  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *pixels = get_u8_view(ctx, argv[3], &ab, &len);
  if (!pixels) return JS_EXCEPTION;
  if (w == 0 || h == 0 || (uint64_t)w * (uint64_t)h * 4 > (uint64_t)len) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_FALSE;
  }
  bool ok = parts_and_patterns_gpu_upload_texture(tex_id, w, h, pixels);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_is_available(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_gpu_is_available());
}

static JSValue js_gpu_upload_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 3) return JS_FALSE;
  uint32_t mesh_id = 0;
  if (JS_ToUint32(ctx, &mesh_id, argv[0]) != 0) return JS_EXCEPTION;
  JSValue v_ab = JS_UNDEFINED, i_ab = JS_UNDEFINED;
  size_t v_count = 0, i_count = 0;
  const float *verts = get_f32_view(ctx, argv[1], &v_ab, &v_count);
  if (!verts) return JS_EXCEPTION;
  const uint32_t *indices = get_u32_view(ctx, argv[2], &i_ab, &i_count);
  if (!indices) {
    if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
    return JS_EXCEPTION;
  }
  bool ok = parts_and_patterns_gpu_upload_mesh(mesh_id, verts, v_count, indices, i_count);
  if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
  if (!JS_IsUndefined(i_ab)) JS_FreeValue(ctx, i_ab);
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_delete_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  uint32_t mesh_id = 0;
  if (JS_ToUint32(ctx, &mesh_id, argv[0]) != 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_gpu_delete_mesh(mesh_id));
}

static JSValue js_gpu_delete_texture(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  uint32_t tex_id = 0;
  if (JS_ToUint32(ctx, &tex_id, argv[0]) != 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_gpu_delete_texture(tex_id));
}

static JSValue js_gpu_begin_frame(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 8) return JS_FALSE;
  double cr = 0, cg = 0, cb = 0, ca = 1;
  if (JS_ToFloat64(ctx, &cr, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &cg, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &cb, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &ca, argv[3]) != 0) return JS_EXCEPTION;

  JSValue vp_ab = JS_UNDEFINED, lvp_ab = JS_UNDEFINED, cam_ab = JS_UNDEFINED, light_ab = JS_UNDEFINED;
  size_t vp_n = 0, lvp_n = 0, cam_n = 0, light_n = 0;
  const float *vp = get_f32_view(ctx, argv[4], &vp_ab, &vp_n);
  if (!vp) return JS_EXCEPTION;
  const float *lvp = get_f32_view(ctx, argv[5], &lvp_ab, &lvp_n);
  if (!lvp) {
    if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
    return JS_EXCEPTION;
  }
  const float *cam = get_f32_view(ctx, argv[6], &cam_ab, &cam_n);
  if (!cam) {
    if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
    if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
    return JS_EXCEPTION;
  }
  const float *lights = get_f32_view(ctx, argv[7], &light_ab, &light_n);
  if (!lights) {
    if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
    if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
    if (!JS_IsUndefined(cam_ab)) JS_FreeValue(ctx, cam_ab);
    return JS_EXCEPTION;
  }

  bool ok = false;
  if (vp && lvp && cam && lights && vp_n >= 16 && lvp_n >= 16 && cam_n >= 4 && light_n >= 16) {
    ok = parts_and_patterns_gpu_begin_frame_lights((float)cr, (float)cg, (float)cb, (float)ca, vp, lvp, cam, lights, light_n);
  }
  if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
  if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
  if (!JS_IsUndefined(cam_ab)) JS_FreeValue(ctx, cam_ab);
  if (!JS_IsUndefined(light_ab)) JS_FreeValue(ctx, light_ab);
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_begin_camera(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 9) return JS_FALSE;
  int clear_b = JS_ToBool(ctx, argv[0]);
  if (clear_b < 0) return JS_EXCEPTION;
  double cr = 0, cg = 0, cb = 0, ca = 1;
  if (JS_ToFloat64(ctx, &cr, argv[1]) != 0 ||
      JS_ToFloat64(ctx, &cg, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &cb, argv[3]) != 0 ||
      JS_ToFloat64(ctx, &ca, argv[4]) != 0) {
    return JS_EXCEPTION;
  }

  JSValue vp_ab = JS_UNDEFINED, lvp_ab = JS_UNDEFINED, cam_ab = JS_UNDEFINED, light_ab = JS_UNDEFINED;
  size_t vp_n = 0, lvp_n = 0, cam_n = 0, light_n = 0;
  const float *vp = get_f32_view(ctx, argv[5], &vp_ab, &vp_n);
  const float *lvp = vp ? get_f32_view(ctx, argv[6], &lvp_ab, &lvp_n) : NULL;
  const float *cam = lvp ? get_f32_view(ctx, argv[7], &cam_ab, &cam_n) : NULL;
  const float *lights = cam ? get_f32_view(ctx, argv[8], &light_ab, &light_n) : NULL;

  bool ok = false;
  if (vp && lvp && cam && lights && vp_n >= 16 && lvp_n >= 16 && cam_n >= 4 && light_n >= 16) {
    ok = parts_and_patterns_gpu_begin_camera(clear_b > 0, (float)cr, (float)cg, (float)cb, (float)ca, vp, lvp, cam, lights, light_n);
  }
  if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
  if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
  if (!JS_IsUndefined(cam_ab)) JS_FreeValue(ctx, cam_ab);
  if (!JS_IsUndefined(light_ab)) JS_FreeValue(ctx, light_ab);
  if (!lights) return JS_EXCEPTION;
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_set_post_fx(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 5) return JS_UNDEFINED;
  double bloom_intensity = 0, bloom_threshold = 1, exposure = 1, saturation = 1;
  uint32_t tonemap_mode = PARTS_AND_PATTERNS_TONEMAP_ACES;
  if (JS_ToFloat64(ctx, &bloom_intensity, argv[0]) != 0 ||
      JS_ToFloat64(ctx, &bloom_threshold, argv[1]) != 0 ||
      JS_ToFloat64(ctx, &exposure, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &saturation, argv[3]) != 0 ||
      JS_ToUint32(ctx, &tonemap_mode, argv[4]) != 0) {
    return JS_EXCEPTION;
  }
  parts_and_patterns_gpu_set_camera_post_fx(
    (float)bloom_intensity,
    (float)bloom_threshold,
    (float)exposure,
    (float)saturation,
    tonemap_mode
  );
  return JS_UNDEFINED;
}

static JSValue js_gpu_draw_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 3) return JS_UNDEFINED;
  uint32_t mesh_id = 0;
  uint32_t base_tex_id = 0;
  bool cast_shadows = false;
  uint32_t draw_flags = 0;
  if (JS_ToUint32(ctx, &mesh_id, argv[0]) != 0) return JS_EXCEPTION;
  if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
    if (JS_ToUint32(ctx, &base_tex_id, argv[3]) != 0) return JS_EXCEPTION;
  }
  if (argc >= 5) {
    if (!js_to_bool_checked(ctx, argv[4], &cast_shadows)) return JS_EXCEPTION;
  }
  if (argc >= 6 && !JS_IsUndefined(argv[5]) && !JS_IsNull(argv[5])) {
    if (JS_ToUint32(ctx, &draw_flags, argv[5]) != 0) return JS_EXCEPTION;
  }
  JSValue m_ab = JS_UNDEFINED, mat_ab = JS_UNDEFINED;
  size_t m_n = 0, mat_n = 0;
  const float *model = get_f32_view(ctx, argv[1], &m_ab, &m_n);
  if (!model) return JS_EXCEPTION;
  const float *mat = get_f32_view(ctx, argv[2], &mat_ab, &mat_n);
  if (!mat) {
    if (!JS_IsUndefined(m_ab)) JS_FreeValue(ctx, m_ab);
    return JS_EXCEPTION;
  }
  if (m_n >= 16 && mat_n >= 12) {
    parts_and_patterns_gpu_draw_mesh_ex(mesh_id, model, mat, mat_n, base_tex_id, cast_shadows, draw_flags);
  }
  if (!JS_IsUndefined(m_ab)) JS_FreeValue(ctx, m_ab);
  if (!JS_IsUndefined(mat_ab)) JS_FreeValue(ctx, mat_ab);
  return JS_UNDEFINED;
}

static JSValue js_gpu_draw_gizmo_lines(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  JSValue v_ab = JS_UNDEFINED;
  size_t v_n = 0;
  const float *verts = get_f32_view(ctx, argv[0], &v_ab, &v_n);
  if (!verts) return JS_EXCEPTION;
  if (v_n >= 14) {
    parts_and_patterns_gpu_draw_gizmo_lines(verts, v_n);
  }
  if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
  return JS_UNDEFINED;
}

static JSValue js_gpu_draw_ui_quads(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t tex_id = 0;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    if (JS_ToUint32(ctx, &tex_id, argv[1]) != 0) return JS_EXCEPTION;
  }
  JSValue v_ab = JS_UNDEFINED;
  size_t v_n = 0;
  const float *verts = get_f32_view(ctx, argv[0], &v_ab, &v_n);
  if (!verts) return JS_EXCEPTION;
  if (v_n >= 24) {
    parts_and_patterns_gpu_draw_ui_quads(verts, v_n, tex_id);
  }
  if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
  return JS_UNDEFINED;
}

static JSValue js_gpu_end_frame(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)ctx; (void)this_val; (void)argc; (void)argv;
  parts_and_patterns_gpu_end_frame();
  return JS_UNDEFINED;
}

static JSValue make_float32_array(JSContext *ctx, const float *data, size_t count) {
  return make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, data, count * sizeof(float));
}

static JSValue js_audio_is_available(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_audio_is_available());
}

static JSValue js_audio_upload_clip(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_NewBool(ctx, false);
  uint32_t clip_id = 0;
  int32_t sample_rate = 48000;
  int32_t channels = 1;
  if (JS_ToUint32(ctx, &clip_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToInt32(ctx, &sample_rate, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToInt32(ctx, &channels, argv[3]) != 0) return JS_EXCEPTION;

  JSValue ab = JS_UNDEFINED;
  size_t count = 0;
  const float *samples = get_f32_view(ctx, argv[1], &ab, &count);
  if (!samples) return JS_EXCEPTION;
  bool ok = parts_and_patterns_audio_upload_clip(clip_id, samples, count, sample_rate, channels);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  return JS_NewBool(ctx, ok);
}

static JSValue js_audio_decode_wav(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "audio.decodeWav requires a Uint8Array");
  JSValue ab = JS_UNDEFINED;
  size_t byte_len = 0;
  bool view_ok = false;
  uint8_t *raw = get_byte_buffer_view(ctx, argv[0], false, &ab, &byte_len, &view_ok);
  if (!view_ok) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_EXCEPTION;
  }
  if (byte_len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "audio.decodeWav expected non-empty buffer");
  }

  float *samples = NULL;
  size_t sample_count = 0;
  int sample_rate = 0;
  int channels = 0;
  bool ok = parts_and_patterns_audio_decode_wav(raw, byte_len, &samples, &sample_count, &sample_rate, &channels);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (!ok || !samples) {
    return JS_ThrowInternalError(ctx, "audio.decodeWav failed to decode WAV data");
  }

  JSValue samples_arr = make_float32_array(ctx, samples, sample_count);
  free(samples);
  if (JS_IsException(samples_arr)) return samples_arr;

  JSValue out = JS_NewObject(ctx);
  if (JS_IsException(out)) {
    JS_FreeValue(ctx, samples_arr);
    return out;
  }
  JS_SetPropertyStr(ctx, out, "sampleRate", JS_NewInt32(ctx, sample_rate));
  JS_SetPropertyStr(ctx, out, "channels", JS_NewInt32(ctx, channels));
  JS_SetPropertyStr(ctx, out, "samples", samples_arr);
  return out;
}

static JSValue js_audio_play(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 6) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0, clip_id = 0;
  double volume = 1.0, pitch = 1.0, pan = 0.0;
  bool loop = false;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToUint32(ctx, &clip_id, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &volume, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pitch, argv[3]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pan, argv[4]) != 0) return JS_EXCEPTION;
  if (!js_to_bool_checked(ctx, argv[5], &loop)) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_audio_play_voice(voice_id, clip_id, (float)volume, (float)pitch, (float)pan, loop));
}

static JSValue js_audio_update_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  double volume = 1.0, pitch = 1.0, pan = 0.0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &volume, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pitch, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pan, argv[3]) != 0) return JS_EXCEPTION;
  bool has_loop = argc >= 5 && !JS_IsUndefined(argv[4]);
  bool loop = false;
  if (has_loop && !js_to_bool_checked(ctx, argv[4], &loop)) return JS_EXCEPTION;
  parts_and_patterns_audio_update_voice(voice_id, (float)volume, (float)pitch, (float)pan, has_loop, loop);
  return JS_UNDEFINED;
}

static JSValue js_audio_pause_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  parts_and_patterns_audio_pause_voice(voice_id);
  return JS_UNDEFINED;
}

static JSValue js_audio_resume_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  return JS_NewBool(ctx, parts_and_patterns_audio_resume_voice(voice_id));
}

static JSValue js_audio_is_playing(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_audio_is_voice_playing(voice_id));
}

static JSValue js_audio_stop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  parts_and_patterns_audio_stop_voice(voice_id);
  return JS_UNDEFINED;
}

static JSValue js_audio_set_paused(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  bool paused = false;
  if (!js_to_bool_checked(ctx, argv[0], &paused)) return JS_EXCEPTION;
  parts_and_patterns_audio_set_paused(paused);
  return JS_UNDEFINED;
}

static JSValue js_audio_get_voice_diagnostics(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NULL;
  uint32_t voice_id = 0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  PartsAndPatternsAudioVoiceDiagnostics diag;
  if (!parts_and_patterns_audio_get_voice_diagnostics(voice_id, &diag)) {
    return JS_NULL;
  }
  JSValue obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, obj, "active", JS_NewBool(ctx, diag.active));
  JS_SetPropertyStr(ctx, obj, "paused", JS_NewBool(ctx, diag.paused));
  JS_SetPropertyStr(ctx, obj, "loop", JS_NewBool(ctx, diag.loop));
  JS_SetPropertyStr(ctx, obj, "sourceExhausted", JS_NewBool(ctx, diag.source_exhausted));
  JS_SetPropertyStr(ctx, obj, "clipId", JS_NewUint32(ctx, diag.clip_id));
  JS_SetPropertyStr(ctx, obj, "frameCursor", JS_NewFloat64(ctx, (double)diag.frame_cursor));
  JS_SetPropertyStr(ctx, obj, "totalFrames", JS_NewFloat64(ctx, (double)diag.total_frames));
  JS_SetPropertyStr(ctx, obj, "totalFramesRendered", JS_NewFloat64(ctx, (double)diag.total_frames_rendered));
  JS_SetPropertyStr(ctx, obj, "chunkRenders", JS_NewFloat64(ctx, (double)diag.chunk_renders));
  JS_SetPropertyStr(ctx, obj, "volume", JS_NewFloat64(ctx, diag.volume));
  JS_SetPropertyStr(ctx, obj, "pitch", JS_NewFloat64(ctx, diag.pitch));
  JS_SetPropertyStr(ctx, obj, "pan", JS_NewFloat64(ctx, diag.pan));
  JS_SetPropertyStr(ctx, obj, "lastPeakL", JS_NewFloat64(ctx, diag.last_peak_l));
  JS_SetPropertyStr(ctx, obj, "lastPeakR", JS_NewFloat64(ctx, diag.last_peak_r));
  JS_SetPropertyStr(ctx, obj, "lastRmsL", JS_NewFloat64(ctx, diag.last_rms_l));
  JS_SetPropertyStr(ctx, obj, "lastRmsR", JS_NewFloat64(ctx, diag.last_rms_r));
  return obj;
}

static JSValue js_audio_get_active_voice_count(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewInt32(ctx, parts_and_patterns_audio_get_active_voice_count());
}

static uint8_t *get_byte_buffer_view(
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

static JSValue js_addons_has(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  bool found = parts_and_patterns_plugins_has_addon(name);
  JS_FreeCString(ctx, name);
  return JS_NewBool(ctx, found);
}

static JSValue js_addons_list(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  int count = parts_and_patterns_plugins_addon_count();
  for (int i = 0; i < count; i++) {
    const char *name = parts_and_patterns_plugins_addon_name(i);
    if (name) {
      JSValue str = JS_NewString(ctx, name);
      if (JS_IsException(str)) {
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JS_SetPropertyUint32(ctx, arr, (uint32_t)i, str);
    }
  }
  return arr;
}

static JSValue js_addons_invoke(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "addons.invoke(name, op, inBuf?, outBuf?) requires name and op");
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  uint32_t op = 0;
  if (JS_ToUint32(ctx, &op, argv[1]) != 0) {
    JS_FreeCString(ctx, name);
    return JS_EXCEPTION;
  }

  JSValue in_ab = JS_UNDEFINED;
  JSValue out_ab = JS_UNDEFINED;
  size_t in_len = 0;
  size_t out_cap = 0;
  bool in_ok = true;
  bool out_ok = true;
  const uint8_t *in_ptr = argc >= 3 ? get_byte_buffer_view(ctx, argv[2], true, &in_ab, &in_len, &in_ok) : NULL;
  if (!in_ok) {
    JS_FreeCString(ctx, name);
    if (!JS_IsUndefined(in_ab)) JS_FreeValue(ctx, in_ab);
    return JS_EXCEPTION;
  }
  uint8_t *out_ptr = argc >= 4 ? get_byte_buffer_view(ctx, argv[3], true, &out_ab, &out_cap, &out_ok) : NULL;
  if (!out_ok) {
    JS_FreeCString(ctx, name);
    if (!JS_IsUndefined(in_ab)) JS_FreeValue(ctx, in_ab);
    if (!JS_IsUndefined(out_ab)) JS_FreeValue(ctx, out_ab);
    return JS_EXCEPTION;
  }

  size_t written = 0;
  int rc = parts_and_patterns_plugins_invoke_addon(name, op, in_ptr, in_len, out_ptr, out_cap, &written);

  JS_FreeCString(ctx, name);
  if (!JS_IsUndefined(in_ab)) JS_FreeValue(ctx, in_ab);
  if (!JS_IsUndefined(out_ab)) JS_FreeValue(ctx, out_ab);

  if (rc < 0) {
    return JS_NewInt32(ctx, rc);
  }
  return JS_NewInt64(ctx, (int64_t)written);
}

static void format_sdl_version(char *buf, size_t size) {
  int ver = SDL_GetVersion();
  snprintf(buf, size, "%d.%d.%d", SDL_VERSIONNUM_MAJOR(ver), SDL_VERSIONNUM_MINOR(ver), SDL_VERSIONNUM_MICRO(ver));
}

static void install_host_bindings(JSContext *ctx) {
  JSValue global = JS_GetGlobalObject(ctx);

  JSValue console_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, console_obj, "log", JS_NewCFunctionMagic(ctx, js_console_print, "log", 1, JS_CFUNC_generic_magic, 0));
  JS_SetPropertyStr(ctx, console_obj, "warn", JS_NewCFunctionMagic(ctx, js_console_print, "warn", 1, JS_CFUNC_generic_magic, 1));
  JS_SetPropertyStr(ctx, console_obj, "error", JS_NewCFunctionMagic(ctx, js_console_print, "error", 1, JS_CFUNC_generic_magic, 1));
  JS_SetPropertyStr(ctx, global, "console", console_obj);

  char sdl_ver[32];
  format_sdl_version(sdl_ver, sizeof(sdl_ver));

  JSValue host_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, host_obj, "abiVersion", JS_NewInt32(ctx, PARTS_AND_PATTERNS_ABI_VERSION));
  JS_SetPropertyStr(ctx, host_obj, "jsRuntime", JS_NewString(ctx, "quickjs-ng"));
  JS_SetPropertyStr(ctx, host_obj, "sdlVersion", JS_NewString(ctx, sdl_ver));
  JS_SetPropertyStr(ctx, host_obj, "sumFloat32Buffer", JS_NewCFunction(ctx, js_sum_f32_buffer, "sumFloat32Buffer", 1));
  JS_SetPropertyStr(ctx, host_obj, "requestQuit", JS_NewCFunction(ctx, js_request_quit, "requestQuit", 0));
  JS_SetPropertyStr(ctx, host_obj, "getWindowSize", JS_NewCFunction(ctx, js_get_window_size, "getWindowSize", 0));
  JS_SetPropertyStr(ctx, host_obj, "getWindowMetrics", JS_NewCFunction(ctx, js_get_window_metrics, "getWindowMetrics", 0));
  JS_SetPropertyStr(ctx, host_obj, "setCursorMode", JS_NewCFunction(ctx, js_set_cursor_mode, "setCursorMode", 1));
  JS_SetPropertyStr(ctx, host_obj, "getCursorMode", JS_NewCFunction(ctx, js_get_cursor_mode, "getCursorMode", 0));
  JS_SetPropertyStr(ctx, host_obj, "rumbleGamepad", JS_NewCFunction(ctx, js_rumble_gamepad, "rumbleGamepad", 4));
  JS_SetPropertyStr(ctx, host_obj, "setTextInputEnabled", JS_NewCFunction(ctx, js_set_text_input_enabled, "setTextInputEnabled", 1));

  JSValue fs_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, fs_obj, "readAssetBytes", JS_NewCFunction(ctx, js_fs_read_asset_bytes, "readAssetBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readAssetText", JS_NewCFunction(ctx, js_fs_read_asset_text, "readAssetText", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readAssetBytesAsync", JS_NewCFunction(ctx, js_fs_read_asset_bytes_async, "readAssetBytesAsync", 1));
  JS_SetPropertyStr(ctx, fs_obj, "assetExists", JS_NewCFunction(ctx, js_fs_asset_exists, "assetExists", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readSaveBytes", JS_NewCFunction(ctx, js_fs_read_save_bytes, "readSaveBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "writeSaveBytes", JS_NewCFunction(ctx, js_fs_write_save_bytes, "writeSaveBytes", 2));
  JS_SetPropertyStr(ctx, host_obj, "fs", fs_obj);

  JSValue http_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, http_obj, "request", JS_NewCFunction(ctx, js_http_request, "request", 3));
  JS_SetPropertyStr(ctx, http_obj, "poll", JS_NewCFunction(ctx, js_http_poll, "poll", 0));
  JS_SetPropertyStr(ctx, http_obj, "cancel", JS_NewCFunction(ctx, js_http_cancel, "cancel", 1));
  JS_SetPropertyStr(ctx, host_obj, "http", http_obj);

  JSValue gpu_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, gpu_obj, "isAvailable", JS_NewCFunction(ctx, js_gpu_is_available, "isAvailable", 0));
  JS_SetPropertyStr(ctx, gpu_obj, "uploadMesh", JS_NewCFunction(ctx, js_gpu_upload_mesh, "uploadMesh", 3));
  JS_SetPropertyStr(ctx, gpu_obj, "uploadTexture", JS_NewCFunction(ctx, js_gpu_upload_texture, "uploadTexture", 4));
  JS_SetPropertyStr(ctx, gpu_obj, "deleteMesh", JS_NewCFunction(ctx, js_gpu_delete_mesh, "deleteMesh", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "deleteTexture", JS_NewCFunction(ctx, js_gpu_delete_texture, "deleteTexture", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "beginFrame", JS_NewCFunction(ctx, js_gpu_begin_frame, "beginFrame", 8));
  JS_SetPropertyStr(ctx, gpu_obj, "beginCamera", JS_NewCFunction(ctx, js_gpu_begin_camera, "beginCamera", 9));
  JS_SetPropertyStr(ctx, gpu_obj, "setPostFx", JS_NewCFunction(ctx, js_gpu_set_post_fx, "setPostFx", 5));
  JS_SetPropertyStr(ctx, gpu_obj, "drawMesh", JS_NewCFunction(ctx, js_gpu_draw_mesh, "drawMesh", 6));
  JS_SetPropertyStr(ctx, gpu_obj, "drawGizmoLines", JS_NewCFunction(ctx, js_gpu_draw_gizmo_lines, "drawGizmoLines", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "drawUiQuads", JS_NewCFunction(ctx, js_gpu_draw_ui_quads, "drawUiQuads", 2));
  JS_SetPropertyStr(ctx, gpu_obj, "endFrame", JS_NewCFunction(ctx, js_gpu_end_frame, "endFrame", 0));
  JS_SetPropertyStr(ctx, host_obj, "gpu", gpu_obj);

  JSValue img_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, img_obj, "decode", JS_NewCFunction(ctx, js_image_decode, "decode", 1));
  JS_SetPropertyStr(ctx, host_obj, "image", img_obj);

  JSValue gltf_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, gltf_obj, "parseMesh", JS_NewCFunction(ctx, js_gltf_parse_mesh, "parseMesh", 4));
  JS_SetPropertyStr(ctx, gltf_obj, "parseScene", JS_NewCFunction(ctx, js_gltf_parse_scene, "parseScene", 2));
  JS_SetPropertyStr(ctx, host_obj, "gltf", gltf_obj);

  JSValue audio_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, audio_obj, "isAvailable", JS_NewCFunction(ctx, js_audio_is_available, "isAvailable", 0));
  JS_SetPropertyStr(ctx, audio_obj, "uploadClip", JS_NewCFunction(ctx, js_audio_upload_clip, "uploadClip", 4));
  JS_SetPropertyStr(ctx, audio_obj, "decodeWav", JS_NewCFunction(ctx, js_audio_decode_wav, "decodeWav", 1));
  JS_SetPropertyStr(ctx, audio_obj, "play", JS_NewCFunction(ctx, js_audio_play, "play", 6));
  JS_SetPropertyStr(ctx, audio_obj, "updateVoice", JS_NewCFunction(ctx, js_audio_update_voice, "updateVoice", 5));
  JS_SetPropertyStr(ctx, audio_obj, "pauseVoice", JS_NewCFunction(ctx, js_audio_pause_voice, "pauseVoice", 1));
  JS_SetPropertyStr(ctx, audio_obj, "resumeVoice", JS_NewCFunction(ctx, js_audio_resume_voice, "resumeVoice", 1));
  JS_SetPropertyStr(ctx, audio_obj, "isPlaying", JS_NewCFunction(ctx, js_audio_is_playing, "isPlaying", 1));
  JS_SetPropertyStr(ctx, audio_obj, "stop", JS_NewCFunction(ctx, js_audio_stop, "stop", 1));
  JS_SetPropertyStr(ctx, audio_obj, "setPaused", JS_NewCFunction(ctx, js_audio_set_paused, "setPaused", 1));
  JS_SetPropertyStr(ctx, audio_obj, "getVoiceDiagnostics", JS_NewCFunction(ctx, js_audio_get_voice_diagnostics, "getVoiceDiagnostics", 1));
  JS_SetPropertyStr(ctx, audio_obj, "getActiveVoiceCount", JS_NewCFunction(ctx, js_audio_get_active_voice_count, "getActiveVoiceCount", 0));
  JS_SetPropertyStr(ctx, host_obj, "audio", audio_obj);

  JSValue addons_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, addons_obj, "has", JS_NewCFunction(ctx, js_addons_has, "has", 1));
  JS_SetPropertyStr(ctx, addons_obj, "list", JS_NewCFunction(ctx, js_addons_list, "list", 0));
  JS_SetPropertyStr(ctx, addons_obj, "invoke", JS_NewCFunction(ctx, js_addons_invoke, "invoke", 4));
  JS_SetPropertyStr(ctx, host_obj, "addons", addons_obj);

  JS_SetPropertyStr(ctx, global, "__partsAndPatternsHost", host_obj);
  JS_FreeValue(ctx, global);
}

static void dump_js_exception(JSContext *ctx) {
  JSValue exc = JS_GetException(ctx);
  const char *msg = JS_ToCString(ctx, exc);
  fprintf(stderr, "Uncaught JS error: %s\n", msg ? msg : "<unknown>");
  if (msg) JS_FreeCString(ctx, msg);

  JSValue stack = JS_GetPropertyStr(ctx, exc, "stack");
  if (!JS_IsUndefined(stack)) {
    const char *stack_str = JS_ToCString(ctx, stack);
    if (stack_str) {
      fprintf(stderr, "%s\n", stack_str);
      JS_FreeCString(ctx, stack_str);
    }
  }
  JS_FreeValue(ctx, stack);
  JS_FreeValue(ctx, exc);
}

static int drain_microtasks(JSRuntime *rt) {
  JSContext *ctx_job = NULL;
  for (;;) {
    int err = JS_ExecutePendingJob(rt, &ctx_job);
    if (err < 0) {
      dump_js_exception(ctx_job);
      return 1;
    }
    if (err == 0) break;
  }
  return 0;
}

static const char *map_gamepad_button_name(Uint8 button) {
  switch ((SDL_GamepadButton)button) {
    case SDL_GAMEPAD_BUTTON_SOUTH: return "South";
    case SDL_GAMEPAD_BUTTON_EAST: return "East";
    case SDL_GAMEPAD_BUTTON_WEST: return "West";
    case SDL_GAMEPAD_BUTTON_NORTH: return "North";
    case SDL_GAMEPAD_BUTTON_BACK: return "Back";
    case SDL_GAMEPAD_BUTTON_GUIDE: return "Guide";
    case SDL_GAMEPAD_BUTTON_START: return "Start";
    case SDL_GAMEPAD_BUTTON_LEFT_STICK: return "LeftStick";
    case SDL_GAMEPAD_BUTTON_RIGHT_STICK: return "RightStick";
    case SDL_GAMEPAD_BUTTON_LEFT_SHOULDER: return "LeftShoulder";
    case SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER: return "RightShoulder";
    case SDL_GAMEPAD_BUTTON_DPAD_UP: return "DPadUp";
    case SDL_GAMEPAD_BUTTON_DPAD_DOWN: return "DPadDown";
    case SDL_GAMEPAD_BUTTON_DPAD_LEFT: return "DPadLeft";
    case SDL_GAMEPAD_BUTTON_DPAD_RIGHT: return "DPadRight";
    case SDL_GAMEPAD_BUTTON_MISC1: return "Misc1";
    case SDL_GAMEPAD_BUTTON_RIGHT_PADDLE1: return "RightPaddle1";
    case SDL_GAMEPAD_BUTTON_LEFT_PADDLE1: return "LeftPaddle1";
    case SDL_GAMEPAD_BUTTON_RIGHT_PADDLE2: return "RightPaddle2";
    case SDL_GAMEPAD_BUTTON_LEFT_PADDLE2: return "LeftPaddle2";
    case SDL_GAMEPAD_BUTTON_TOUCHPAD: return "Touchpad";
    default: return NULL;
  }
}

static const char *map_gamepad_axis_name(Uint8 axis) {
  switch ((SDL_GamepadAxis)axis) {
    case SDL_GAMEPAD_AXIS_LEFTX: return "LeftStickX";
    case SDL_GAMEPAD_AXIS_LEFTY: return "LeftStickY";
    case SDL_GAMEPAD_AXIS_RIGHTX: return "RightStickX";
    case SDL_GAMEPAD_AXIS_RIGHTY: return "RightStickY";
    case SDL_GAMEPAD_AXIS_LEFT_TRIGGER: return "LeftTrigger";
    case SDL_GAMEPAD_AXIS_RIGHT_TRIGGER: return "RightTrigger";
    default: return NULL;
  }
}

static JSValue poll_sdl_events_to_js(JSContext *ctx) {
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  uint32_t idx = 0;
  SDL_Event ev;
  while (SDL_PollEvent(&ev)) {
    if (ev.type == SDL_EVENT_QUIT) {
      g_host.quit_requested = true;
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "lifecycle"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_LIFECYCLE));
        JS_SetPropertyStr(ctx, obj, "phase", JS_NewInt32(ctx, PARTS_AND_PATTERNS_PHASE_TERMINATING));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
      continue;
    }

    if (
      ev.type == SDL_EVENT_WILL_ENTER_BACKGROUND ||
      ev.type == SDL_EVENT_DID_ENTER_BACKGROUND ||
      ev.type == SDL_EVENT_WILL_ENTER_FOREGROUND ||
      ev.type == SDL_EVENT_DID_ENTER_FOREGROUND ||
      ev.type == SDL_EVENT_TERMINATING
    ) {
      PartsAndPatternsAppLifecyclePhase phase = PARTS_AND_PATTERNS_PHASE_ACTIVE;
      if (ev.type == SDL_EVENT_WILL_ENTER_BACKGROUND) phase = PARTS_AND_PATTERNS_PHASE_BACKGROUNDING;
      else if (ev.type == SDL_EVENT_DID_ENTER_BACKGROUND) phase = PARTS_AND_PATTERNS_PHASE_SUSPENDED;
      else if (ev.type == SDL_EVENT_WILL_ENTER_FOREGROUND) phase = PARTS_AND_PATTERNS_PHASE_RESUMING;
      else if (ev.type == SDL_EVENT_DID_ENTER_FOREGROUND) phase = PARTS_AND_PATTERNS_PHASE_ACTIVE;
      else if (ev.type == SDL_EVENT_TERMINATING) {
        phase = PARTS_AND_PATTERNS_PHASE_TERMINATING;
        g_host.quit_requested = true;
      }
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "lifecycle"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_LIFECYCLE));
        JS_SetPropertyStr(ctx, obj, "phase", JS_NewInt32(ctx, (int32_t)phase));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (
      ev.type == SDL_EVENT_WINDOW_RESIZED ||
      ev.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED ||
      ev.type == SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED
    ) {
      int lw = 0, lh = 0, pw = 0, ph = 0;
      double dpi_scale = 1.0, display_scale = 1.0;
      get_window_metrics_values(&lw, &lh, &pw, &ph, &dpi_scale, &display_scale);
      if (ev.type == SDL_EVENT_WINDOW_RESIZED && ev.window.data1 > 0 && ev.window.data2 > 0) {
        lw = ev.window.data1;
        lh = ev.window.data2;
        if (pw <= 0 || ph <= 0) {
          pw = (int)(lw * dpi_scale + 0.5);
          ph = (int)(lh * dpi_scale + 0.5);
        }
      } else if (ev.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED && ev.window.data1 > 0 && ev.window.data2 > 0) {
        pw = ev.window.data1;
        ph = ev.window.data2;
        if (lw > 0) dpi_scale = (double)pw / (double)lw;
      }
      if (g_host.cursor_mode == PARTS_AND_PATTERNS_CURSOR_CONFINED && g_host.window) {
        SDL_Rect rect = { 0, 0, lw > 0 ? lw : 1, lh > 0 ? lh : 1 };
        SDL_SetWindowMouseRect(g_host.window, &rect);
      }
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "windowResized"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_WINDOWRESIZED));
        JS_SetPropertyStr(ctx, obj, "width", JS_NewInt32(ctx, lw));
        JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, lh));
        JS_SetPropertyStr(ctx, obj, "pixelWidth", JS_NewInt32(ctx, pw));
        JS_SetPropertyStr(ctx, obj, "pixelHeight", JS_NewInt32(ctx, ph));
        JS_SetPropertyStr(ctx, obj, "dpiScale", JS_NewFloat64(ctx, dpi_scale));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_WINDOW_FOCUS_GAINED || ev.type == SDL_EVENT_WINDOW_FOCUS_LOST) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "windowFocus"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_WINDOWFOCUS));
        JS_SetPropertyStr(ctx, obj, "focused", JS_NewBool(ctx, ev.type == SDL_EVENT_WINDOW_FOCUS_GAINED));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_WINDOW_CLOSE_REQUESTED) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "windowCloseRequested"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_WINDOWCLOSEREQUESTED));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_KEY_DOWN || ev.type == SDL_EVENT_KEY_UP) {
      PartsAndPatternsKeyEventRecord rec;
      rec.kind = ev.type == SDL_EVENT_KEY_DOWN ? PARTS_AND_PATTERNS_EVT_KEYDOWN : PARTS_AND_PATTERNS_EVT_KEYUP;
      rec.scanCode = (uint32_t)ev.key.scancode;
      rec.keyCode = (uint32_t)ev.key.key;
      rec.modifiers = (uint32_t)ev.key.mod;
      rec.repeat = ev.key.repeat ? 1U : 0U;

      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, rec.kind == PARTS_AND_PATTERNS_EVT_KEYDOWN ? "keyDown" : "keyUp"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, rec.kind));
        JS_SetPropertyStr(ctx, obj, "scanCode", JS_NewString(ctx, SDL_GetScancodeName(ev.key.scancode)));
        JS_SetPropertyStr(ctx, obj, "keyCode", JS_NewString(ctx, SDL_GetKeyName(ev.key.key)));
        JS_SetPropertyStr(ctx, obj, "modifiers", JS_NewUint32(ctx, rec.modifiers));
        JS_SetPropertyStr(ctx, obj, "repeat", JS_NewBool(ctx, rec.repeat != 0));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_MOUSE_MOTION) {
      PartsAndPatternsMouseMoveRecord rec;
      rec.x = ev.motion.x;
      rec.y = ev.motion.y;
      rec.deltaX = ev.motion.xrel;
      rec.deltaY = ev.motion.yrel;

      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "mouseMove"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_MOUSEMOVE));
        JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, rec.x));
        JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, rec.y));
        JS_SetPropertyStr(ctx, obj, "deltaX", JS_NewFloat64(ctx, rec.deltaX));
        JS_SetPropertyStr(ctx, obj, "deltaY", JS_NewFloat64(ctx, rec.deltaY));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN || ev.type == SDL_EVENT_MOUSE_BUTTON_UP) {
      const char *btn = "left";
      if (ev.button.button == SDL_BUTTON_RIGHT) btn = "right";
      else if (ev.button.button == SDL_BUTTON_MIDDLE) btn = "middle";
      else if (ev.button.button == SDL_BUTTON_X1) btn = "x1";
      else if (ev.button.button == SDL_BUTTON_X2) btn = "x2";
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        bool is_down = ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN;
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, is_down ? "mouseButtonDown" : "mouseButtonUp"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, is_down ? PARTS_AND_PATTERNS_EVT_MOUSEBUTTONDOWN : PARTS_AND_PATTERNS_EVT_MOUSEBUTTONUP));
        JS_SetPropertyStr(ctx, obj, "button", JS_NewString(ctx, btn));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_MOUSE_WHEEL) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "mouseWheel"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_MOUSEWHEEL));
        JS_SetPropertyStr(ctx, obj, "deltaX", JS_NewFloat64(ctx, ev.wheel.x));
        JS_SetPropertyStr(ctx, obj, "deltaY", JS_NewFloat64(ctx, ev.wheel.y));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_ADDED) {
      SDL_Gamepad *pad = open_gamepad_slot(ev.gdevice.which);
      const char *name = pad ? SDL_GetGamepadName(pad) : SDL_GetGamepadNameForID(ev.gdevice.which);
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "gamepadConnected"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_GAMEPADCONNECTED));
        JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, (uint32_t)ev.gdevice.which));
        JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, name ? name : "Gamepad"));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_REMOVED) {
      close_gamepad_slot(ev.gdevice.which);
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "gamepadDisconnected"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_GAMEPADDISCONNECTED));
        JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, (uint32_t)ev.gdevice.which));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_BUTTON_DOWN || ev.type == SDL_EVENT_GAMEPAD_BUTTON_UP) {
      const char *btn_name = map_gamepad_button_name(ev.gbutton.button);
      if (btn_name) {
        JSValue obj = JS_NewObject(ctx);
        if (!JS_IsException(obj)) {
          bool is_down = ev.type == SDL_EVENT_GAMEPAD_BUTTON_DOWN;
          JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, is_down ? "gamepadButtonDown" : "gamepadButtonUp"));
          JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, is_down ? PARTS_AND_PATTERNS_EVT_GAMEPADBUTTONDOWN : PARTS_AND_PATTERNS_EVT_GAMEPADBUTTONUP));
          JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, (uint32_t)ev.gbutton.which));
          JS_SetPropertyStr(ctx, obj, "button", JS_NewString(ctx, btn_name));
          JS_SetPropertyUint32(ctx, arr, idx++, obj);
        } else {
          JS_FreeValue(ctx, JS_GetException(ctx));
        }
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_AXIS_MOTION) {
      const char *axis_name = map_gamepad_axis_name(ev.gaxis.axis);
      if (axis_name) {
        float norm = ev.gaxis.value < 0
          ? (float)ev.gaxis.value / 32768.0f
          : (float)ev.gaxis.value / 32767.0f;
        if (norm < -1.0f) norm = -1.0f;
        if (norm > 1.0f) norm = 1.0f;
        if (
          (ev.gaxis.axis == SDL_GAMEPAD_AXIS_LEFT_TRIGGER || ev.gaxis.axis == SDL_GAMEPAD_AXIS_RIGHT_TRIGGER) &&
          norm < 0.0f
        ) {
          norm = 0.0f;
        }
        PartsAndPatternsGamepadAxisRecord rec;
        rec.gamepadId = (uint32_t)ev.gaxis.which;
        rec.axis = (uint32_t)ev.gaxis.axis;
        rec.value = norm;

        JSValue obj = JS_NewObject(ctx);
        if (!JS_IsException(obj)) {
          JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "gamepadAxis"));
          JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_GAMEPADAXIS));
          JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, rec.gamepadId));
          JS_SetPropertyStr(ctx, obj, "axis", JS_NewString(ctx, axis_name));
          JS_SetPropertyStr(ctx, obj, "value", JS_NewFloat64(ctx, rec.value));
          JS_SetPropertyUint32(ctx, arr, idx++, obj);
        } else {
          JS_FreeValue(ctx, JS_GetException(ctx));
        }
      }
    } else if (ev.type == SDL_EVENT_TEXT_INPUT) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "textInput"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_TEXTINPUT));
        JS_SetPropertyStr(ctx, obj, "text", JS_NewString(ctx, ev.text.text ? ev.text.text : ""));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_TEXT_EDITING) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "textComposition"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_TEXTCOMPOSITION));
        JS_SetPropertyStr(ctx, obj, "text", JS_NewString(ctx, ev.edit.text ? ev.edit.text : ""));
        JS_SetPropertyStr(ctx, obj, "cursor", JS_NewInt32(ctx, ev.edit.start >= 0 ? ev.edit.start : 0));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (
      ev.type == SDL_EVENT_FINGER_DOWN ||
      ev.type == SDL_EVENT_FINGER_MOTION ||
      ev.type == SDL_EVENT_FINGER_UP ||
      ev.type == SDL_EVENT_FINGER_CANCELED
    ) {
      int win_w = 0, win_h = 0;
      if (g_host.window) SDL_GetWindowSize(g_host.window, &win_w, &win_h);
      double tx = win_w > 0 ? (double)ev.tfinger.x * (double)win_w : (double)ev.tfinger.x;
      double ty = win_h > 0 ? (double)ev.tfinger.y * (double)win_h : (double)ev.tfinger.y;
      const char *kind_str = "touchUp";
      uint32_t abi_kind = PARTS_AND_PATTERNS_EVT_TOUCHUP;
      if (ev.type == SDL_EVENT_FINGER_DOWN) {
        kind_str = "touchDown";
        abi_kind = PARTS_AND_PATTERNS_EVT_TOUCHDOWN;
      } else if (ev.type == SDL_EVENT_FINGER_MOTION) {
        kind_str = "touchMove";
        abi_kind = PARTS_AND_PATTERNS_EVT_TOUCHMOVE;
      }
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, kind_str));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, abi_kind));
        JS_SetPropertyStr(ctx, obj, "fingerId", JS_NewFloat64(ctx, (double)ev.tfinger.fingerID));
        JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, tx));
        JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, ty));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    }
  }
  return arr;
}

static int run_script_mode(const char *code, size_t len, const char *filename) {
  if (!worker_io_init()) {
    fprintf(stderr, "Failed to initialize worker I/O thread\n");
    return 1;
  }

  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = rt ? JS_NewContext(rt) : NULL;
  if (!rt || !ctx) {
    if (ctx) JS_FreeContext(ctx);
    if (rt) JS_FreeRuntime(rt);
    worker_io_shutdown();
    return 1;
  }

  install_host_bindings(ctx);

  int exit_code = 0;
  JSValue res = JS_Eval(ctx, code, len, filename, JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(res)) {
    dump_js_exception(ctx);
    exit_code = 1;
  } else {
    JS_FreeValue(ctx, res);
    uint64_t deadline_ms = SDL_GetTicks() + 30000ULL;
    for (;;) {
      pump_fs_completions(ctx);
      if (drain_microtasks(rt) != 0) {
        exit_code = 1;
        break;
      }
      if (!worker_io_has_pending_fs() && !has_pending_fs_promises()) break;
      if (SDL_GetTicks() >= deadline_ms) {
        fprintf(stderr, "Script mode timed out waiting for pending async filesystem I/O\n");
        exit_code = 1;
        break;
      }
      SDL_Delay(1);
    }
  }

  free_pending_fs_promises(ctx);
  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
  worker_io_shutdown();
  return exit_code;
}

typedef struct FileStamp {
  bool exists;
  int64_t modify_time;
  uint64_t size;
  uint64_t ino;
} FileStamp;

static FileStamp get_file_stamp(const char *path) {
  FileStamp stamp = { false, 0, 0, 0 };
  if (!path || path[0] == '\0') return stamp;
  SDL_PathInfo info;
  if (!SDL_GetPathInfo(path, &info)) return stamp;
  stamp.exists = true;
  stamp.modify_time = (int64_t)info.modify_time;
  stamp.size = (uint64_t)info.size;
#ifndef _WIN32
  struct stat st;
  if (stat(path, &st) == 0) {
    stamp.ino = (uint64_t)st.st_ino;
  }
#endif
  return stamp;
}

static bool file_stamp_eq(const FileStamp *a, const FileStamp *b) {
  return a->exists == b->exists &&
    a->modify_time == b->modify_time &&
    a->size == b->size &&
    a->ino == b->ino;
}

static void dispatch_asset_changed(JSContext *ctx, JSValue app_obj, const char *rel_path, size_t rel_len) {
  if (!rel_path || rel_len == 0) return;
  JSValue fn = JS_GetPropertyStr(ctx, app_obj, "onAssetChanged");
  if (JS_IsFunction(ctx, fn)) {
    JSValue arg = JS_NewStringLen(ctx, rel_path, rel_len);
    JSValue r = JS_Call(ctx, fn, app_obj, 1, &arg);
    JS_FreeValue(ctx, arg);
    if (JS_IsException(r)) dump_js_exception(ctx);
    else JS_FreeValue(ctx, r);
  }
  JS_FreeValue(ctx, fn);
}

static void check_dev_hot_reload(
  JSRuntime *rt,
  JSContext *ctx,
  JSValue global,
  FileStamp *last_bundle_stamp,
  FileStamp *last_asset_stamp,
  int64_t *last_asset_seq
) {
  if (g_host.reload_bundle[0] != '\0') {
    FileStamp cur = get_file_stamp(g_host.reload_bundle);
    if (cur.exists && !file_stamp_eq(&cur, last_bundle_stamp)) {
      *last_bundle_stamp = cur;
      size_t len = 0;
      uint8_t *code = read_file_all(g_host.reload_bundle, &len);
      if (code && len > 0) {
        JSValue ev = JS_Eval(ctx, (const char *)code, len, g_host.reload_bundle, JS_EVAL_TYPE_GLOBAL);
        if (JS_IsException(ev)) {
          dump_js_exception(ctx);
        } else {
          JS_FreeValue(ctx, ev);
          drain_microtasks(rt);
        }
        free(code);
      } else {
        free(code);
      }
    }
  }
  if (g_host.asset_signal[0] != '\0') {
    FileStamp cur = get_file_stamp(g_host.asset_signal);
    if (cur.exists && !file_stamp_eq(&cur, last_asset_stamp)) {
      *last_asset_stamp = cur;
      size_t len = 0;
      uint8_t *buf = read_file_all(g_host.asset_signal, &len);
      if (buf && len > 0) {
        JSValue app_obj = JS_GetPropertyStr(ctx, global, "__partsAndPatternsApp");
        if (JS_IsObject(app_obj)) {
          const char *p = (const char *)buf;
          const char *end = p + len;
          while (p < end) {
            const char *nl = (const char *)memchr(p, '\n', (size_t)(end - p));
            const char *line_end = nl ? nl : end;
            size_t line_len = (size_t)(line_end - p);
            while (line_len > 0 && p[line_len - 1] == '\r') line_len--;
            if (line_len > 0) {
              const char *tab = (const char *)memchr(p, '\t', line_len);
              if (tab && tab > p) {
                char seq_buf[32];
                size_t seq_len = (size_t)(tab - p);
                if (seq_len < sizeof(seq_buf)) {
                  memcpy(seq_buf, p, seq_len);
                  seq_buf[seq_len] = '\0';
                  char *endptr = NULL;
                  long long seq = strtoll(seq_buf, &endptr, 10);
                  if (endptr && *endptr == '\0' && seq > 0) {
                    if ((int64_t)seq > *last_asset_seq) {
                      *last_asset_seq = (int64_t)seq;
                      const char *rel = tab + 1;
                      size_t rel_len = (size_t)((p + line_len) - rel);
                      dispatch_asset_changed(ctx, app_obj, rel, rel_len);
                    }
                  } else {
                    dispatch_asset_changed(ctx, app_obj, p, line_len);
                  }
                } else {
                  dispatch_asset_changed(ctx, app_obj, p, line_len);
                }
              } else {
                dispatch_asset_changed(ctx, app_obj, p, line_len);
              }
            }
            p = nl ? (nl + 1) : end;
          }
          drain_microtasks(rt);
        }
        JS_FreeValue(ctx, app_obj);
      }
      free(buf);
    }
  }
}

static int run_sdl_app_mode(const char *code, size_t len, const char *filename, int width, int height, const char *title, int max_frames, bool vsync, int max_fps) {
  if (!SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD | SDL_INIT_EVENTS)) {
    fprintf(stderr, "SDL_Init failed: %s\n", SDL_GetError());
    return 1;
  }
  if (!worker_io_init()) {
    SDL_Quit();
    return 1;
  }

  g_host.window = SDL_CreateWindow(title, width, height, SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY);
  if (!g_host.window) {
    fprintf(stderr, "SDL_CreateWindow failed: %s\n", SDL_GetError());
    worker_io_shutdown();
    SDL_Quit();
    return 1;
  }

  // Initialize SDL_GPU when a real GPU driver is available (gracefully skipped under SDL_VIDEODRIVER=dummy)
  if (parts_and_patterns_gpu_init(g_host.window) && !vsync) {
    parts_and_patterns_gpu_set_vsync(false);
  }
  // Initialize SDL3 audio playback device (works under both real audio drivers and SDL_AUDIODRIVER=dummy)
  parts_and_patterns_audio_init();

  JSRuntime *rt = JS_NewRuntime();
  JSContext *ctx = rt ? JS_NewContext(rt) : NULL;
  if (!rt || !ctx) {
    if (ctx) JS_FreeContext(ctx);
    if (rt) JS_FreeRuntime(rt);
    close_all_gamepads();
    parts_and_patterns_audio_shutdown();
    parts_and_patterns_gpu_shutdown();
    SDL_DestroyWindow(g_host.window);
    g_host.window = NULL;
    worker_io_shutdown();
    SDL_Quit();
    return 1;
  }

  install_host_bindings(ctx);

  int exit_code = 0;
  JSValue eval_res = JS_Eval(ctx, code, len, filename, JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(eval_res)) {
    dump_js_exception(ctx);
    exit_code = 1;
  } else {
    JS_FreeValue(ctx, eval_res);
    if (drain_microtasks(rt) != 0) {
      exit_code = 1;
    }
  }

  JSValue global = JS_GetGlobalObject(ctx);

  uint64_t freq = SDL_GetPerformanceFrequency();
  uint64_t last_counter = SDL_GetPerformanceCounter();
  int frame_count = 0;
  FileStamp last_bundle_stamp = get_file_stamp(g_host.reload_bundle);
  FileStamp last_asset_stamp = get_file_stamp(g_host.asset_signal);
  int64_t last_asset_seq = 0;

  while (exit_code == 0 && !g_host.quit_requested) {
    if (max_frames > 0 && frame_count >= max_frames) break;

    if ((frame_count % 15) == 0 && (g_host.reload_bundle[0] != '\0' || g_host.asset_signal[0] != '\0')) {
      check_dev_hot_reload(rt, ctx, global, &last_bundle_stamp, &last_asset_stamp, &last_asset_seq);
    }

    uint64_t now = SDL_GetPerformanceCounter();
    double dt = freq > 0 ? (double)(now - last_counter) / (double)freq : (1.0 / 60.0);
    if (dt <= 0.0 || dt > 0.25) dt = 1.0 / 60.0;
    last_counter = now;

    pump_fs_completions(ctx);
    JSValue events = poll_sdl_events_to_js(ctx);

    JSValue app_obj = JS_GetPropertyStr(ctx, global, "__partsAndPatternsApp");
    JSValue on_frame = JS_IsObject(app_obj) ? JS_GetPropertyStr(ctx, app_obj, "onFrame") : JS_UNDEFINED;
    if (JS_IsFunction(ctx, on_frame)) {
      JSValue args[2] = { JS_NewFloat64(ctx, dt), events };
      JSValue r = JS_Call(ctx, on_frame, app_obj, 2, args);
      JS_FreeValue(ctx, args[0]);
      if (JS_IsException(r)) {
        dump_js_exception(ctx);
        exit_code = 1;
      } else {
        JS_FreeValue(ctx, r);
      }
    }
    JS_FreeValue(ctx, on_frame);
    JS_FreeValue(ctx, app_obj);
    JS_FreeValue(ctx, events);

    if (exit_code == 0 && drain_microtasks(rt) != 0) {
      exit_code = 1;
    }

    parts_and_patterns_audio_tick();

    frame_count++;
    SDL_WindowFlags win_flags = SDL_GetWindowFlags(g_host.window);
    if ((win_flags & SDL_WINDOW_MINIMIZED) != 0) {
      // Avoid busy-spinning when minimized and swapchain acquisition returns no drawable
      SDL_Delay(16);
    } else if (max_fps > 0 && freq > 0) {
      // Explicit FPS cap: wait only for the remaining frame deadline
      double target_ns = 1e9 / (double)max_fps;
      uint64_t end_counter = SDL_GetPerformanceCounter();
      double elapsed_ns = ((double)(end_counter - now) * 1e9) / (double)freq;
      if (elapsed_ns < target_ns) {
        SDL_DelayNS((uint64_t)(target_ns - elapsed_ns));
      }
    } else if (!parts_and_patterns_gpu_is_available() && (max_frames <= 0 || worker_io_has_pending())) {
      // No GPU swapchain pacing (e.g., dummy driver): yield briefly to avoid 100% spin
      SDL_Delay(1);
    } else if (max_frames > 0 && worker_io_has_pending()) {
      SDL_Delay(1);
    }
  }

  if (exit_code == 0) {
    JSValue app_obj = JS_GetPropertyStr(ctx, global, "__partsAndPatternsApp");
    JSValue on_shutdown = JS_IsObject(app_obj) ? JS_GetPropertyStr(ctx, app_obj, "onShutdown") : JS_UNDEFINED;
    if (JS_IsFunction(ctx, on_shutdown)) {
      JSValue r = JS_Call(ctx, on_shutdown, app_obj, 0, NULL);
      if (JS_IsException(r)) {
        dump_js_exception(ctx);
        exit_code = 1;
      } else {
        JS_FreeValue(ctx, r);
      }
      drain_microtasks(rt);
    }
    JS_FreeValue(ctx, on_shutdown);
    JS_FreeValue(ctx, app_obj);
  }

  JS_FreeValue(ctx, global);

  free_pending_fs_promises(ctx);
  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);

  close_all_gamepads();
  parts_and_patterns_audio_shutdown();
  parts_and_patterns_gpu_shutdown();
  SDL_DestroyWindow(g_host.window);
  g_host.window = NULL;
  worker_io_shutdown();
  SDL_Quit();
  return exit_code;
}

static void print_usage(void) {
  char sdl_ver[32];
  format_sdl_version(sdl_ver, sizeof(sdl_ver));
  printf("partsandpatterns-host %s (ABI v%d, quickjs-ng, SDL %s)\n", PARTS_AND_PATTERNS_HOST_VERSION, PARTS_AND_PATTERNS_ABI_VERSION, sdl_ver);
  printf("Usage: partsandpatterns-host [--version | --abi-version | --info | --eval <code> | --run <file> | --app <file>]\n");
  printf("Options: [--assets <dir>] [--save-dir <dir>] [--plugin <lib>] [--frames <n>] [--width <w>] [--height <h>] [--title <t>] [--no-vsync] [--max-fps <n>]\n");
}

int main(int argc, char **argv) {
  const char *eval_code = NULL;
  const char *run_path = NULL;
  const char *app_path = NULL;
  const char *title = "partsandpatterns";
  int width = 1280;
  int height = 720;
  int max_frames = 0;
  bool vsync = true;
  int max_fps = 0;

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--version") == 0) {
      printf("%s\n", PARTS_AND_PATTERNS_HOST_VERSION);
      return 0;
    }
    if (strcmp(argv[i], "--abi-version") == 0) {
      printf("%d\n", PARTS_AND_PATTERNS_ABI_VERSION);
      return 0;
    }
    if (strcmp(argv[i], "--info") == 0) {
      char sdl_ver[32];
      format_sdl_version(sdl_ver, sizeof(sdl_ver));
      printf(
        "{\"version\":\"%s\",\"abiVersion\":%d,\"jsRuntime\":\"quickjs-ng\",\"sdlVersion\":\"%s\",\"hasCurl\":%s}\n",
        PARTS_AND_PATTERNS_HOST_VERSION,
        PARTS_AND_PATTERNS_ABI_VERSION,
        sdl_ver,
        worker_io_has_http() ? "true" : "false"
      );
      return 0;
    }
    if (strcmp(argv[i], "--assets") == 0 && i + 1 < argc) {
      snprintf(g_host.asset_root, sizeof(g_host.asset_root), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--save-dir") == 0 && i + 1 < argc) {
      snprintf(g_host.save_root, sizeof(g_host.save_root), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--reload-bundle") == 0 && i + 1 < argc) {
      snprintf(g_host.reload_bundle, sizeof(g_host.reload_bundle), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--asset-signal") == 0 && i + 1 < argc) {
      snprintf(g_host.asset_signal, sizeof(g_host.asset_signal), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--plugin") == 0 && i + 1 < argc) {
      if (!parts_and_patterns_plugins_load(argv[++i])) {
        parts_and_patterns_plugins_unload_all();
        return 1;
      }
      continue;
    }
    if (strcmp(argv[i], "--frames") == 0 && i + 1 < argc) {
      max_frames = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--no-vsync") == 0) {
      vsync = false;
      continue;
    }
    if (strcmp(argv[i], "--max-fps") == 0 && i + 1 < argc) {
      max_fps = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--width") == 0 && i + 1 < argc) {
      width = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--height") == 0 && i + 1 < argc) {
      height = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--title") == 0 && i + 1 < argc) {
      title = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--eval") == 0 && i + 1 < argc) {
      eval_code = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--run") == 0 && i + 1 < argc) {
      run_path = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--app") == 0 && i + 1 < argc) {
      app_path = argv[++i];
      continue;
    }
  }

  int rc = 0;
  if (eval_code) {
    rc = run_script_mode(eval_code, strlen(eval_code), "<eval>");
  } else if (run_path) {
    size_t len = 0;
    uint8_t *code = read_file_all(run_path, &len);
    if (!code) {
      fprintf(stderr, "Failed to read script: %s\n", run_path);
      rc = 1;
    } else {
      rc = run_script_mode((const char *)code, len, run_path);
      free(code);
    }
  } else if (app_path) {
    size_t len = 0;
    uint8_t *code = read_file_all(app_path, &len);
    if (!code) {
      fprintf(stderr, "Failed to read app script: %s\n", app_path);
      rc = 1;
    } else {
      rc = run_sdl_app_mode((const char *)code, len, app_path, width, height, title, max_frames, vsync, max_fps);
      free(code);
    }
  } else {
    print_usage();
  }

  parts_and_patterns_plugins_unload_all();
  return rc;
}
