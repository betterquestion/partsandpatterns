#include "parts_and_patterns_plugin_loader.h"

#include <SDL3/SDL.h>
#include <stdio.h>
#include <string.h>

#define MAX_PLUGINS 32
#define MAX_CAPABILITIES 64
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

static RegisteredAddon g_addons[MAX_ADDONS];
static int g_addon_count = 0;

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
  .register_js_addon = host_register_js_addon
};

bool parts_and_patterns_plugins_load(const char *shared_lib_path) {
  if (!shared_lib_path || shared_lib_path[0] == '\0' || g_plugin_count >= MAX_PLUGINS) {
    return false;
  }
  SDL_SharedObject *obj = SDL_LoadObject(shared_lib_path);
  if (!obj) {
    fprintf(stderr, "Failed to load native plugin '%s': %s\n", shared_lib_path, SDL_GetError());
    return false;
  }
  SDL_FunctionPointer sym = SDL_LoadFunction(obj, PARTS_AND_PATTERNS_PLUGIN_INIT_SYMBOL);
  if (!sym) {
    fprintf(stderr, "Plugin '%s' missing symbol '%s'\n", shared_lib_path, PARTS_AND_PATTERNS_PLUGIN_INIT_SYMBOL);
    SDL_UnloadObject(obj);
    return false;
  }

  /* Snapshot registries before init so failed initialization leaves no dangling pointers. */
  int prev_addon_count = g_addon_count;
  void *prev_capabilities[MAX_CAPABILITIES];
  memcpy(prev_capabilities, g_capabilities, sizeof(prev_capabilities));

  PartsAndPatternsPluginInitFn init_fn = NULL;
  memcpy(&init_fn, &sym, sizeof(init_fn));
  int init_rc = init_fn(&g_host_api);
  if (init_rc != 0) {
    fprintf(stderr, "Plugin '%s' failed initialization (code %d); rolling back registrations\n", shared_lib_path, init_rc);
    for (int i = g_addon_count - 1; i >= prev_addon_count; i--) {
      if (g_addons[i].shutdown) {
        g_addons[i].shutdown(g_addons[i].user_data);
      }
      memset(&g_addons[i], 0, sizeof(g_addons[i]));
    }
    g_addon_count = prev_addon_count;
    memcpy(g_capabilities, prev_capabilities, sizeof(g_capabilities));
    SDL_UnloadObject(obj);
    return false;
  }
  g_plugins[g_plugin_count++] = obj;
  return true;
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
}
