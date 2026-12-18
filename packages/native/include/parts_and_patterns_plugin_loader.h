#ifndef PARTS_AND_PATTERNS_PLUGIN_LOADER_H
#define PARTS_AND_PATTERNS_PLUGIN_LOADER_H

#include "parts_and_patterns_plugin_abi.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct PartsAndPatternsCapabilityReport {
  char name[96];
  bool supported;
  char reason[64];
  char detail[256];
} PartsAndPatternsCapabilityReport;

bool parts_and_patterns_plugins_load(const char *shared_lib_path);
bool parts_and_patterns_plugins_load_ex(const char *shared_lib_path, bool optional);
void *parts_and_patterns_plugins_get_capability(PartsAndPatternsCapabilityId cap_id);
int parts_and_patterns_plugins_loaded_count(void);

void parts_and_patterns_plugins_set_gpu_runtime(
  const char *backend,
  const char *device,
  const char *driver,
  uint32_t shader_formats,
  bool fp16
);
void parts_and_patterns_plugins_get_runtime_info(PartsAndPatternsRuntimeInfo *out);

int parts_and_patterns_plugins_report_capability(
  const char *name,
  bool supported,
  const char *reason,
  const char *detail
);
bool parts_and_patterns_plugins_has_named_capability(const char *name);
int parts_and_patterns_plugins_capability_count(void);
const PartsAndPatternsCapabilityReport *parts_and_patterns_plugins_capability_at(int index);
const PartsAndPatternsCapabilityReport *parts_and_patterns_plugins_find_capability(const char *name);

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
