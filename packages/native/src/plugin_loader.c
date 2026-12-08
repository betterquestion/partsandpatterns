#include "sdl_ts_plugin_loader.h"

#include <SDL3/SDL.h>
#include <stdio.h>
#include <string.h>

#define MAX_PLUGINS 32
#define MAX_CAPABILITIES 64
#define MAX_ADDONS 32
#define MAX_ADDON_NAME 64

typedef struct RegisteredAddon {
  char name[MAX_ADDON_NAME];
  SdlTsPluginInvokeFn invoke;
  SdlTsPluginShutdownFn shutdown;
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

static int host_register_capability(SdlTsCapabilityId cap_id, void *vtable) {
  if ((int)cap_id <= 0 || (int)cap_id >= MAX_CAPABILITIES) {
    return -1;
  }
  g_capabilities[(int)cap_id] = vtable;
  return 0;
}

static int host_register_js_addon(
  const char *name,
  SdlTsPluginInvokeFn invoke,
  SdlTsPluginShutdownFn shutdown,
  void *user_data
) {
  if (!name || name[0] == '\0' || !invoke) {
    return -1;
  }
  for (int i = 0; i < g_addon_count; i++) {
    if (strcmp(g_addons[i].name, name) == 0) {
      g_addons[i].invoke = invoke;
      g_addons[i].shutdown = shutdown;
      g_addons[i].user_data = user_data;
      return 0;
    }
  }
  if (g_addon_count >= MAX_ADDONS) {
    return -2;
  }
  RegisteredAddon *slot = &g_addons[g_addon_count++];
  snprintf(slot->name, sizeof(slot->name), "%s", name);
  slot->invoke = invoke;
  slot->shutdown = shutdown;
  slot->user_data = user_data;
  return 0;
}

static const SdlTsHostApi g_host_api = {
  .abi_version = SDL_TS_SCHEMA_ABI_VERSION,
  .log_info = host_log_info,
  .log_error = host_log_error,
  .register_capability = host_register_capability,
  .register_js_addon = host_register_js_addon
};

bool sdlts_plugins_load(const char *shared_lib_path) {
  if (!shared_lib_path || g_plugin_count >= MAX_PLUGINS) {
    return false;
  }
  SDL_SharedObject *obj = SDL_LoadObject(shared_lib_path);
  if (!obj) {
    fprintf(stderr, "Failed to load native plugin '%s': %s\n", shared_lib_path, SDL_GetError());
    return false;
  }
  SDL_FunctionPointer sym = SDL_LoadFunction(obj, SDL_TS_PLUGIN_INIT_SYMBOL);
  if (!sym) {
    fprintf(stderr, "Plugin '%s' missing symbol '%s'\n", shared_lib_path, SDL_TS_PLUGIN_INIT_SYMBOL);
    SDL_UnloadObject(obj);
    return false;
  }
  SdlTsPluginInitFn init_fn = NULL;
  memcpy(&init_fn, &sym, sizeof(init_fn));
  if (init_fn(&g_host_api) != 0) {
    fprintf(stderr, "Plugin '%s' failed initialization\n", shared_lib_path);
    SDL_UnloadObject(obj);
    return false;
  }
  g_plugins[g_plugin_count++] = obj;
  return true;
}

void *sdlts_plugins_get_capability(SdlTsCapabilityId cap_id) {
  if ((int)cap_id <= 0 || (int)cap_id >= MAX_CAPABILITIES) {
    return NULL;
  }
  return g_capabilities[(int)cap_id];
}

int sdlts_plugins_loaded_count(void) {
  return g_plugin_count;
}

bool sdlts_plugins_has_addon(const char *name) {
  if (!name) return false;
  for (int i = 0; i < g_addon_count; i++) {
    if (strcmp(g_addons[i].name, name) == 0) return true;
  }
  return false;
}

int sdlts_plugins_addon_count(void) {
  return g_addon_count;
}

const char *sdlts_plugins_addon_name(int index) {
  if (index < 0 || index >= g_addon_count) return NULL;
  return g_addons[index].name;
}

int sdlts_plugins_invoke_addon(
  const char *name,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
) {
  if (!name) return -1;
  for (int i = 0; i < g_addon_count; i++) {
    if (strcmp(g_addons[i].name, name) == 0) {
      size_t written = 0;
      int rc = g_addons[i].invoke(g_addons[i].user_data, op, in_bytes, in_len, out_bytes, out_cap, &written);
      if (out_len) *out_len = written;
      return rc;
    }
  }
  return -404;
}

void sdlts_plugins_unload_all(void) {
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
