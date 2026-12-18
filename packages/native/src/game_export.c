#include "host_internal.h"
#include "asset_packs.h"
#include <zlib.h>
#if defined(_WIN32)
#include <windows.h>
#elif defined(__APPLE__)
#include <mach-o/dyld.h>
#endif

// The exporter patches the three little-endian words after this unique tag.
// An ordinary development host never opens itself or searches for adjacent games.
#define TAG "PP_GAME_LOCATION_01"
static const volatile unsigned char location[sizeof(TAG)-1 + 12] = TAG;

static uint32_t word(const volatile unsigned char *p) {
  return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

static SDL_IOStream *open_self(void) {
#ifdef _WIN32
  WCHAR wide[32768];
  char path[4 * 32768];
  DWORD n = GetModuleFileNameW(NULL, wide, 32768);
  if (!n || n >= 32768 || !WideCharToMultiByte(CP_UTF8, 0, wide, -1, path, sizeof(path), NULL, NULL)) return NULL;
  return SDL_IOFromFile(path, "rb");
#elif defined(__APPLE__)
  char path[4096];
  uint32_t size = sizeof(path);
  return _NSGetExecutablePath(path, &size) ? NULL : SDL_IOFromFile(path, "rb");
#else
  return SDL_IOFromFile("/proc/self/exe", "rb");
#endif
}

static const char *take_string(char **cursor, char *end, bool leaf) {
  char *s = *cursor;
  char *zero = memchr(s, 0, (size_t)(end - s));
  if (!zero || zero == s) return NULL;
  if (leaf && (*s == '.' || strspn(s, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.") != (size_t)(zero-s))) return NULL;
  *cursor = zero + 1;
  return s;
}

static int launch(char *data, size_t length, int frames) {
  const unsigned char *header = (unsigned char *)data;
  uint32_t width = word(header), height = word(header+4), vsync = word(header+8), fps = word(header+12);
  uint32_t archives = word(header+16), plugins = word(header+20);
  if (!width || !height || width > INT32_MAX || height > INT32_MAX || fps > INT32_MAX ||
      vsync > 1 || !archives || archives > 4096 || plugins > 256) return 1;
  char *cursor = data + 24, *end = data + length;
  const char *title = take_string(&cursor, end, false);
  const char *id = take_string(&cursor, end, true);
  const char *base = SDL_GetBasePath();
  if (!title || !id || !base) return 1;
  char *save = SDL_GetPrefPath("partsandpatterns", id);
  if (!save || strlen(save) >= sizeof(g_host.save_root)) {
    SDL_free(save);
    fprintf(stderr, "Cannot open game save directory\n");
    return 1;
  }
  strcpy(g_host.save_root, save);
  SDL_free(save);
  char path[4096];
  for (uint32_t i = 0; i < archives; i++) {
    if (end - cursor < 4) return 1;
    uint32_t crc = word((unsigned char *)cursor);
    cursor += 4;
    const char *name = take_string(&cursor, end, true);
    if (!name || (size_t)snprintf(path, sizeof(path), "%sdata/%s", base, name) >= sizeof(path)) return 1;
    if (!packs_mount(path, crc)) {
      fprintf(stderr, "Missing, mismatched or corrupt pack: %s\n", path);
      return 1;
    }
  }
  if (!packs_finish()) return 1;
  for (uint32_t i = 0; i < plugins; i++) {
    const char *raw = take_string(&cursor, end, false);
    if (!raw) return 1;
    bool optional = raw[0] == '?';
    const char *name = optional ? raw + 1 : raw;
    if (!name[0] || name[0] == '.' ||
        strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.") != strlen(name)) {
      return 1;
    }
    if ((size_t)snprintf(path, sizeof(path), "%splugins/%s", base, name) >= sizeof(path) ||
        !parts_and_patterns_plugins_load_ex(path, optional)) return 1;
  }
  if (cursor == end) return 1;
  return run_sdl_app_mode(cursor, (size_t)(end-cursor), "game.js", width, height, title, frames, vsync, fps);
}

int run_exported_game(int argc, char **argv) {
  const volatile unsigned char *fields = location + sizeof(TAG) - 1;
  uint32_t offset = word(fields), size = word(fields+4), checksum = word(fields+8);
  if (!offset && !size && !checksum) return -1;
  int frames = 0;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--frames") && i+1 < argc) {
      char *tail;
      errno = 0;
      long limit = strtol(argv[++i], &tail, 10);
      if (errno || *tail || limit < 1 || limit > INT32_MAX) return 1;
      frames = (int)limit;
    }
  }
  if (!offset || size < 24 || size > 256u * 1024u * 1024u) return 1;
  SDL_IOStream *file = open_self();
  char *data = malloc((size_t)size + 1);
  bool valid = file && data && SDL_SeekIO(file, offset, SDL_IO_SEEK_SET) == offset &&
               SDL_ReadIO(file, data, size) == size && crc32(0, (Bytef *)data, size) == checksum;
  if (file) SDL_CloseIO(file);
  int result = 1;
  if (valid) {
    data[size] = 0;
    result = launch(data, size, frames);
    parts_and_patterns_plugins_unload_all();
    packs_close();
  } else {
    fprintf(stderr, "Cannot read embedded game or checksum mismatch\n");
  }
  free(data);
  return result < 0 ? 1 : result;
}
