#ifndef SDL_TS_PLUGIN_ABI_H
#define SDL_TS_PLUGIN_ABI_H

#include "abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Zero-copy binary command entrypoint for native addons invoked from QuickJS via
 * `__sdlTsHost.addons.invoke(name, op, inBuf, outBuf)`.
 *
 * Returns 0 on success (with `*out_len` set to bytes written into `out_bytes`),
 * or a negative error code on failure.
 */
typedef int (*SdlTsPluginInvokeFn)(
  void *user_data,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
);

typedef void (*SdlTsPluginShutdownFn)(void *user_data);

typedef struct SdlTsHostApi {
  uint32_t abi_version;
  void (*log_info)(const char *message);
  void (*log_error)(const char *message);
  int (*register_capability)(SdlTsCapabilityId cap_id, void *vtable);
  int (*register_js_addon)(
    const char *name,
    SdlTsPluginInvokeFn invoke,
    SdlTsPluginShutdownFn shutdown,
    void *user_data
  );
} SdlTsHostApi;

typedef int (*SdlTsPluginInitFn)(const SdlTsHostApi *api);

#define SDL_TS_PLUGIN_INIT_SYMBOL "sdlts_plugin_init_v1"

#ifdef __cplusplus
}
#endif

#endif /* SDL_TS_PLUGIN_ABI_H */
