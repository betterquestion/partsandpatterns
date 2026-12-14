#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif
#include "sandbox_fs.h"
#include <SDL3/SDL.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <io.h>
#define pp_fileno _fileno
#define pp_fstat _fstat64
#define pp_stat_t struct __stat64
#define pp_is_reg_file(mode) (((mode) & _S_IFMT) == _S_IFREG)
#else
#include <unistd.h>
#define pp_fileno fileno
#define pp_fstat fstat
#define pp_stat_t struct stat
#define pp_is_reg_file(mode) S_ISREG(mode)
#endif

#define MAX_READ_FILE_BYTES (256U * 1024U * 1024U)

bool sandbox_relative_path(const char *rel, size_t len, char *out, size_t capacity) {
  if (!rel || !out || !len || len >= capacity || memchr(rel, 0, len) ||
      rel[0] == '/' || rel[0] == '\\' || memchr(rel, ':', len)) return false;
  size_t used = 0;
  for (size_t start = 0; start < len;) {
    size_t end = start;
    while (end < len && rel[end] != '/' && rel[end] != '\\') end++;
    size_t n = end - start;
    if (end == len && n == 1 && rel[start] == '.') return false;
    if (end == len - 1) return false;
    if (n == 2 && !memcmp(rel + start, "..", 2)) return false;
    if (n && !(n == 1 && rel[start] == '.')) {
#ifdef _WIN32
      if (rel[end - 1] == '.' || rel[end - 1] == ' ') return false;
#endif
      if (used) out[used++] = '/';
      memcpy(out + used, rel + start, n);
      used += n;
    }
    start = end + 1;
  }
  out[used] = 0;
  return used != 0;
}

#ifndef _WIN32
// Resolve every component relative to the already opened parent. No pathname
// is checked and subsequently reopened, including on the asynchronous read lane.
static FILE *open_relative(const char *root, char *path, bool writing) {
  int dir = open(root, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (dir < 0) return NULL;
  char *slash;
  while ((slash = strchr(path, '/')) != NULL) {
    *slash = 0;
    if (writing && mkdirat(dir, path, 0755) < 0 && errno != EEXIST) {
      close(dir);
      return NULL;
    }
    int next = openat(dir, path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    close(dir);
    if (next < 0) return NULL;
    dir = next;
    path = slash + 1;
  }
  int flags = O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (writing ? O_WRONLY | O_CREAT : O_RDONLY);
  int fd = openat(dir, path, flags, 0644);
  close(dir);
  if (fd < 0) return NULL;
  struct stat st;
  if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode) &&
      (!writing || (st.st_nlink == 1 && ftruncate(fd, 0) == 0))) {
    FILE *file = fdopen(fd, writing ? "wb" : "rb");
    if (file) return file;
  }
  close(fd);
  return NULL;
}
#else
// Hold each parent without delete sharing until the leaf is open. Reject
// reparse points (including junctions) before any truncation.
static FILE *open_relative(const char *root, char *path, bool writing) {
  wchar_t full[2048];
  int len = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, root, -1, full, 1024);
  if (!len) return NULL;
  full[len - 1] = L'\\';
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, full + len, 2048 - len)) return NULL;
  HANDLE parents[512];
  size_t count = 0;
  FILE *file = NULL;
  for (wchar_t *p = full + len;; p++) {
    if (*p && *p != L'/') continue;
    bool leaf = !*p;
    *p = 0;
    if (!leaf && writing && !CreateDirectoryW(full, NULL) && GetLastError() != ERROR_ALREADY_EXISTS) break;
    HANDLE h = CreateFileW(full, leaf ? (writing ? GENERIC_WRITE : GENERIC_READ) : FILE_READ_ATTRIBUTES,
      FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, leaf && writing ? OPEN_ALWAYS : OPEN_EXISTING,
      FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, NULL);
    if (h == INVALID_HANDLE_VALUE) break;
    BY_HANDLE_FILE_INFORMATION info;
    if (GetFileType(h) != FILE_TYPE_DISK || !GetFileInformationByHandle(h, &info) ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
        ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) == leaf) {
      CloseHandle(h);
      break;
    }
    if (leaf) {
      if (writing && (info.nNumberOfLinks != 1 || !SetEndOfFile(h))) {
        CloseHandle(h);
        break;
      }
      int fd = _open_osfhandle((intptr_t)h, _O_BINARY | (writing ? _O_WRONLY : _O_RDONLY));
      if (fd < 0) CloseHandle(h);
      else {
        file = _fdopen(fd, writing ? "wb" : "rb");
        if (!file) _close(fd);
      }
      break;
    }
    parents[count++] = h;
    *p = L'\\';
  }
  while (count) CloseHandle(parents[--count]);
  return file;
}
#endif

FILE *sandbox_open(const char *root, const char *relative, bool writing) {
  char path[1024];
  if (!root || !*root || !relative || !sandbox_relative_path(relative, strlen(relative), path, sizeof(path))) return NULL;
  if (writing && !SDL_CreateDirectory(root)) return NULL;
  return open_relative(root, path, writing);
}

static uint8_t *read_stream(FILE *f, size_t *out_len) {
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

uint8_t *sandbox_read(const char *root, const char *relative, size_t *out_len) {
  return read_stream(sandbox_open(root, relative, false), out_len);
}

// CLI entry points and reload paths are selected by the host, not game code.
uint8_t *read_file_all(const char *path, size_t *out_len) {
  SDL_PathInfo info;
  if (!SDL_GetPathInfo(path, &info) || info.type != SDL_PATHTYPE_FILE) return NULL;
  return read_stream(fopen(path, "rb"), out_len);
}
