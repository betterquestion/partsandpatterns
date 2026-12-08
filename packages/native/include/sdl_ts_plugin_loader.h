#ifndef SDL_TS_PLUGIN_LOADER_H
#define SDL_TS_PLUGIN_LOADER_H

#include "sdl_ts_plugin_abi.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

bool sdlts_plugins_load(const char *shared_lib_path);
void *sdlts_plugins_get_capability(SdlTsCapabilityId cap_id);
int sdlts_plugins_loaded_count(void);

bool sdlts_plugins_has_addon(const char *name);
int sdlts_plugins_addon_count(void);
const char *sdlts_plugins_addon_name(int index);
int sdlts_plugins_invoke_addon(
  const char *name,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
);

void sdlts_plugins_unload_all(void);

#endif /* SDL_TS_PLUGIN_LOADER_H */
