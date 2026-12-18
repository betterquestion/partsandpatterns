#include "parts_and_patterns_plugin_loader.h"

#include <SDL3/SDL.h>
#include <stdio.h>
#include <string.h>
#ifdef _WIN32
#include <windows.h>
#endif

#define MAX_PLUGINS 32
#define MAX_CAPABILITIES 64
#define MAX_NAMED_CAPABILITIES 64
#define MAX_ADDONS 32
#define MAX_ADDON_NAME 64

typedef struct RegisteredAddon {
  char name[MAX_ADDON_NAME];
  PartsAndPatternsPluginInvokeFn invoke;
  PartsAndPatternsPluginShutdownFn shutdown;
  void *user_data;
} RegisteredAddon;

static SDL_SharedObject *g_plugins[MAX_PLUGINS];
static int g_plugin_count = 0;

static void *g_capabilities[MAX_CAPABILITIES];

static PartsAndPatternsCapabilityReport g_named_capabilities[MAX_NAMED_CAPABILITIES];
static int g_named_capability_count = 0;

static char g_gpu_backend[32] = "unknown";
static char g_gpu_device[128] = "";
static char g_gpu_driver[128] = "";
static uint32_t g_gpu_shader_formats = 0;
static bool g_gpu_fp16 = false;

static RegisteredAddon g_addons[MAX_ADDONS];
static int g_addon_count = 0;

static const char *host_os_name(void) {
#if defined(_WIN32)
  return "windows";
#elif defined(__APPLE__)
  return "macos";
#elif defined(__linux__)
  return "linux";
#else
  return "unknown";
#endif
}

static const char *host_arch_name(void) {
#if defined(__aarch64__) || defined(_M_ARM64)
  return "arm64";
#elif defined(__x86_64__) || defined(_M_X64)
  return "x64";
#else
  return "unknown";
#endif
}

static void copy_bounded(char *dst, size_t cap, const char *src) {
  if (!dst || cap == 0) return;
  if (!src) {
    dst[0] = '\0';
    return;
  }
  snprintf(dst, cap, "%s", src);
}

void parts_and_patterns_plugins_set_gpu_runtime(
  const char *backend,
  const char *device,
  const char *driver,
  uint32_t shader_formats,
  bool fp16
) {
  copy_bounded(g_gpu_backend, sizeof(g_gpu_backend), backend && backend[0] ? backend : "unknown");
  copy_bounded(g_gpu_device, sizeof(g_gpu_device), device ? device : "");
  copy_bounded(g_gpu_driver, sizeof(g_gpu_driver), driver ? driver : "");
  g_gpu_shader_formats = shader_formats;
  g_gpu_fp16 = fp16;
}

void parts_and_patterns_plugins_get_runtime_info(PartsAndPatternsRuntimeInfo *out) {
  if (!out) return;
  memset(out, 0, sizeof(*out));
  out->struct_size = sizeof(*out);
  out->os = host_os_name();
  out->arch = host_arch_name();
  out->gpu_backend = g_gpu_backend;
  out->gpu_device = g_gpu_device[0] ? g_gpu_device : NULL;
  out->gpu_driver = g_gpu_driver[0] ? g_gpu_driver : NULL;
  out->shader_formats = g_gpu_shader_formats;
  out->gpu_fp16 = g_gpu_fp16 ? 1u : 0u;
}

int parts_and_patterns_plugins_report_capability(
  const char *name,
  bool supported,
  const char *reason,
  const char *detail
) {
  if (!name || name[0] == '\0') return -1;
  for (int i = 0; i < g_named_capability_count; i++) {
    if (strcmp(g_named_capabilities[i].name, name) == 0) {
      g_named_capabilities[i].supported = supported;
      copy_bounded(g_named_capabilities[i].reason, sizeof(g_named_capabilities[i].reason), supported ? "" : reason);
      copy_bounded(g_named_capabilities[i].detail, sizeof(g_named_capabilities[i].detail), detail);
      return 0;
    }
  }
  if (g_named_capability_count >= MAX_NAMED_CAPABILITIES) return -2;
  PartsAndPatternsCapabilityReport *slot = &g_named_capabilities[g_named_capability_count++];
  memset(slot, 0, sizeof(*slot));
  copy_bounded(slot->name, sizeof(slot->name), name);
  slot->supported = supported;
  copy_bounded(slot->reason, sizeof(slot->reason), supported ? "" : reason);
  copy_bounded(slot->detail, sizeof(slot->detail), detail);
  return 0;
}

static int host_report_capability(const char *name, int supported, const char *reason, const char *detail) {
  return parts_and_patterns_plugins_report_capability(name, supported != 0, reason, detail);
}

static void host_log_info(const char *message) {
  fprintf(stdout, "[plugin] %s\n", message ? message : "");
}

static void host_log_error(const char *message) {
  fprintf(stderr, "[plugin:error] %s\n", message ? message : "");
}

static int host_register_capability(PartsAndPatternsCapabilityId cap_id, void *vtable) {
  if ((int)cap_id <= 0 || (int)cap_id >= MAX_CAPABILITIES || !vtable) {
    return -1;
  }
  if (g_capabilities[(int)cap_id] != NULL) {
    fprintf(stderr, "[plugin:error] Capability %d is already registered\n", (int)cap_id);
    return -3;
  }
  g_capabilities[(int)cap_id] = vtable;
  return 0;
}

static int host_register_js_addon(
  const char *name,
  PartsAndPatternsPluginInvokeFn invoke,
  PartsAndPatternsPluginShutdownFn shutdown,
  void *user_data
) {
  if (!name || name[0] == '\0' || !invoke) {
    return -1;
  }
  size_t name_len = strlen(name);
  if (name_len >= MAX_ADDON_NAME) {
    fprintf(
      stderr,
      "[plugin:error] Addon name exceeds maximum length (%zu >= %d)\n",
      name_len,
      MAX_ADDON_NAME
    );
    return -4;
  }
  for (int i = 0; i < g_addon_count; i++) {
    if (strcmp(g_addons[i].name, name) == 0) {
      fprintf(stderr, "[plugin:error] Duplicate addon registration rejected: '%s'\n", name);
      return -3;
    }
  }
  if (g_addon_count >= MAX_ADDONS) {
    return -2;
  }
  RegisteredAddon *slot = &g_addons[g_addon_count++];
  memcpy(slot->name, name, name_len + 1);
  slot->invoke = invoke;
  slot->shutdown = shutdown;
  slot->user_data = user_data;
  return 0;
}

static const PartsAndPatternsHostApi g_host_api = {
  .abi_version = PARTS_AND_PATTERNS_SCHEMA_ABI_VERSION,
  .log_info = host_log_info,
  .log_error = host_log_error,
  .register_capability = host_register_capability,
  .register_js_addon = host_register_js_addon,
  .get_runtime_info = parts_and_patterns_plugins_get_runtime_info,
  .report_capability = host_report_capability
};

static const char *plugin_status_reason(int code) {
  switch (code) {
    case PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_HARDWARE: return "unsupported-hardware";
    case PARTS_AND_PATTERNS_PLUGIN_ERR_MISSING_DEPENDENCY: return "missing-dependency";
    case PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_BACKEND: return "unsupported-backend";
    case PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_OS: return "unsupported-os";
    case PARTS_AND_PATTERNS_PLUGIN_ERR_INIT_FAILED: return "init-failed";
    default: return "init-failed";
  }
}

static bool plugin_status_is_compat_decline(int code) {
  return code == PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_HARDWARE ||
         code == PARTS_AND_PATTERNS_PLUGIN_ERR_MISSING_DEPENDENCY ||
         code == PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_BACKEND ||
         code == PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_OS;
}

static SDL_SharedObject *load_shared_object_with_sibling_deps(const char *shared_lib_path) {
#ifdef _WIN32
  char dir[4096];
  const char *slash = strrchr(shared_lib_path, '\\');
  const char *fslash = strrchr(shared_lib_path, '/');
  if (fslash && (!slash || fslash > slash)) slash = fslash;
  bool set_dir = false;
  if (slash && (size_t)(slash - shared_lib_path) < sizeof(dir)) {
    size_t n = (size_t)(slash - shared_lib_path);
    memcpy(dir, shared_lib_path, n);
    dir[n] = '\0';
    set_dir = SetDllDirectoryA(dir) != 0;
  }
  SDL_SharedObject *obj = SDL_LoadObject(shared_lib_path);
  if (set_dir) SetDllDirectoryA(NULL);
  return obj;
#else
  return SDL_LoadObject(shared_lib_path);
#endif
}

bool parts_and_patterns_plugins_load_ex(const char *shared_lib_path, bool optional) {
  if (!shared_lib_path || shared_lib_path[0] == '\0' || g_plugin_count >= MAX_PLUGINS) {
    return false;
  }
  SDL_SharedObject *obj = load_shared_object_with_sibling_deps(shared_lib_path);
  if (!obj) {
    const char *err = SDL_GetError();
    if (optional) {
      fprintf(stderr, "[plugin] Optional plugin '%s' unavailable (missing-dependency): %s\n",
        shared_lib_path, err ? err : "unable to load shared library");
      return true;
    }
    fprintf(stderr, "[plugin:error] Required plugin '%s' failed to load (missing dependency or unreadable library): %s\n",
      shared_lib_path, err ? err : "unable to load shared library");
    return false;
  }
  SDL_FunctionPointer sym = SDL_LoadFunction(obj, PARTS_AND_PATTERNS_PLUGIN_INIT_SYMBOL);
  if (!sym) {
    fprintf(stderr, "[plugin:error] Plugin '%s' missing symbol '%s'\n", shared_lib_path, PARTS_AND_PATTERNS_PLUGIN_INIT_SYMBOL);
    SDL_UnloadObject(obj);
    return false;
  }

  /* Snapshot vtable/addon registries before init so failed initialization leaves no dangling pointers.
     Named capability reports are copied by value and intentionally retained for diagnostics. */
  int prev_addon_count = g_addon_count;
  void *prev_capabilities[MAX_CAPABILITIES];
  memcpy(prev_capabilities, g_capabilities, sizeof(prev_capabilities));

  PartsAndPatternsPluginInitFn init_fn = NULL;
  memcpy(&init_fn, &sym, sizeof(init_fn));
  int init_rc = init_fn(&g_host_api);
  if (init_rc != 0) {
    for (int i = g_addon_count - 1; i >= prev_addon_count; i--) {
      if (g_addons[i].shutdown) {
        g_addons[i].shutdown(g_addons[i].user_data);
      }
      memset(&g_addons[i], 0, sizeof(g_addons[i]));
    }
    g_addon_count = prev_addon_count;
    memcpy(g_capabilities, prev_capabilities, sizeof(g_capabilities));
    SDL_UnloadObject(obj);
    const char *reason = plugin_status_reason(init_rc);
    if (optional && plugin_status_is_compat_decline(init_rc)) {
      fprintf(stdout, "[plugin] Optional plugin '%s' declined initialization (%s)\n", shared_lib_path, reason);
      return true;
    }
    fprintf(stderr, "[plugin:error] %s plugin '%s' failed initialization (%s, code %d)\n",
      optional ? "Optional" : "Required", shared_lib_path, reason, init_rc);
    return false;
  }
  g_plugins[g_plugin_count++] = obj;
  return true;
}

bool parts_and_patterns_plugins_load(const char *shared_lib_path) {
  return parts_and_patterns_plugins_load_ex(shared_lib_path, false);
}

bool parts_and_patterns_plugins_has_named_capability(const char *name) {
  const PartsAndPatternsCapabilityReport *r = parts_and_patterns_plugins_find_capability(name);
  return r && r->supported;
}

int parts_and_patterns_plugins_capability_count(void) {
  return g_named_capability_count;
}

const PartsAndPatternsCapabilityReport *parts_and_patterns_plugins_capability_at(int index) {
  if (index < 0 || index >= g_named_capability_count) return NULL;
  return &g_named_capabilities[index];
}

const PartsAndPatternsCapabilityReport *parts_and_patterns_plugins_find_capability(const char *name) {
  if (!name || !name[0]) return NULL;
  for (int i = 0; i < g_named_capability_count; i++) {
    if (strcmp(g_named_capabilities[i].name, name) == 0) return &g_named_capabilities[i];
  }
  return NULL;
}

void *parts_and_patterns_plugins_get_capability(PartsAndPatternsCapabilityId cap_id) {
  if ((int)cap_id <= 0 || (int)cap_id >= MAX_CAPABILITIES) {
    return NULL;
  }
  return g_capabilities[(int)cap_id];
}

int parts_and_patterns_plugins_loaded_count(void) {
  return g_plugin_count;
}

bool parts_and_patterns_plugins_has_addon(const char *name) {
  if (!name) return false;
  for (int i = 0; i < g_addon_count; i++) {
    if (strcmp(g_addons[i].name, name) == 0) return true;
  }
  return false;
}

int parts_and_patterns_plugins_addon_count(void) {
  return g_addon_count;
}

const char *parts_and_patterns_plugins_addon_name(int index) {
  if (index < 0 || index >= g_addon_count) return NULL;
  return g_addons[index].name;
}

int parts_and_patterns_plugins_invoke_addon(
  const char *name,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
) {
  if (out_len) *out_len = 0;
  if (!name || name[0] == '\0') return -1;
  if (in_len > 0 && !in_bytes) return -1;
  if (out_cap > 0 && !out_bytes) return -1;

  for (int i = 0; i < g_addon_count; i++) {
    if (strcmp(g_addons[i].name, name) == 0) {
      size_t written = 0;
      int rc = g_addons[i].invoke(g_addons[i].user_data, op, in_bytes, in_len, out_bytes, out_cap, &written);
      if (rc >= 0) {
        if (written > out_cap) {
          fprintf(
            stderr,
            "[plugin:error] Addon '%s' reported written=%zu > out_cap=%zu; clamping\n",
            name,
            written,
            out_cap
          );
          written = out_cap;
        }
        if (out_len) *out_len = written;
      } else if (out_len) {
        *out_len = 0;
      }
      return rc;
    }
  }
  return -404;
}

void parts_and_patterns_plugins_unload_all(void) {
  for (int i = g_addon_count - 1; i >= 0; i--) {
    if (g_addons[i].shutdown) {
      g_addons[i].shutdown(g_addons[i].user_data);
    }
  }
  g_addon_count = 0;
  memset(g_addons, 0, sizeof(g_addons));

  for (int i = g_plugin_count - 1; i >= 0; i--) {
    if (g_plugins[i]) {
      SDL_UnloadObject(g_plugins[i]);
      g_plugins[i] = NULL;
    }
  }
  g_plugin_count = 0;
  memset(g_capabilities, 0, sizeof(g_capabilities));
  g_named_capability_count = 0;
  memset(g_named_capabilities, 0, sizeof(g_named_capabilities));
}
