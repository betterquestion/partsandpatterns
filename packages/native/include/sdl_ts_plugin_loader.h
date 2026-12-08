#ifndef SDL_TS_PLUGIN_LOADER_H
#define SDL_TS_PLUGIN_LOADER_H

#include "sdl_ts_plugin_abi.h"

#include <stdbool.h>

bool sdlts_plugins_load(const char *shared_lib_path);
void *sdlts_plugins_get_capability(SdlTsCapabilityId cap_id);
int sdlts_plugins_loaded_count(void);
void sdlts_plugins_unload_all(void);

#endif /* SDL_TS_PLUGIN_LOADER_H */
