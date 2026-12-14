#ifndef PP_SANDBOX_FS_H
#define PP_SANDBOX_FS_H

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

// Roots come from the command line. Only the relative path is supplied by game code.
bool sandbox_relative_path(const char *rel, size_t len, char *out, size_t capacity);
FILE *sandbox_open(const char *root, const char *relative, bool writing);
uint8_t *sandbox_read(const char *root, const char *relative, size_t *out_len);
uint8_t *read_file_all(const char *path, size_t *out_len);

#endif
