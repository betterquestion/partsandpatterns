#include "host_internal.h"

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

int run_script_mode(const char *code, size_t len, const char *filename) {
  if (!worker_io_init()) {
    fprintf(stderr, "Failed to initialize worker I/O thread\n");
    return 1;
  }

  JSRuntime *rt = create_js_runtime();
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
  release_c_modules_bindings(ctx);
  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);
  parts_and_patterns_font_shutdown();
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
        // Identify functions retained across hot reloads by their original build.
        char filename[sizeof(g_host.reload_bundle) + 24];
        const char *name = g_host.reload_bundle;
        unsigned revision;
        if (sscanf((const char *)code, "// pp-reload:%u", &revision) == 1) {
          snprintf(filename, sizeof(filename), "%s#%u", name, revision);
          name = filename;
        }
        JSValue ev = JS_Eval(ctx, (const char *)code, len, name, JS_EVAL_TYPE_GLOBAL);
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

int run_sdl_app_mode(const char *code, size_t len, const char *filename, int width, int height, const char *title, int max_frames, bool vsync, int max_fps) {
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
  if (g_host.screenshot_path) parts_and_patterns_gpu_enable_capture();
  // Initialize SDL3 audio playback device (works under both real audio drivers and SDL_AUDIODRIVER=dummy)
  parts_and_patterns_audio_init();
  parts_and_patterns_font_init();

  JSRuntime *rt = create_js_runtime();
  JSContext *ctx = rt ? JS_NewContext(rt) : NULL;
  if (!rt || !ctx) {
    if (ctx) JS_FreeContext(ctx);
    if (rt) JS_FreeRuntime(rt);
    close_all_gamepads();
    parts_and_patterns_font_shutdown();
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

  if (exit_code == 0 && g_host.screenshot_path) {
    SDL_Surface *frame = parts_and_patterns_gpu_read_capture();
    if (!frame || !IMG_SavePNG(frame, g_host.screenshot_path)) {
      fprintf(stderr, "Cannot save screenshot '%s': %s\n", g_host.screenshot_path, SDL_GetError());
      exit_code = 1;
    }
    SDL_DestroySurface(frame);
  }

  JS_FreeValue(ctx, global);

  free_pending_fs_promises(ctx);
  release_c_modules_bindings(ctx);
  JS_FreeContext(ctx);
  JS_FreeRuntime(rt);

  close_all_gamepads();
  parts_and_patterns_font_shutdown();
  parts_and_patterns_audio_shutdown();
  parts_and_patterns_gpu_shutdown();
  SDL_DestroyWindow(g_host.window);
  g_host.window = NULL;
  worker_io_shutdown();
  SDL_Quit();
  return exit_code;
}
