#include "host_internal.h"

#ifdef _WIN32
#include <direct.h>
#include <io.h>
#define parts_and_patterns_mkdir(path) _mkdir(path)
#define pp_fileno _fileno
#define pp_fstat _fstat64
#define pp_stat_t struct __stat64
#define pp_is_reg_file(mode) (((mode) & _S_IFMT) == _S_IFREG)
#else
#include <unistd.h>
#define parts_and_patterns_mkdir(path) mkdir((path), 0755)
#define pp_fileno fileno
#define pp_fstat fstat
#define pp_stat_t struct stat
#define pp_is_reg_file(mode) S_ISREG(mode)
#endif

#define MAX_READ_FILE_BYTES (256U * 1024U * 1024U)

static bool is_safe_rel_path_len(const char *rel, size_t len) {
  if (!rel || len == 0) return false;
  if (memchr(rel, '\0', len) != NULL) return false;
  if (rel[0] == '/' || rel[0] == '\\') return false;
  if (len >= 2 && isalpha((unsigned char)rel[0]) && rel[1] == ':') return false;

  size_t i = 0;
  while (i < len) {
    size_t start = i;
    while (i < len && rel[i] != '/' && rel[i] != '\\') i++;
    size_t seg_len = i - start;
    if (seg_len == 2 && rel[start] == '.' && rel[start + 1] == '.') {
      return false;
    }
    if (i < len) i++;
  }
  return true;
}

bool join_sandbox_path_len(const char *root, const char *rel, size_t rel_len, char *out, size_t out_size) {
  if (!is_safe_rel_path_len(rel, rel_len)) return false;
  int n = snprintf(out, out_size, "%s/%.*s", root, (int)rel_len, rel);
  return n > 0 && (size_t)n < out_size;
}

void ensure_parent_dirs(const char *full_path) {
  char tmp[1024];
  size_t len = strlen(full_path);
  if (len >= sizeof(tmp)) return;
  memcpy(tmp, full_path, len + 1);
  for (char *p = tmp + 1; *p; p++) {
    if (*p == '/' || *p == '\\') {
      char saved = *p;
      *p = '\0';
      parts_and_patterns_mkdir(tmp);
      *p = saved;
    }
  }
}

uint8_t *read_file_all(const char *path, size_t *out_len) {
  SDL_PathInfo info;
  if (!SDL_GetPathInfo(path, &info) || info.type != SDL_PATHTYPE_FILE) {
    return NULL;
  }
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  pp_stat_t st;
  if (pp_fstat(pp_fileno(f), &st) != 0 || !pp_is_reg_file(st.st_mode)) {
    fclose(f);
    return NULL;
  }
  if (st.st_size < 0 || (uint64_t)st.st_size > (uint64_t)MAX_READ_FILE_BYTES) {
    fclose(f);
    return NULL;
  }
  size_t sz = (size_t)st.st_size;
  uint8_t *buf = (uint8_t *)malloc(sz + 1);
  if (!buf) {
    fclose(f);
    return NULL;
  }
  size_t total_read = 0;
  while (total_read < sz) {
    size_t n = fread(buf + total_read, 1, sz - total_read, f);
    if (n == 0) break;
    total_read += n;
  }
  bool read_err = ferror(f) != 0;
  fclose(f);
  if (read_err) {
    free(buf);
    return NULL;
  }
  buf[total_read] = '\0';
  *out_len = total_read;
  return buf;
}
