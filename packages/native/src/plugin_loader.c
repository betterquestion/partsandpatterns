#include "sdl_ts_plugin_loader.h"

#include <SDL3/SDL.h>
#include <stdio.h>
#include <string.h>

#define MAX_PLUGINS 32
#define MAX_CAPABILITIES 64

static SDL_SharedObject *g_plugins[MAX_PLUGINS];
static int g_plugin_count = 0;

static void *g_capabilities[MAX_CAPABILITIES];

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

static const SdlTsHostApi g_host_api = {
  .abi_version = SDL_TS_SCHEMA_ABI_VERSION,
  .log_info = host_log_info,
  .log_error = host_log_error,
  .register_capability = host_register_capability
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

void sdlts_plugins_unload_all(void) {
  for (int i = g_plugin_count - 1; i >= 0; i--) {
    if (g_plugins[i]) {
      SDL_UnloadObject(g_plugins[i]);
      g_plugins[i] = NULL;
    }
  }
  g_plugin_count = 0;
  memset(g_capabilities, 0, sizeof(g_capabilities));
}
