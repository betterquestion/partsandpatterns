#ifndef PARTS_AND_PATTERNS_PLUGIN_ABI_H
#define PARTS_AND_PATTERNS_PLUGIN_ABI_H

#include "abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Zero-copy binary command entrypoint for native addons invoked from QuickJS via
 * `__partsAndPatternsHost.addons.invoke(name, op, inBuf, outBuf)`.
 *
 * Returns 0 on success (with `*out_len` set to bytes written into `out_bytes`),
 * or a negative error code on failure.
 */
typedef int (*PartsAndPatternsPluginInvokeFn)(
  void *user_data,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
);

typedef void (*PartsAndPatternsPluginShutdownFn)(void *user_data);

typedef struct PartsAndPatternsHostApi {
  uint32_t abi_version;
  void (*log_info)(const char *message);
  void (*log_error)(const char *message);
  int (*register_capability)(PartsAndPatternsCapabilityId cap_id, void *vtable);
  int (*register_js_addon)(
    const char *name,
    PartsAndPatternsPluginInvokeFn invoke,
    PartsAndPatternsPluginShutdownFn shutdown,
    void *user_data
  );
} PartsAndPatternsHostApi;

typedef int (*PartsAndPatternsPluginInitFn)(const PartsAndPatternsHostApi *api);

#define PARTS_AND_PATTERNS_PLUGIN_INIT_SYMBOL "parts_and_patterns_plugin_init_v1"

#ifdef __cplusplus
}
#endif

#endif /* PARTS_AND_PATTERNS_PLUGIN_ABI_H */
