#include "sdl_ts_host.h"
#include "quickjs.h"

#include <errno.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <direct.h>
#define sdlts_mkdir(path) _mkdir(path)
#else
#include <sys/stat.h>
#define sdlts_mkdir(path) mkdir((path), 0755)
#endif

typedef struct HostState {
  char asset_root[1024];
  char save_root[1024];
} HostState;

static HostState g_host = { ".", ".sdl-ts-save" };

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
      sdlts_mkdir(tmp);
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
  JSValue ab = JS_NewArrayBufferCopy(ctx, data, len);
  free(data);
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

/** Zero-copy ArrayBuffer verification helper: sums Float32Array directly in C via JS_GetArrayBuffer. */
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

static void install_host_bindings(JSContext *ctx) {
  JSValue global = JS_GetGlobalObject(ctx);

  JSValue console_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, console_obj, "log", JS_NewCFunctionMagic(ctx, js_console_print, "log", 1, JS_CFUNC_generic_magic, 0));
  JS_SetPropertyStr(ctx, console_obj, "warn", JS_NewCFunctionMagic(ctx, js_console_print, "warn", 1, JS_CFUNC_generic_magic, 1));
  JS_SetPropertyStr(ctx, console_obj, "error", JS_NewCFunctionMagic(ctx, js_console_print, "error", 1, JS_CFUNC_generic_magic, 1));
  JS_SetPropertyStr(ctx, global, "console", console_obj);

  JSValue host_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, host_obj, "abiVersion", JS_NewInt32(ctx, SDL_TS_ABI_VERSION));
  JS_SetPropertyStr(ctx, host_obj, "jsRuntime", JS_NewString(ctx, "quickjs-ng"));
  JS_SetPropertyStr(ctx, host_obj, "sumFloat32Buffer", JS_NewCFunction(ctx, js_sum_f32_buffer, "sumFloat32Buffer", 1));

  JSValue fs_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, fs_obj, "readAssetBytes", JS_NewCFunction(ctx, js_fs_read_asset_bytes, "readAssetBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readAssetText", JS_NewCFunction(ctx, js_fs_read_asset_text, "readAssetText", 1));
  JS_SetPropertyStr(ctx, fs_obj, "assetExists", JS_NewCFunction(ctx, js_fs_asset_exists, "assetExists", 1));
  JS_SetPropertyStr(ctx, fs_obj, "readSaveBytes", JS_NewCFunction(ctx, js_fs_read_save_bytes, "readSaveBytes", 1));
  JS_SetPropertyStr(ctx, fs_obj, "writeSaveBytes", JS_NewCFunction(ctx, js_fs_write_save_bytes, "writeSaveBytes", 2));
  JS_SetPropertyStr(ctx, host_obj, "fs", fs_obj);

  JS_SetPropertyStr(ctx, global, "__sdlTsHost", host_obj);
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

static int eval_script(const char *code, size_t len, const char *filename) {
  JSRuntime *rt = JS_NewRuntime();
  if (!rt) {
    fprintf(stderr, "Failed to allocate QuickJS runtime\n");
    return 1;
  }
  JSContext *ctx = JS_NewContext(rt);
  if (!ctx) {
    JS_FreeRuntime(rt);
    fprintf(stderr, "Failed to allocate QuickJS context\n");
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
    if (drain_microtasks(rt) != 0) {
      exit_code = 1;
    }
  }

  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
  return exit_code;
}

static void print_usage(void) {
  printf("sdl-ts-host %s (ABI v%d, quickjs-ng)\n", SDL_TS_HOST_VERSION, SDL_TS_ABI_VERSION);
  printf("Usage: sdl-ts-host [--version | --abi-version | --info | --eval <code> | --run <file>] [--assets <dir>] [--save-dir <dir>]\n");
}

int main(int argc, char **argv) {
  const char *eval_code = NULL;
  const char *run_path = NULL;

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--version") == 0) {
      printf("%s\n", SDL_TS_HOST_VERSION);
      return 0;
    }
    if (strcmp(argv[i], "--abi-version") == 0) {
      printf("%d\n", SDL_TS_ABI_VERSION);
      return 0;
    }
    if (strcmp(argv[i], "--info") == 0) {
      printf(
        "{\"version\":\"%s\",\"abiVersion\":%d,\"jsRuntime\":\"quickjs-ng\"}\n",
        SDL_TS_HOST_VERSION,
        SDL_TS_ABI_VERSION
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
    if (strcmp(argv[i], "--eval") == 0 && i + 1 < argc) {
      eval_code = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--run") == 0 && i + 1 < argc) {
      run_path = argv[++i];
      continue;
    }
  }

  if (eval_code) {
    return eval_script(eval_code, strlen(eval_code), "<eval>");
  }

  if (run_path) {
    size_t len = 0;
    uint8_t *code = read_file_all(run_path, &len);
    if (!code) {
      fprintf(stderr, "Failed to read script: %s\n", run_path);
      return 1;
    }
    int rc = eval_script((const char *)code, len, run_path);
    free(code);
    return rc;
  }

  print_usage();
  return 0;
}
