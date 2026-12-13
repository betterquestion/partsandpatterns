#include "parts_and_patterns_host.h"
#include "parts_and_patterns_audio.h"
#include "parts_and_patterns_gltf.h"
#include "parts_and_patterns_gpu.h"
#include "parts_and_patterns_plugin_loader.h"
#include "parts_and_patterns_worker_io.h"

#include "quickjs.h"
#include <SDL3/SDL.h>
#include <SDL3_image/SDL_image.h>

#include <errno.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <direct.h>
#define parts_and_patterns_mkdir(path) _mkdir(path)
#else
#include <sys/stat.h>
#define parts_and_patterns_mkdir(path) mkdir((path), 0755)
#endif

#define MAX_PENDING_FS 128

typedef struct PendingFsPromise {
  uint32_t request_id;
  JSValue resolve_fn;
  JSValue reject_fn;
  bool active;
} PendingFsPromise;

typedef struct HostState {
  char asset_root[1024];
  char save_root[1024];
  char reload_bundle[1024];
  char asset_signal[1024];
  SDL_Window *window;
  bool quit_requested;
  uint32_t next_req_id;
  PendingFsPromise pending_fs[MAX_PENDING_FS];
} HostState;

static HostState g_host = {
  .asset_root = ".",
  .save_root = ".partsandpatterns-save",
  .reload_bundle = "",
  .asset_signal = "",
  .window = NULL,
  .quit_requested = false,
  .next_req_id = 1
};

static bool is_safe_rel_path(const char *rel) {
  if (!rel || rel[0] == '\0') return false;
  if (rel[0] == '/' || rel[0] == '\\') return false;
  if (strstr(rel, "..") != NULL) return false;
  return true;
}

static bool join_sandbox_path(const char *root, const char *rel, char *out, size_t out_size) {
  if (!is_safe_rel_path(rel)) return false;
  int n = snprintf(out, out_size, "%s/%s", root, rel);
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
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return NULL;
  }
  long sz = ftell(f);
  if (sz < 0) {
    fclose(f);
    return NULL;
  }
  rewind(f);
  uint8_t *buf = (uint8_t *)malloc((size_t)sz + 1);
  if (!buf) {
    fclose(f);
    return NULL;
  }
  size_t read_n = fread(buf, 1, (size_t)sz, f);
  fclose(f);
  buf[read_n] = '\0';
  *out_len = read_n;
  return buf;
}

static JSValue make_uint8_array(JSContext *ctx, const uint8_t *data, size_t len) {
  JSValue ab = JS_NewArrayBufferCopy(ctx, data, len);
  if (JS_IsException(ab)) return ab;
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue u8_ctor = JS_GetPropertyStr(ctx, global, "Uint8Array");
  JS_FreeValue(ctx, global);
  JSValue args[1] = { ab };
  JSValue u8 = JS_CallConstructor(ctx, u8_ctor, 1, args);
  JS_FreeValue(ctx, u8_ctor);
  JS_FreeValue(ctx, ab);
  return u8;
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

static JSValue js_fs_read_bytes_from(JSContext *ctx, const char *root, JSValueConst arg) {
  const char *rel = JS_ToCString(ctx, arg);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path(root, rel, full, sizeof(full))) {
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
  const char *rel = JS_ToCString(ctx, arg);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path(root, rel, full, sizeof(full))) {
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
  const char *rel = JS_ToCString(ctx, argv[0]);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path(g_host.asset_root, rel, full, sizeof(full))) {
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
  const char *rel = JS_ToCString(ctx, argv[0]);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  bool ok = join_sandbox_path(g_host.asset_root, rel, full, sizeof(full));
  JS_FreeCString(ctx, rel);
  if (!ok) return JS_FALSE;
  FILE *f = fopen(full, "rb");
  if (!f) return JS_FALSE;
  fclose(f);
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
  const char *rel = JS_ToCString(ctx, argv[0]);
  if (!rel) return JS_EXCEPTION;
  char full[1024];
  if (!join_sandbox_path(g_host.save_root, rel, full, sizeof(full))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe save path");
  }
  JS_FreeCString(ctx, rel);

  size_t byte_offset = 0;
  size_t byte_len = 0;
  size_t bytes_per_elem = 0;
  JSValue ab = JS_GetTypedArrayBuffer(ctx, argv[1], &byte_offset, &byte_len, &bytes_per_elem);
  uint8_t *ptr = NULL;
  size_t ab_size = 0;
  if (!JS_IsException(ab)) {
    ptr = JS_GetArrayBuffer(ctx, &ab_size, ab);
    if (ptr) ptr += byte_offset;
  } else {
    JS_FreeValue(ctx, JS_GetException(ctx));
    ptr = JS_GetArrayBuffer(ctx, &byte_len, argv[1]);
    ab = JS_UNDEFINED;
  }
  if (!ptr) {
    JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "Expected Uint8Array or ArrayBuffer");
  }

  ensure_parent_dirs(full);
  FILE *f = fopen(full, "wb");
  if (!f) {
    JS_FreeValue(ctx, ab);
    return JS_ThrowInternalError(ctx, "Failed to open save file for writing: %s", strerror(errno));
  }
  size_t written = fwrite(ptr, 1, byte_len, f);
  fclose(f);
  JS_FreeValue(ctx, ab);
  if (written != byte_len) {
    return JS_ThrowInternalError(ctx, "Short write to save file");
  }
  return JS_UNDEFINED;
}

static JSValue js_http_request(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "http.request requires (method, url)");
  const char *method = JS_ToCString(ctx, argv[0]);
  const char *url = JS_ToCString(ctx, argv[1]);
  if (!method || !url) {
    if (method) JS_FreeCString(ctx, method);
    if (url) JS_FreeCString(ctx, url);
    return JS_EXCEPTION;
  }
  uint32_t req_id = g_host.next_req_id++;
  bool ok = worker_io_enqueue_http(req_id, method, url);
  JS_FreeCString(ctx, method);
  JS_FreeCString(ctx, url);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "HTTP worker queue full");
  }
  return JS_NewUint32(ctx, req_id);
}

static JSValue js_http_cancel(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t req_id = 0;
  if (JS_ToUint32(ctx, &req_id, argv[0]) == 0) {
    worker_io_cancel(req_id);
  }
  return JS_UNDEFINED;
}

static JSValue js_sum_f32_buffer(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "sumFloat32Buffer requires a Float32Array");
  size_t byte_offset = 0;
  size_t byte_len = 0;
  size_t bpe = 0;
  JSValue ab = JS_GetTypedArrayBuffer(ctx, argv[0], &byte_offset, &byte_len, &bpe);
  if (JS_IsException(ab)) return ab;
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, ab);
  if (!raw) {
    JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "Could not access underlying ArrayBuffer");
  }
  const float *floats = (const float *)(raw + byte_offset);
  size_t count = byte_len / sizeof(float);
  double sum = 0.0;
  for (size_t i = 0; i < count; i++) {
    sum += (double)floats[i];
  }
  JS_FreeValue(ctx, ab);
  return JS_NewFloat64(ctx, sum);
}

static JSValue js_request_quit(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)ctx; (void)this_val; (void)argc; (void)argv;
  g_host.quit_requested = true;
  return JS_UNDEFINED;
}

static JSValue js_get_window_size(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  int w = 0, h = 0;
  if (g_host.window) {
    SDL_GetWindowSize(g_host.window, &w, &h);
  }
  JSValue obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, obj, "width", JS_NewInt32(ctx, w));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, h));
  return obj;
}

static void pump_worker_completions(JSContext *ctx, JSValue http_completions_arr) {
  WorkerCompletion comp;
  uint32_t http_idx = 0;
  while (worker_io_pop_completion(&comp)) {
    if (comp.kind == WORKER_TASK_FS_READ) {
      for (int i = 0; i < MAX_PENDING_FS; i++) {
        if (g_host.pending_fs[i].active && g_host.pending_fs[i].request_id == comp.request_id) {
          JSValue res_fn = g_host.pending_fs[i].resolve_fn;
          JSValue rej_fn = g_host.pending_fs[i].reject_fn;
          g_host.pending_fs[i].active = false;

          if (comp.ok) {
            JSValue u8 = make_uint8_array(ctx, comp.data, comp.data_len);
            JSValue ret = JS_Call(ctx, res_fn, JS_UNDEFINED, 1, &u8);
            JS_FreeValue(ctx, ret);
            JS_FreeValue(ctx, u8);
          } else {
            JSValue err = JS_NewString(ctx, comp.error);
            JSValue ret = JS_Call(ctx, rej_fn, JS_UNDEFINED, 1, &err);
            JS_FreeValue(ctx, ret);
            JS_FreeValue(ctx, err);
          }
          JS_FreeValue(ctx, res_fn);
          JS_FreeValue(ctx, rej_fn);
          break;
        }
      }
    } else if (comp.kind == WORKER_TASK_HTTP_REQ && !JS_IsUndefined(http_completions_arr)) {
      JSValue item = JS_NewObject(ctx);
      JS_SetPropertyStr(ctx, item, "requestId", JS_NewUint32(ctx, comp.request_id));
      if (comp.ok) {
        JS_SetPropertyStr(ctx, item, "status", JS_NewInt32(ctx, comp.http_status));
        JS_SetPropertyStr(ctx, item, "body", make_uint8_array(ctx, comp.data ? comp.data : (const uint8_t *)"", comp.data_len));
      } else {
        JS_SetPropertyStr(ctx, item, "error", JS_NewString(ctx, comp.error));
      }
      JS_SetPropertyUint32(ctx, http_completions_arr, http_idx++, item);
    }
    worker_completion_free(&comp);
  }
}

static JSValue js_http_poll(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  JSValue arr = JS_NewArray(ctx);
  pump_worker_completions(ctx, arr);
  return arr;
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

static const float *get_f32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  *out_ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (JS_IsException(*out_ab)) return NULL;
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, *out_ab);
  if (!raw) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  *out_count = byte_len / sizeof(float);
  return (const float *)(raw + byte_offset);
}

static const uint32_t *get_u32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  *out_ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (JS_IsException(*out_ab)) return NULL;
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, *out_ab);
  if (!raw) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  *out_count = byte_len / sizeof(uint32_t);
  return (const uint32_t *)(raw + byte_offset);
}

static const uint8_t *get_u8_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count) {
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  *out_ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (JS_IsException(*out_ab)) return NULL;
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, *out_ab);
  if (!raw) {
    JS_FreeValue(ctx, *out_ab);
    *out_ab = JS_UNDEFINED;
    return NULL;
  }
  *out_count = byte_len;
  return raw + byte_offset;
}

static JSValue js_image_decode(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "image.decode requires a Uint8Array");
  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[0], &ab, &len);
  if (!bytes || len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "Expected non-empty Uint8Array");
  }
  SDL_IOStream *io = SDL_IOFromConstMem(bytes, len);
  SDL_Surface *loaded = io ? IMG_Load_IO(io, true) : NULL;
  JS_FreeValue(ctx, ab);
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
  uint8_t *packed = (uint8_t *)malloc(total_bytes);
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
  JS_SetPropertyStr(ctx, obj, "width", JS_NewUint32(ctx, w));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewUint32(ctx, h));
  JS_SetPropertyStr(ctx, obj, "pixels", pixels_u8);
  return obj;
}

static JSValue make_typed_array(JSContext *ctx, const char *ctor_name, const void *data, size_t byte_len) {
  JSValue ab = JS_NewArrayBufferCopy(ctx, (const uint8_t *)data, byte_len);
  if (JS_IsException(ab)) return ab;
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue ctor = JS_GetPropertyStr(ctx, global, ctor_name);
  JS_FreeValue(ctx, global);
  JSValue args[1] = { ab };
  JSValue ta = JS_CallConstructor(ctx, ctor, 1, args);
  JS_FreeValue(ctx, ctor);
  JS_FreeValue(ctx, ab);
  return ta;
}

static JSValue js_gltf_parse_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "gltf.parseMesh requires (bytes, meshIndex?)");
  uint32_t mesh_index = 0;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    JS_ToUint32(ctx, &mesh_index, argv[1]);
  }
  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[0], &ab, &len);
  if (!bytes || len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "Expected non-empty Uint8Array");
  }

  PartsAndPatternsParsedMesh parsed;
  char err[256] = { 0 };
  bool ok = parts_and_patterns_gltf_parse_mesh(bytes, len, mesh_index, &parsed, err, sizeof(err));
  JS_FreeValue(ctx, ab);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "glTF parse error: %s", err);
  }

  JSValue pos = make_typed_array(ctx, "Float32Array", parsed.positions, parsed.vertex_count * 3 * sizeof(float));
  JSValue norm = make_typed_array(ctx, "Float32Array", parsed.normals, parsed.vertex_count * 3 * sizeof(float));
  JSValue uv = make_typed_array(ctx, "Float32Array", parsed.uvs, parsed.vertex_count * 2 * sizeof(float));
  JSValue idx = make_typed_array(ctx, "Uint32Array", parsed.indices, parsed.index_count * sizeof(uint32_t));
  parts_and_patterns_parsed_mesh_free(&parsed);

  JSValue obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, obj, "positions", pos);
  JS_SetPropertyStr(ctx, obj, "normals", norm);
  JS_SetPropertyStr(ctx, obj, "uvs", uv);
  JS_SetPropertyStr(ctx, obj, "indices", idx);
  return obj;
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
  if (!pixels || len < (size_t)w * (size_t)h * 4) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_FALSE;
  }
  bool ok = parts_and_patterns_gpu_upload_texture(tex_id, w, h, pixels);
  JS_FreeValue(ctx, ab);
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
    JS_FreeValue(ctx, v_ab);
    return JS_EXCEPTION;
  }
  bool ok = parts_and_patterns_gpu_upload_mesh(mesh_id, verts, v_count, indices, i_count);
  JS_FreeValue(ctx, v_ab);
  JS_FreeValue(ctx, i_ab);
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
  JS_ToFloat64(ctx, &cr, argv[0]);
  JS_ToFloat64(ctx, &cg, argv[1]);
  JS_ToFloat64(ctx, &cb, argv[2]);
  JS_ToFloat64(ctx, &ca, argv[3]);

  JSValue vp_ab = JS_UNDEFINED, lvp_ab = JS_UNDEFINED, cam_ab = JS_UNDEFINED, light_ab = JS_UNDEFINED;
  size_t vp_n = 0, lvp_n = 0, cam_n = 0, light_n = 0;
  const float *vp = get_f32_view(ctx, argv[4], &vp_ab, &vp_n);
  const float *lvp = vp ? get_f32_view(ctx, argv[5], &lvp_ab, &lvp_n) : NULL;
  const float *cam = lvp ? get_f32_view(ctx, argv[6], &cam_ab, &cam_n) : NULL;
  const float *lights = cam ? get_f32_view(ctx, argv[7], &light_ab, &light_n) : NULL;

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
    JS_ToUint32(ctx, &base_tex_id, argv[3]);
  }
  if (argc >= 5) {
    cast_shadows = JS_ToBool(ctx, argv[4]) > 0;
  }
  if (argc >= 6 && !JS_IsUndefined(argv[5]) && !JS_IsNull(argv[5])) {
    JS_ToUint32(ctx, &draw_flags, argv[5]);
  }
  JSValue m_ab = JS_UNDEFINED, mat_ab = JS_UNDEFINED;
  size_t m_n = 0, mat_n = 0;
  const float *model = get_f32_view(ctx, argv[1], &m_ab, &m_n);
  const float *mat = model ? get_f32_view(ctx, argv[2], &mat_ab, &mat_n) : NULL;
  if (model && mat && m_n >= 16 && mat_n >= 12) {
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
  if (verts && v_n >= 14) {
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
    JS_ToUint32(ctx, &tex_id, argv[1]);
  }
  JSValue v_ab = JS_UNDEFINED;
  size_t v_n = 0;
  const float *verts = get_f32_view(ctx, argv[0], &v_ab, &v_n);
  if (verts && v_n >= 24) {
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
  JSValue ab = JS_NewArrayBufferCopy(ctx, (const uint8_t *)data, count * sizeof(float));
  if (JS_IsException(ab)) return ab;
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue f32_ctor = JS_GetPropertyStr(ctx, global, "Float32Array");
  JS_FreeValue(ctx, global);
  JSValue args[1] = { ab };
  JSValue arr = JS_CallConstructor(ctx, f32_ctor, 1, args);
  JS_FreeValue(ctx, f32_ctor);
  JS_FreeValue(ctx, ab);
  return arr;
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
  JS_ToUint32(ctx, &clip_id, argv[0]);
  JS_ToInt32(ctx, &sample_rate, argv[2]);
  JS_ToInt32(ctx, &channels, argv[3]);

  JSValue ab = JS_UNDEFINED;
  size_t count = 0;
  const float *samples = get_f32_view(ctx, argv[1], &ab, &count);
  bool ok = samples ? parts_and_patterns_audio_upload_clip(clip_id, samples, count, sample_rate, channels) : false;
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  return JS_NewBool(ctx, ok);
}

static JSValue js_audio_decode_wav(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "audio.decodeWav requires a Uint8Array");
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  JSValue ab = JS_GetTypedArrayBuffer(ctx, argv[0], &byte_offset, &byte_len, &bpe);
  uint8_t *raw = NULL;
  size_t total = 0;
  if (JS_IsException(ab)) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    raw = JS_GetArrayBuffer(ctx, &total, argv[0]);
    if (!raw) return JS_ThrowTypeError(ctx, "audio.decodeWav expected Uint8Array or ArrayBuffer");
    byte_offset = 0;
    byte_len = total;
  } else {
    raw = JS_GetArrayBuffer(ctx, &total, ab);
  }
  if (!raw || byte_offset + byte_len > total) {
    if (!JS_IsException(ab) && !JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "audio.decodeWav invalid buffer");
  }

  float *samples = NULL;
  size_t sample_count = 0;
  int sample_rate = 0;
  int channels = 0;
  bool ok = parts_and_patterns_audio_decode_wav(raw + byte_offset, byte_len, &samples, &sample_count, &sample_rate, &channels);
  if (!JS_IsException(ab) && !JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (!ok || !samples) {
    return JS_ThrowInternalError(ctx, "audio.decodeWav failed to decode WAV data");
  }

  JSValue out = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, out, "sampleRate", JS_NewInt32(ctx, sample_rate));
  JS_SetPropertyStr(ctx, out, "channels", JS_NewInt32(ctx, channels));
  JS_SetPropertyStr(ctx, out, "samples", make_float32_array(ctx, samples, sample_count));
  free(samples);
  return out;
}

static JSValue js_audio_play(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 6) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0, clip_id = 0;
  double volume = 1.0, pitch = 1.0, pan = 0.0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  JS_ToUint32(ctx, &clip_id, argv[1]);
  JS_ToFloat64(ctx, &volume, argv[2]);
  JS_ToFloat64(ctx, &pitch, argv[3]);
  JS_ToFloat64(ctx, &pan, argv[4]);
  bool loop = JS_ToBool(ctx, argv[5]) != 0;
  return JS_NewBool(ctx, parts_and_patterns_audio_play_voice(voice_id, clip_id, (float)volume, (float)pitch, (float)pan, loop));
}

static JSValue js_audio_update_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  double volume = 1.0, pitch = 1.0, pan = 0.0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  JS_ToFloat64(ctx, &volume, argv[1]);
  JS_ToFloat64(ctx, &pitch, argv[2]);
  JS_ToFloat64(ctx, &pan, argv[3]);
  parts_and_patterns_audio_update_voice(voice_id, (float)volume, (float)pitch, (float)pan);
  return JS_UNDEFINED;
}

static JSValue js_audio_is_playing(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  return JS_NewBool(ctx, parts_and_patterns_audio_is_voice_playing(voice_id));
}

static JSValue js_audio_stop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  parts_and_patterns_audio_stop_voice(voice_id);
  return JS_UNDEFINED;
}

static JSValue js_audio_set_paused(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  parts_and_patterns_audio_set_paused(JS_ToBool(ctx, argv[0]) != 0);
  return JS_UNDEFINED;
}

static uint8_t *get_mut_byte_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_len) {
  *out_ab = JS_UNDEFINED;
  *out_len = 0;
  if (JS_IsNull(val) || JS_IsUndefined(val)) {
    return NULL;
  }
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  JSValue ab = JS_GetTypedArrayBuffer(ctx, val, &byte_offset, &byte_len, &bpe);
  if (!JS_IsException(ab)) {
    size_t ab_size = 0;
    uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, ab);
    if (!raw) {
      JS_FreeValue(ctx, ab);
      return NULL;
    }
    *out_ab = ab;
    *out_len = byte_len;
    return raw + byte_offset;
  }
  /* Clear exception from JS_GetTypedArrayBuffer and try raw ArrayBuffer */
  JS_FreeValue(ctx, JS_GetException(ctx));
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, val);
  if (!raw) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return NULL;
  }
  *out_len = ab_size;
  return raw;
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
  int count = parts_and_patterns_plugins_addon_count();
  for (int i = 0; i < count; i++) {
    const char *name = parts_and_patterns_plugins_addon_name(i);
    if (name) {
      JS_SetPropertyUint32(ctx, arr, (uint32_t)i, JS_NewString(ctx, name));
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
  const uint8_t *in_ptr = argc >= 3 ? get_mut_byte_view(ctx, argv[2], &in_ab, &in_len) : NULL;
  uint8_t *out_ptr = argc >= 4 ? get_mut_byte_view(ctx, argv[3], &out_ab, &out_cap) : NULL;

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

  JSValue fs_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, fs_obj, "readAssetBytes", JS_NewCFunction(ctx, js_fs_read_asset_bytes, "readAssetBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readAssetText", JS_NewCFunction(ctx, js_fs_read_asset_text, "readAssetText", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readAssetBytesAsync", JS_NewCFunction(ctx, js_fs_read_asset_bytes_async, "readAssetBytesAsync", 1));
  JS_SetPropertyStr(ctx, fs_obj, "assetExists", JS_NewCFunction(ctx, js_fs_asset_exists, "assetExists", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readSaveBytes", JS_NewCFunction(ctx, js_fs_read_save_bytes, "readSaveBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "writeSaveBytes", JS_NewCFunction(ctx, js_fs_write_save_bytes, "writeSaveBytes", 2));
  JS_SetPropertyStr(ctx, host_obj, "fs", fs_obj);

  JSValue http_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, http_obj, "request", JS_NewCFunction(ctx, js_http_request, "request", 2));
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
  JS_SetPropertyStr(ctx, gltf_obj, "parseMesh", JS_NewCFunction(ctx, js_gltf_parse_mesh, "parseMesh", 2));
  JS_SetPropertyStr(ctx, host_obj, "gltf", gltf_obj);

  JSValue audio_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, audio_obj, "isAvailable", JS_NewCFunction(ctx, js_audio_is_available, "isAvailable", 0));
  JS_SetPropertyStr(ctx, audio_obj, "uploadClip", JS_NewCFunction(ctx, js_audio_upload_clip, "uploadClip", 4));
  JS_SetPropertyStr(ctx, audio_obj, "decodeWav", JS_NewCFunction(ctx, js_audio_decode_wav, "decodeWav", 1));
  JS_SetPropertyStr(ctx, audio_obj, "play", JS_NewCFunction(ctx, js_audio_play, "play", 6));
  JS_SetPropertyStr(ctx, audio_obj, "updateVoice", JS_NewCFunction(ctx, js_audio_update_voice, "updateVoice", 4));
  JS_SetPropertyStr(ctx, audio_obj, "isPlaying", JS_NewCFunction(ctx, js_audio_is_playing, "isPlaying", 1));
  JS_SetPropertyStr(ctx, audio_obj, "stop", JS_NewCFunction(ctx, js_audio_stop, "stop", 1));
  JS_SetPropertyStr(ctx, audio_obj, "setPaused", JS_NewCFunction(ctx, js_audio_set_paused, "setPaused", 1));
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

static JSValue poll_sdl_events_to_js(JSContext *ctx) {
  JSValue arr = JS_NewArray(ctx);
  uint32_t idx = 0;
  SDL_Event ev;
  while (SDL_PollEvent(&ev)) {
    if (ev.type == SDL_EVENT_QUIT) {
      g_host.quit_requested = true;
      continue;
    }
    if (ev.type == SDL_EVENT_KEY_DOWN || ev.type == SDL_EVENT_KEY_UP) {
      JSValue obj = JS_NewObject(ctx);
      JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, ev.type == SDL_EVENT_KEY_DOWN ? "keyDown" : "keyUp"));
      JS_SetPropertyStr(ctx, obj, "scanCode", JS_NewString(ctx, SDL_GetScancodeName(ev.key.scancode)));
      JS_SetPropertyStr(ctx, obj, "keyCode", JS_NewString(ctx, SDL_GetKeyName(ev.key.key)));
      JS_SetPropertyStr(ctx, obj, "repeat", JS_NewBool(ctx, ev.key.repeat));
      JS_SetPropertyUint32(ctx, arr, idx++, obj);
    } else if (ev.type == SDL_EVENT_MOUSE_MOTION) {
      JSValue obj = JS_NewObject(ctx);
      JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "mouseMove"));
      JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, ev.motion.x));
      JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, ev.motion.y));
      JS_SetPropertyStr(ctx, obj, "deltaX", JS_NewFloat64(ctx, ev.motion.xrel));
      JS_SetPropertyStr(ctx, obj, "deltaY", JS_NewFloat64(ctx, ev.motion.yrel));
      JS_SetPropertyUint32(ctx, arr, idx++, obj);
    } else if (ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN || ev.type == SDL_EVENT_MOUSE_BUTTON_UP) {
      const char *btn = "left";
      if (ev.button.button == SDL_BUTTON_RIGHT) btn = "right";
      else if (ev.button.button == SDL_BUTTON_MIDDLE) btn = "middle";
      else if (ev.button.button == SDL_BUTTON_X1) btn = "x1";
      else if (ev.button.button == SDL_BUTTON_X2) btn = "x2";
      JSValue obj = JS_NewObject(ctx);
      JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN ? "mouseButtonDown" : "mouseButtonUp"));
      JS_SetPropertyStr(ctx, obj, "button", JS_NewString(ctx, btn));
      JS_SetPropertyUint32(ctx, arr, idx++, obj);
    } else if (ev.type == SDL_EVENT_MOUSE_WHEEL) {
      JSValue obj = JS_NewObject(ctx);
      JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "mouseWheel"));
      JS_SetPropertyStr(ctx, obj, "deltaX", JS_NewFloat64(ctx, ev.wheel.x));
      JS_SetPropertyStr(ctx, obj, "deltaY", JS_NewFloat64(ctx, ev.wheel.y));
      JS_SetPropertyUint32(ctx, arr, idx++, obj);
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
    for (int spins = 0; spins < 500; spins++) {
      pump_worker_completions(ctx, JS_UNDEFINED);
      if (drain_microtasks(rt) != 0) {
        exit_code = 1;
        break;
      }
      if (!worker_io_has_pending()) break;
      SDL_Delay(1);
    }
  }

  free_pending_fs_promises(ctx);
  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
  worker_io_shutdown();
  return exit_code;
}

static int64_t get_file_mtime(const char *path) {
  if (!path || path[0] == '\0') return 0;
  struct stat st;
  if (stat(path, &st) != 0) return 0;
  return (int64_t)st.st_mtime;
}

static void check_dev_hot_reload(JSContext *ctx, JSValue app_obj, int64_t *last_bundle_mtime, int64_t *last_asset_mtime) {
  if (g_host.reload_bundle[0] != '\0') {
    int64_t mt = get_file_mtime(g_host.reload_bundle);
    if (mt > 0 && mt != *last_bundle_mtime) {
      *last_bundle_mtime = mt;
      size_t len = 0;
      uint8_t *code = read_file_all(g_host.reload_bundle, &len);
      if (code && len > 0) {
        JSValue ev = JS_Eval(ctx, (const char *)code, len, g_host.reload_bundle, JS_EVAL_TYPE_GLOBAL);
        if (JS_IsException(ev)) {
          dump_js_exception(ctx);
        } else {
          JS_FreeValue(ctx, ev);
        }
        free(code);
      }
    }
  }
  if (g_host.asset_signal[0] != '\0') {
    int64_t mt = get_file_mtime(g_host.asset_signal);
    if (mt > 0 && mt != *last_asset_mtime) {
      *last_asset_mtime = mt;
      size_t len = 0;
      uint8_t *buf = read_file_all(g_host.asset_signal, &len);
      if (buf && len > 0) {
        while (len > 0 && (buf[len - 1] == '\n' || buf[len - 1] == '\r')) len--;
        JSValue fn = JS_GetPropertyStr(ctx, app_obj, "onAssetChanged");
        if (JS_IsFunction(ctx, fn)) {
          JSValue arg = JS_NewStringLen(ctx, (const char *)buf, len);
          JSValue r = JS_Call(ctx, fn, app_obj, 1, &arg);
          JS_FreeValue(ctx, arg);
          if (JS_IsException(r)) dump_js_exception(ctx);
          else JS_FreeValue(ctx, r);
        }
        JS_FreeValue(ctx, fn);
        free(buf);
      }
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

  g_host.window = SDL_CreateWindow(title, width, height, SDL_WINDOW_RESIZABLE);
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
  JSValue app_obj = JS_GetPropertyStr(ctx, global, "__partsAndPatternsApp");
  JSValue on_frame = JS_IsObject(app_obj) ? JS_GetPropertyStr(ctx, app_obj, "onFrame") : JS_UNDEFINED;
  JSValue on_shutdown = JS_IsObject(app_obj) ? JS_GetPropertyStr(ctx, app_obj, "onShutdown") : JS_UNDEFINED;

  uint64_t freq = SDL_GetPerformanceFrequency();
  uint64_t last_counter = SDL_GetPerformanceCounter();
  int frame_count = 0;
  int64_t last_bundle_mtime = get_file_mtime(g_host.reload_bundle);
  int64_t last_asset_mtime = get_file_mtime(g_host.asset_signal);

  while (exit_code == 0 && !g_host.quit_requested) {
    if (max_frames > 0 && frame_count >= max_frames) break;

    if ((frame_count % 15) == 0 && (g_host.reload_bundle[0] != '\0' || g_host.asset_signal[0] != '\0')) {
      check_dev_hot_reload(ctx, app_obj, &last_bundle_mtime, &last_asset_mtime);
    }

    uint64_t now = SDL_GetPerformanceCounter();
    double dt = freq > 0 ? (double)(now - last_counter) / (double)freq : (1.0 / 60.0);
    if (dt <= 0.0 || dt > 0.25) dt = 1.0 / 60.0;
    last_counter = now;

    pump_worker_completions(ctx, JS_UNDEFINED);
    JSValue events = poll_sdl_events_to_js(ctx);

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

  if (exit_code == 0 && JS_IsFunction(ctx, on_shutdown)) {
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
  JS_FreeValue(ctx, on_frame);
  JS_FreeValue(ctx, app_obj);
  JS_FreeValue(ctx, global);

  free_pending_fs_promises(ctx);
  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);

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
        PARTS_AND_PATTERNS_HAS_CURL ? "true" : "false"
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
      if (!parts_and_patterns_plugins_load(argv[++i])) return 1;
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
