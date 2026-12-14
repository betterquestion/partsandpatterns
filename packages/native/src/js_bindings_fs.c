#include "host_internal.h"
#include "asset_packs.h"

static JSValue js_fs_read_bytes_from(JSContext *ctx, const char *root, JSValueConst arg) {
  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, arg);
  if (!rel) return JS_EXCEPTION;
  char path[1024];
  if (!sandbox_relative_path(rel, rel_len, path, sizeof(path))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe sandbox path");
  }
  JS_FreeCString(ctx, rel);

  size_t len = 0;
  uint8_t *data = root == g_host.asset_root ? asset_read(root, path, &len) : sandbox_read(root, path, &len);
  if (!data) {
    return JS_ThrowReferenceError(ctx, "File not found: %s", path);
  }
  JSValue u8 = make_uint8_array(ctx, data, len);
  free(data);
  return u8;
}

static JSValue js_fs_read_text_from(JSContext *ctx, const char *root, JSValueConst arg) {
  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, arg);
  if (!rel) return JS_EXCEPTION;
  char path[1024];
  if (!sandbox_relative_path(rel, rel_len, path, sizeof(path))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe sandbox path");
  }
  JS_FreeCString(ctx, rel);

  size_t len = 0;
  uint8_t *data = asset_read(root, path, &len);
  if (!data) {
    return JS_ThrowReferenceError(ctx, "File not found: %s", path);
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
  char path[1024];
  if (!sandbox_relative_path(rel, rel_len, path, sizeof(path))) {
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

  if (!worker_io_enqueue_fs_read(req_id, g_host.asset_root, path)) {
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
  char path[1024];
  bool ok = sandbox_relative_path(rel, rel_len, path, sizeof(path));
  JS_FreeCString(ctx, rel);
  if (!ok) return JS_FALSE;
  if (packs_active()) return JS_NewBool(ctx, packs_contains(path));
  FILE *file = sandbox_open(g_host.asset_root, path, false);
  if (!file) return JS_FALSE;
  fclose(file);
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
  char path[1024];
  if (!sandbox_relative_path(rel, rel_len, path, sizeof(path))) {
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

  FILE *f = sandbox_open(g_host.save_root, path, true);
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

void pump_fs_completions(JSContext *ctx) {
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

bool has_pending_fs_promises(void) {
  for (int i = 0; i < MAX_PENDING_FS; i++) {
    if (g_host.pending_fs[i].active) return true;
  }
  return false;
}

void free_pending_fs_promises(JSContext *ctx) {
  for (int i = 0; i < MAX_PENDING_FS; i++) {
    if (g_host.pending_fs[i].active) {
      JS_FreeValue(ctx, g_host.pending_fs[i].resolve_fn);
      JS_FreeValue(ctx, g_host.pending_fs[i].reject_fn);
      g_host.pending_fs[i].active = false;
    }
  }
}

void install_fs_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue fs_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, fs_obj, "readAssetBytes", JS_NewCFunction(ctx, js_fs_read_asset_bytes, "readAssetBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readAssetText", JS_NewCFunction(ctx, js_fs_read_asset_text, "readAssetText", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readAssetBytesAsync", JS_NewCFunction(ctx, js_fs_read_asset_bytes_async, "readAssetBytesAsync", 1));
  JS_SetPropertyStr(ctx, fs_obj, "assetExists", JS_NewCFunction(ctx, js_fs_asset_exists, "assetExists", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readSaveBytes", JS_NewCFunction(ctx, js_fs_read_save_bytes, "readSaveBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "writeSaveBytes", JS_NewCFunction(ctx, js_fs_write_save_bytes, "writeSaveBytes", 2));
  JS_SetPropertyStr(ctx, host_obj, "fs", fs_obj);
}
