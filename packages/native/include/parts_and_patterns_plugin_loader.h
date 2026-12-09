#ifndef PARTS_AND_PATTERNS_PLUGIN_LOADER_H
#define PARTS_AND_PATTERNS_PLUGIN_LOADER_H

#include "parts_and_patterns_plugin_abi.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

bool parts_and_patterns_plugins_load(const char *shared_lib_path);
void *parts_and_patterns_plugins_get_capability(PartsAndPatternsCapabilityId cap_id);
int parts_and_patterns_plugins_loaded_count(void);

bool parts_and_patterns_plugins_has_addon(const char *name);
int parts_and_patterns_plugins_addon_count(void);
const char *parts_and_patterns_plugins_addon_name(int index);
int parts_and_patterns_plugins_invoke_addon(
  const char *name,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
);

void parts_and_patterns_plugins_unload_all(void);

#endif /* PARTS_AND_PATTERNS_PLUGIN_LOADER_H */
