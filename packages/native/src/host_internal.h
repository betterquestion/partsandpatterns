#ifndef PP_HOST_INTERNAL_H
#define PP_HOST_INTERNAL_H

#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "parts_and_patterns_host.h"
#include "sandbox_fs.h"
#include "parts_and_patterns_audio.h"
#include "parts_and_patterns_font.h"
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
#define MAX_PENDING_FS 1024
#define MAX_GAMEPADS 16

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
  const char *screenshot_path;
  char asset_root[1024];
  char save_root[1024];
  char reload_bundle[1024];
  char asset_signal[1024];
  SDL_Window *window;
  PartsAndPatternsCursorMode cursor_mode;
  bool quit_requested;
  bool count_allocations;
  uint32_t next_req_id;
  PendingFsPromise pending_fs[MAX_PENDING_FS];
  OpenGamepadSlot gamepads[MAX_GAMEPADS];
} HostState;

extern HostState g_host;

JSValue make_uint8_array(JSContext *ctx, const uint8_t *data, size_t len);
JSValue make_typed_array_enum(JSContext *ctx, JSTypedArrayEnum array_type, const void *data, size_t byte_len);
bool js_to_bool_checked(JSContext *ctx, JSValueConst val, bool *out);
const float *get_f32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count);
const uint32_t *get_u32_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count);
const uint8_t *get_u8_view(JSContext *ctx, JSValueConst val, JSValue *out_ab, size_t *out_count);
uint8_t *get_byte_buffer_view(
  JSContext *ctx,
  JSValueConst val,
  bool allow_nullish,
  JSValue *out_ab,
  size_t *out_len,
  bool *out_ok
);
void install_transform_bindings(JSContext *ctx, JSValue host_obj);
void install_fs_bindings(JSContext *ctx, JSValue host_obj);
void pump_fs_completions(JSContext *ctx);
bool has_pending_fs_promises(void);
void free_pending_fs_promises(JSContext *ctx);
void install_http_bindings(JSContext *ctx, JSValue host_obj);
void install_program_bindings(JSContext *ctx, JSValue gpu_obj);
void install_gpu_bindings(JSContext *ctx, JSValue host_obj);
void install_culling_bindings(JSContext *ctx, JSValue host_obj);
void install_image_bindings(JSContext *ctx, JSValue host_obj);
void install_font_bindings(JSContext *ctx, JSValue host_obj);
void install_gltf_bindings(JSContext *ctx, JSValue host_obj);
void install_audio_bindings(JSContext *ctx, JSValue host_obj);
void install_addons_bindings(JSContext *ctx, JSValue host_obj);
void install_c_modules_bindings(JSContext *ctx, JSValue host_obj);
void release_c_modules_bindings(JSContext *ctx);
bool parts_and_patterns_c_modules_load(const char *path);
void parts_and_patterns_c_modules_unload_all(void);
const struct PnpExportDesc *parts_and_patterns_builtin_filter_exports(uint32_t *out_count);
void install_window_bindings(JSContext *ctx, JSValue host_obj);
void close_all_gamepads(void);
JSValue poll_sdl_events_to_js(JSContext *ctx);
void format_sdl_version(char *buf, size_t size);
void install_host_bindings(JSContext *ctx);
JSRuntime *create_js_runtime(void);
void install_allocation_bindings(JSContext *ctx, JSValue host_obj);
int run_script_mode(const char *code, size_t len, const char *filename);
int run_exported_game(int argc, char **argv);
int run_sdl_app_mode(const char *code, size_t len, const char *filename, int width, int height, const char *title, int max_frames, bool vsync, int max_fps);

#endif
