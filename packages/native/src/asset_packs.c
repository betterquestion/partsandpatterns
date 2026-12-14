#include "asset_packs.h"
#include "sandbox_fs.h"
#include <SDL3/SDL.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

#define MAX_ASSET (256u * 1024u * 1024u)
#define MAX_INDEX (64u * 1024u * 1024u)

typedef struct Pack {
  char *filename;
  struct Pack *next;
} Pack;

typedef struct {
  char *path;
  Pack *pack;
  uint32_t offset, stored, raw, checksum, codec;
} Entry;

static Pack *packs;
static Entry *entries;
static size_t count;
static size_t capacity;

static uint32_t word(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static bool parse_index(Pack *pack, const uint8_t *p, size_t left, uint32_t n, uint32_t payload) {
  uint32_t cursor = 0;
  for (uint32_t i = 0; i < n; i++) {
    if (left < 24) return false;
    Entry entry = { NULL, pack, word(p), word(p+4), word(p+8), word(p+12), word(p+16) };
    uint32_t len = word(p+20);
    p += 24;
    left -= 24;
    if (entry.offset != cursor || entry.stored > payload - cursor || entry.raw > MAX_ASSET ||
        entry.codec > 1 || (entry.codec ? entry.stored >= entry.raw : entry.stored != entry.raw) ||
        len > left || !len || len >= 1024) return false;
    char normalized[1024];
    if (!sandbox_relative_path((const char *)p, len, normalized, sizeof(normalized)) ||
        strlen(normalized) != len || memcmp(normalized, p, len)) return false;
    if (count == capacity) {
      if (capacity >= 4194304) return false;
      size_t next = capacity ? capacity * 2 : 128;
      Entry *grown = realloc(entries, next * sizeof(*entries));
      if (!grown) return false;
      entries = grown;
      capacity = next;
    }
    entry.path = malloc(len + 1);
    if (!entry.path) return false;
    memcpy(entry.path, normalized, len + 1);
    entries[count++] = entry;
    cursor += entry.stored;
    p += len;
    left -= len;
  }
  return !left && cursor == payload;
}

bool packs_mount(const char *path, uint32_t expected_crc) {
  SDL_IOStream *file = SDL_IOFromFile(path, "rb");
  if (!file) return false;
  bool ok = false;
  uint8_t *index = NULL;
  uint8_t footer[16];
  Sint64 size = SDL_GetIOSize(file);
  if (size < 16 || size > INT32_MAX || SDL_SeekIO(file, size - 16, SDL_IO_SEEK_SET) < 0 ||
      SDL_ReadIO(file, footer, 16) != 16 || memcmp(footer, "PAK1", 4)) goto done;
  uint32_t n = word(footer+4), bytes = word(footer+8);
  if (bytes > MAX_INDEX || bytes > size - 16 || n > bytes / 25 || word(footer+12) != expected_crc) goto done;
  uint32_t payload = (uint32_t)size - 16 - bytes;
  index = malloc(bytes ? bytes : 1);
  if (!index || SDL_SeekIO(file, payload, SDL_IO_SEEK_SET) < 0 ||
      (bytes && SDL_ReadIO(file, index, bytes) != bytes) || crc32(0, index, bytes) != expected_crc) goto done;
  Pack *pack = calloc(1, sizeof(*pack));
  if (!pack) goto done;
  pack->next = packs;
  packs = pack;
  pack->filename = SDL_strdup(path);
  ok = pack->filename && parse_index(pack, index, bytes, n, payload);
done:
  free(index);
  SDL_CloseIO(file);
  return ok;
}

static int compare(const void *left, const void *right) {
  return strcmp(((const Entry *)left)->path, ((const Entry *)right)->path);
}

bool packs_finish(void) {
  if (count > 1) qsort(entries, count, sizeof(*entries), compare);
  for (size_t i = 1; i < count; i++) {
    if (!compare(entries + i - 1, entries + i)) return false;
  }
  return packs != NULL;
}

void packs_close(void) {
  for (size_t i = 0; i < count; i++) free(entries[i].path);
  free(entries);
  entries = NULL;
  capacity = count = 0;
  while (packs) {
    Pack *next = packs->next;
    SDL_free(packs->filename);
    free(packs);
    packs = next;
  }
}

bool packs_active(void) { return packs != NULL; }

static const Entry *lookup(const char *path) {
  Entry key = { .path = (char *)path };
  return count ? bsearch(&key, entries, count, sizeof(*entries), compare) : NULL;
}

bool packs_contains(const char *path) { return lookup(path) != NULL; }

uint8_t *asset_read(const char *root, const char *path, size_t *length) {
  if (!packs) return sandbox_read(root, path, length);
  const Entry *entry = lookup(path);
  if (!entry) return NULL;
  // Each reader owns its seek position, including simultaneous main and worker reads.
  SDL_IOStream *file = SDL_IOFromFile(entry->pack->filename, "rb");
  if (!file) return NULL;
  uint8_t *raw = malloc((size_t)entry->raw + 1);
  uint8_t *data = entry->codec ? malloc(entry->stored) : raw;
  bool ok = raw && data && SDL_SeekIO(file, entry->offset, SDL_IO_SEEK_SET) >= 0 &&
            (!entry->stored || SDL_ReadIO(file, data, entry->stored) == entry->stored);
  SDL_CloseIO(file);
  if (entry->codec) {
    uLongf out = entry->raw;
    ok = ok && uncompress(raw, &out, data, entry->stored) == Z_OK && out == entry->raw;
    free(data);
  }
  if (!ok || crc32(0, raw, entry->raw) != entry->checksum) {
    fprintf(stderr, "Unreadable or corrupt asset '%s' in %s\n", path, entry->pack->filename);
    free(raw);
    return NULL;
  }
  raw[entry->raw] = 0;
  *length = entry->raw;
  return raw;
}
