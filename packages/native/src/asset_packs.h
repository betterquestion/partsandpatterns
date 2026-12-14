#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

// Mount before starting workers and unmount only after they have stopped.
bool packs_mount(const char *path, uint32_t expected_crc);
bool packs_finish(void);
void packs_close(void);
bool packs_active(void);
bool packs_contains(const char *path);
uint8_t *asset_read(const char *root, const char *path, size_t *length);
