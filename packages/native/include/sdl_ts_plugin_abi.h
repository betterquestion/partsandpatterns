#ifndef SDL_TS_PLUGIN_ABI_H
#define SDL_TS_PLUGIN_ABI_H

#include "abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct SdlTsHostApi {
  uint32_t abi_version;
  void (*log_info)(const char *message);
  void (*log_error)(const char *message);
  int (*register_capability)(SdlTsCapabilityId cap_id, void *vtable);
} SdlTsHostApi;

typedef int (*SdlTsPluginInitFn)(const SdlTsHostApi *api);

#define SDL_TS_PLUGIN_INIT_SYMBOL "sdlts_plugin_init_v1"

#ifdef __cplusplus
}
#endif

#endif /* SDL_TS_PLUGIN_ABI_H */
