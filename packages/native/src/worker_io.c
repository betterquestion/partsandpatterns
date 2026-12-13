#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif

#include "parts_and_patterns_worker_io.h"

#include <SDL3/SDL.h>
#include <ctype.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#ifdef _WIN32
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

#if PARTS_AND_PATTERNS_HAS_CURL
#include <curl/curl.h>
#else
/* Runtime-loaded libcurl fallback using stable libcurl C ABI (libcurl.so.4 / libcurl.dylib / libcurl.dll). */
typedef void CURL;
typedef int CURLcode;
typedef int CURLoption;
typedef int CURLINFO;
typedef int64_t curl_off_t;
struct curl_slist {
  char *data;
  struct curl_slist *next;
};

#define CURLE_OK 0
#define CURLE_WRITE_ERROR 23
#define CURLE_ABORTED_BY_CALLBACK 42
#define CURL_GLOBAL_DEFAULT 3L

#define CURLOPT_WRITEDATA 10001
#define CURLOPT_URL 10002
#define CURLOPT_POSTFIELDS 10015
#define CURLOPT_HTTPHEADER 10023
#define CURLOPT_HEADERDATA 10029
#define CURLOPT_CUSTOMREQUEST 10036
#define CURLOPT_XFERINFODATA 10057
#define CURLOPT_WRITEFUNCTION 20011
#define CURLOPT_HEADERFUNCTION 20079
#define CURLOPT_XFERINFOFUNCTION 20219
#define CURLOPT_POSTFIELDSIZE_LARGE 30120
#define CURLOPT_TIMEOUT 13
#define CURLOPT_NOPROGRESS 43
#define CURLOPT_NOBODY 44
#define CURLOPT_FOLLOWLOCATION 52
#define CURLOPT_MAXREDIRS 68
#define CURLOPT_CONNECTTIMEOUT 78
#define CURLOPT_NOSIGNAL 99
#define CURLOPT_TIMEOUT_MS 155
#define CURLOPT_CONNECTTIMEOUT_MS 156

#define CURLINFO_RESPONSE_CODE 0x200002

typedef struct DynCurlApi {
  SDL_SharedObject *lib;
  CURLcode (*global_init)(long flags);
  void (*global_cleanup)(void);
  CURL *(*easy_init)(void);
  void (*easy_cleanup)(CURL *curl);
  CURLcode (*easy_setopt)(CURL *curl, CURLoption option, ...);
  CURLcode (*easy_perform)(CURL *curl);
  CURLcode (*easy_getinfo)(CURL *curl, CURLINFO info, ...);
  const char *(*easy_strerror)(CURLcode code);
  struct curl_slist *(*slist_append)(struct curl_slist *list, const char *str);
  void (*slist_free_all)(struct curl_slist *list);
  bool loaded;
} DynCurlApi;

static DynCurlApi g_dyn_curl = { 0 };

static bool dyn_curl_load(void) {
  if (g_dyn_curl.loaded) return true;
#if defined(_WIN32)
  static const char *const candidates[] = { "libcurl-x64.dll", "libcurl.dll" };
#elif defined(__APPLE__)
  static const char *const candidates[] = { "libcurl.4.dylib", "libcurl.dylib" };
#else
  static const char *const candidates[] = { "libcurl.so.4", "libcurl.so" };
#endif
  SDL_SharedObject *lib = NULL;
  for (size_t i = 0; i < sizeof(candidates) / sizeof(candidates[0]); i++) {
    lib = SDL_LoadObject(candidates[i]);
    if (lib) break;
  }
  if (!lib) return false;

  SDL_FunctionPointer f_global_init = SDL_LoadFunction(lib, "curl_global_init");
  SDL_FunctionPointer f_global_cleanup = SDL_LoadFunction(lib, "curl_global_cleanup");
  SDL_FunctionPointer f_easy_init = SDL_LoadFunction(lib, "curl_easy_init");
  SDL_FunctionPointer f_easy_cleanup = SDL_LoadFunction(lib, "curl_easy_cleanup");
  SDL_FunctionPointer f_easy_setopt = SDL_LoadFunction(lib, "curl_easy_setopt");
  SDL_FunctionPointer f_easy_perform = SDL_LoadFunction(lib, "curl_easy_perform");
  SDL_FunctionPointer f_easy_getinfo = SDL_LoadFunction(lib, "curl_easy_getinfo");
  SDL_FunctionPointer f_easy_strerror = SDL_LoadFunction(lib, "curl_easy_strerror");
  SDL_FunctionPointer f_slist_append = SDL_LoadFunction(lib, "curl_slist_append");
  SDL_FunctionPointer f_slist_free_all = SDL_LoadFunction(lib, "curl_slist_free_all");

  if (
    !f_global_init || !f_global_cleanup || !f_easy_init || !f_easy_cleanup ||
    !f_easy_setopt || !f_easy_perform || !f_easy_getinfo || !f_easy_strerror ||
    !f_slist_append || !f_slist_free_all
  ) {
    SDL_UnloadObject(lib);
    return false;
  }

  g_dyn_curl.lib = lib;
  memcpy(&g_dyn_curl.global_init, &f_global_init, sizeof(g_dyn_curl.global_init));
  memcpy(&g_dyn_curl.global_cleanup, &f_global_cleanup, sizeof(g_dyn_curl.global_cleanup));
  memcpy(&g_dyn_curl.easy_init, &f_easy_init, sizeof(g_dyn_curl.easy_init));
  memcpy(&g_dyn_curl.easy_cleanup, &f_easy_cleanup, sizeof(g_dyn_curl.easy_cleanup));
  memcpy(&g_dyn_curl.easy_setopt, &f_easy_setopt, sizeof(g_dyn_curl.easy_setopt));
  memcpy(&g_dyn_curl.easy_perform, &f_easy_perform, sizeof(g_dyn_curl.easy_perform));
  memcpy(&g_dyn_curl.easy_getinfo, &f_easy_getinfo, sizeof(g_dyn_curl.easy_getinfo));
  memcpy(&g_dyn_curl.easy_strerror, &f_easy_strerror, sizeof(g_dyn_curl.easy_strerror));
  memcpy(&g_dyn_curl.slist_append, &f_slist_append, sizeof(g_dyn_curl.slist_append));
  memcpy(&g_dyn_curl.slist_free_all, &f_slist_free_all, sizeof(g_dyn_curl.slist_free_all));

  if (g_dyn_curl.global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) {
    SDL_UnloadObject(lib);
    memset(&g_dyn_curl, 0, sizeof(g_dyn_curl));
    return false;
  }
  g_dyn_curl.loaded = true;
  return true;
}

static void dyn_curl_unload(void) {
  if (!g_dyn_curl.loaded) return;
  g_dyn_curl.global_cleanup();
  if (g_dyn_curl.lib) {
    SDL_UnloadObject(g_dyn_curl.lib);
  }
  memset(&g_dyn_curl, 0, sizeof(g_dyn_curl));
}

#define pp_curl_easy_init() g_dyn_curl.easy_init()
#define pp_curl_easy_cleanup(c) g_dyn_curl.easy_cleanup(c)
#define pp_curl_easy_setopt g_dyn_curl.easy_setopt
#define pp_curl_easy_perform(c) g_dyn_curl.easy_perform(c)
#define pp_curl_easy_getinfo g_dyn_curl.easy_getinfo
#define pp_curl_easy_strerror(r) g_dyn_curl.easy_strerror(r)
#define pp_curl_slist_append(l, s) g_dyn_curl.slist_append((l), (s))
#define pp_curl_slist_free_all(l) g_dyn_curl.slist_free_all(l)
#endif

#if PARTS_AND_PATTERNS_HAS_CURL
#define pp_curl_easy_init() curl_easy_init()
#define pp_curl_easy_cleanup(c) curl_easy_cleanup(c)
#define pp_curl_easy_setopt curl_easy_setopt
#define pp_curl_easy_perform(c) curl_easy_perform(c)
#define pp_curl_easy_getinfo curl_easy_getinfo
#define pp_curl_easy_strerror(r) curl_easy_strerror(r)
#define pp_curl_slist_append(l, s) curl_slist_append((l), (s))
#define pp_curl_slist_free_all(l) curl_slist_free_all(l)
#endif

#define INITIAL_QUEUE_CAP 64
#define MAX_PENDING_JOBS 4096
#define FS_WORKER_THREADS 1
#define HTTP_WORKER_THREADS 4
#define MAX_LANE_THREADS 4

#define DEFAULT_CONNECT_TIMEOUT_MS 10000U
#define DEFAULT_TIMEOUT_MS 30000U
#define DEFAULT_MAX_RESPONSE_BYTES (64U * 1024U * 1024U)
#define MAX_FS_READ_BYTES (256U * 1024U * 1024U)
#define MAX_RESPONSE_HEADERS 256U
#define MAX_TOTAL_HEADER_BYTES (64U * 1024U)

typedef struct WorkerJob {
  WorkerTaskKind kind;
  uint32_t request_id;
  char method[16];
  char *target;
  WorkerHttpHeader *headers;
  size_t header_count;
  uint8_t *body;
  size_t body_len;
  bool has_body;
  uint32_t connect_timeout_ms;
  uint32_t timeout_ms;
  size_t max_response_bytes;
} WorkerJob;

typedef struct ActiveSlot {
  bool in_use;
  uint32_t request_id;
  SDL_AtomicInt cancelled;
} ActiveSlot;

typedef struct WorkerLane {
  SDL_Mutex *mutex;
  SDL_Condition *cond;
  SDL_Condition *done_not_full;
  SDL_Thread *threads[MAX_LANE_THREADS];
  int thread_count;
  bool running;
  int in_flight;

  WorkerJob *jobs;
  size_t job_cap;
  size_t job_head;
  size_t job_count;

  WorkerCompletion *done;
  size_t done_cap;
  size_t done_head;
  size_t done_count;

  ActiveSlot active[MAX_LANE_THREADS];
} WorkerLane;

typedef struct WorkerThreadArg {
  WorkerLane *lane;
  int slot_index;
} WorkerThreadArg;

static WorkerLane g_fs_lane = { 0 };
static WorkerLane g_http_lane = { 0 };
static WorkerThreadArg g_fs_args[FS_WORKER_THREADS];
static WorkerThreadArg g_http_args[HTTP_WORKER_THREADS];
static bool g_initialized = false;
static bool g_curl_ready = false;

static char *pp_strdup_n(const char *s, size_t n) {
  char *copy = (char *)malloc(n + 1);
  if (!copy) return NULL;
  if (n > 0) memcpy(copy, s, n);
  copy[n] = '\0';
  return copy;
}

static bool ascii_ieq(const char *a, const char *b) {
  if (!a || !b) return false;
  while (*a && *b) {
    if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return false;
    a++;
    b++;
  }
  return *a == '\0' && *b == '\0';
}

static bool has_header_crlf(const char *s) {
  if (!s) return false;
  for (const char *p = s; *p; p++) {
    if (*p == '\r' || *p == '\n') return true;
  }
  return false;
}

static void free_headers(WorkerHttpHeader *headers, size_t count) {
  if (!headers) return;
  for (size_t i = 0; i < count; i++) {
    free(headers[i].name);
    free(headers[i].value);
  }
  free(headers);
}

static void worker_job_free(WorkerJob *job) {
  if (!job) return;
  free(job->target);
  job->target = NULL;
  free_headers(job->headers, job->header_count);
  job->headers = NULL;
  job->header_count = 0;
  free(job->body);
  job->body = NULL;
  job->body_len = 0;
}

static bool lane_grow_jobs_locked(WorkerLane *lane) {
  size_t new_cap = lane->job_cap == 0 ? INITIAL_QUEUE_CAP : lane->job_cap * 2;
  if (new_cap > MAX_PENDING_JOBS) new_cap = MAX_PENDING_JOBS;
  if (new_cap <= lane->job_cap) return false;

  WorkerJob *next = (WorkerJob *)calloc(new_cap, sizeof(WorkerJob));
  if (!next) return false;
  for (size_t i = 0; i < lane->job_count; i++) {
    next[i] = lane->jobs[(lane->job_head + i) % lane->job_cap];
  }
  free(lane->jobs);
  lane->jobs = next;
  lane->job_cap = new_cap;
  lane->job_head = 0;
  return true;
}

static bool lane_grow_done_locked(WorkerLane *lane) {
  if (lane->done_cap > SIZE_MAX / 2) return false;
  size_t new_cap = lane->done_cap == 0 ? INITIAL_QUEUE_CAP : lane->done_cap * 2;
  WorkerCompletion *next = (WorkerCompletion *)calloc(new_cap, sizeof(WorkerCompletion));
  if (!next) return false;
  for (size_t i = 0; i < lane->done_count; i++) {
    next[i] = lane->done[(lane->done_head + i) % lane->done_cap];
  }
  free(lane->done);
  lane->done = next;
  lane->done_cap = new_cap;
  lane->done_head = 0;
  return true;
}

typedef struct CurlResponseCtx {
  uint8_t *data;
  size_t len;
  size_t cap;
  size_t max_bytes;
  bool overflow;
  bool alloc_failed;

  char status_text[128];
  WorkerHttpHeader *headers;
  size_t header_count;
  size_t header_cap;
  size_t total_header_bytes;

  ActiveSlot *slot;
} CurlResponseCtx;

static void curl_response_reset_headers(CurlResponseCtx *ctx) {
  free_headers(ctx->headers, ctx->header_count);
  ctx->headers = NULL;
  ctx->header_count = 0;
  ctx->header_cap = 0;
  ctx->total_header_bytes = 0;
  ctx->status_text[0] = '\0';
}

static size_t curl_write_cb(void *ptr, size_t size, size_t nmemb, void *userdata) {
  CurlResponseCtx *ctx = (CurlResponseCtx *)userdata;
  if (ctx->slot && SDL_GetAtomicInt(&ctx->slot->cancelled) != 0) {
    return 0;
  }
  if (size != 0 && nmemb > SIZE_MAX / size) {
    ctx->overflow = true;
    return 0;
  }
  size_t total = size * nmemb;
  if (total == 0) return 0;

  if (total > ctx->max_bytes || ctx->len > ctx->max_bytes - total) {
    ctx->overflow = true;
    return 0;
  }

  size_t needed = ctx->len + total + 1;
  if (needed > ctx->cap) {
    size_t next_cap = ctx->cap == 0 ? 4096U : ctx->cap;
    while (next_cap < needed) {
      if (next_cap > (ctx->max_bytes + 1) / 2) {
        next_cap = ctx->max_bytes + 1;
        break;
      }
      next_cap *= 2;
    }
    if (next_cap < needed) next_cap = needed;
    uint8_t *next = (uint8_t *)realloc(ctx->data, next_cap);
    if (!next) {
      ctx->alloc_failed = true;
      return 0;
    }
    ctx->data = next;
    ctx->cap = next_cap;
  }

  memcpy(ctx->data + ctx->len, ptr, total);
  ctx->len += total;
  ctx->data[ctx->len] = '\0';
  return total;
}

static size_t curl_header_cb(char *buffer, size_t size, size_t nitems, void *userdata) {
  CurlResponseCtx *ctx = (CurlResponseCtx *)userdata;
  if (ctx->slot && SDL_GetAtomicInt(&ctx->slot->cancelled) != 0) {
    return 0;
  }
  if (size != 0 && nitems > SIZE_MAX / size) return 0;
  size_t total = size * nitems;
  if (total == 0) return 0;

  /* Trim trailing CR/LF */
  size_t line_len = total;
  while (line_len > 0 && (buffer[line_len - 1] == '\r' || buffer[line_len - 1] == '\n')) {
    line_len--;
  }
  if (line_len == 0) return total;

  /* Status line: "HTTP/1.1 200 OK" or "HTTP/2 200" */
  if (line_len >= 5 && strncmp(buffer, "HTTP/", 5) == 0) {
    curl_response_reset_headers(ctx);
    const char *p = buffer;
    const char *end = buffer + line_len;
    while (p < end && *p != ' ') p++;
    while (p < end && *p == ' ') p++;
    while (p < end && *p != ' ') p++;
    while (p < end && *p == ' ') p++;
    if (p < end) {
      size_t reason_len = (size_t)(end - p);
      if (reason_len >= sizeof(ctx->status_text)) reason_len = sizeof(ctx->status_text) - 1;
      memcpy(ctx->status_text, p, reason_len);
      ctx->status_text[reason_len] = '\0';
    }
    return total;
  }

  const char *colon = (const char *)memchr(buffer, ':', line_len);
  if (!colon || colon == buffer) return total;

  size_t name_len = (size_t)(colon - buffer);
  while (name_len > 0 && isspace((unsigned char)buffer[name_len - 1])) name_len--;
  if (name_len == 0) return total;

  const char *val = colon + 1;
  size_t val_len = line_len - (size_t)(val - buffer);
  while (val_len > 0 && (*val == ' ' || *val == '\t')) {
    val++;
    val_len--;
  }
  while (val_len > 0 && (val[val_len - 1] == ' ' || val[val_len - 1] == '\t')) {
    val_len--;
  }

  if (ctx->total_header_bytes + name_len + val_len + 2 > MAX_TOTAL_HEADER_BYTES) {
    return total;
  }

  char *lower_name = pp_strdup_n(buffer, name_len);
  if (!lower_name) return total;
  for (size_t i = 0; i < name_len; i++) {
    lower_name[i] = (char)tolower((unsigned char)lower_name[i]);
  }

  /* Combine duplicate header names with ", " per RFC 9110 */
  for (size_t i = 0; i < ctx->header_count; i++) {
    if (strcmp(ctx->headers[i].name, lower_name) == 0) {
      size_t old_len = strlen(ctx->headers[i].value);
      char *combined = (char *)malloc(old_len + 2 + val_len + 1);
      if (combined) {
        memcpy(combined, ctx->headers[i].value, old_len);
        combined[old_len] = ',';
        combined[old_len + 1] = ' ';
        if (val_len > 0) memcpy(combined + old_len + 2, val, val_len);
        combined[old_len + 2 + val_len] = '\0';
        free(ctx->headers[i].value);
        ctx->headers[i].value = combined;
        ctx->total_header_bytes += 2 + val_len;
      }
      free(lower_name);
      return total;
    }
  }

  if (ctx->header_count >= MAX_RESPONSE_HEADERS) {
    free(lower_name);
    return total;
  }

  if (ctx->header_count == ctx->header_cap) {
    size_t next_cap = ctx->header_cap == 0 ? 16U : ctx->header_cap * 2;
    if (next_cap > MAX_RESPONSE_HEADERS) next_cap = MAX_RESPONSE_HEADERS;
    WorkerHttpHeader *next_arr = (WorkerHttpHeader *)realloc(ctx->headers, next_cap * sizeof(WorkerHttpHeader));
    if (!next_arr) {
      free(lower_name);
      return total;
    }
    ctx->headers = next_arr;
    ctx->header_cap = next_cap;
  }

  char *val_copy = pp_strdup_n(val, val_len);
  if (!val_copy) {
    free(lower_name);
    return total;
  }

  ctx->headers[ctx->header_count].name = lower_name;
  ctx->headers[ctx->header_count].value = val_copy;
  ctx->header_count++;
  ctx->total_header_bytes += name_len + val_len;
  return total;
}

static int curl_xferinfo_cb(
  void *clientp,
  curl_off_t dltotal,
  curl_off_t dlnow,
  curl_off_t ultotal,
  curl_off_t ulnow
) {
  (void)dltotal;
  (void)dlnow;
  (void)ultotal;
  (void)ulnow;
  ActiveSlot *slot = (ActiveSlot *)clientp;
  if (slot && SDL_GetAtomicInt(&slot->cancelled) != 0) {
    return 1;
  }
  return 0;
}

static void execute_fs_read(const WorkerJob *job, WorkerCompletion *out) {
  SDL_PathInfo path_info;
  if (!SDL_GetPathInfo(job->target, &path_info)) {
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "File not found: %.180s", job->target);
    return;
  }
  if (path_info.type != SDL_PATHTYPE_FILE) {
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Path is not a regular file: %.180s", job->target);
    return;
  }

  FILE *f = fopen(job->target, "rb");
  if (!f) {
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Failed to open file: %.180s", job->target);
    return;
  }

  pp_stat_t st;
  if (pp_fstat(pp_fileno(f), &st) != 0 || !pp_is_reg_file(st.st_mode)) {
    fclose(f);
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Path is not a regular file: %.180s", job->target);
    return;
  }
  if (st.st_size < 0 || (uint64_t)st.st_size > (uint64_t)MAX_FS_READ_BYTES) {
    fclose(f);
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "File size out of bounds");
    return;
  }

  size_t file_size = (size_t)st.st_size;
  uint8_t *buf = (uint8_t *)malloc(file_size + 1);
  if (!buf) {
    fclose(f);
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Out of memory");
    return;
  }

  size_t total_read = 0;
  while (total_read < file_size) {
    size_t n = fread(buf + total_read, 1, file_size - total_read, f);
    if (n == 0) break;
    total_read += n;
  }
  bool read_err = ferror(f) != 0;
  fclose(f);

  if (read_err) {
    free(buf);
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Failed while reading file");
    return;
  }

  buf[total_read] = '\0';
  out->ok = true;
  out->data = buf;
  out->data_len = total_read;
}

static void execute_http_req(const WorkerJob *job, ActiveSlot *slot, WorkerCompletion *out) {
  if (!g_curl_ready) {
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Native HTTP backend unavailable (libcurl not found)");
    return;
  }

  CURL *curl = pp_curl_easy_init();
  if (!curl) {
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Failed to initialize libcurl");
    return;
  }

  CurlResponseCtx rctx;
  memset(&rctx, 0, sizeof(rctx));
  rctx.max_bytes = job->max_response_bytes > 0 ? job->max_response_bytes : DEFAULT_MAX_RESPONSE_BYTES;
  rctx.slot = slot;

  struct curl_slist *req_headers = NULL;
  for (size_t i = 0; i < job->header_count; i++) {
    const char *name = job->headers[i].name;
    const char *value = job->headers[i].value ? job->headers[i].value : "";
    if (!name || name[0] == '\0') continue;
    size_t nlen = strlen(name);
    size_t vlen = strlen(value);
    char *line = (char *)malloc(nlen + vlen + 3);
    if (!line) {
      pp_curl_slist_free_all(req_headers);
      pp_curl_easy_cleanup(curl);
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "Out of memory building request headers");
      return;
    }
    if (vlen == 0) {
      /* libcurl syntax "Header;" sends an empty header instead of suppressing it */
      memcpy(line, name, nlen);
      line[nlen] = ';';
      line[nlen + 1] = '\0';
    } else {
      memcpy(line, name, nlen);
      line[nlen] = ':';
      line[nlen + 1] = ' ';
      memcpy(line + nlen + 2, value, vlen + 1);
    }
    struct curl_slist *next_list = pp_curl_slist_append(req_headers, line);
    free(line);
    if (!next_list) {
      pp_curl_slist_free_all(req_headers);
      pp_curl_easy_cleanup(curl);
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "Out of memory appending request headers");
      return;
    }
    req_headers = next_list;
  }

  long connect_timeout_ms = (long)(job->connect_timeout_ms > 0 ? job->connect_timeout_ms : DEFAULT_CONNECT_TIMEOUT_MS);
  long timeout_ms = (long)(job->timeout_ms > 0 ? job->timeout_ms : DEFAULT_TIMEOUT_MS);

  pp_curl_easy_setopt(curl, CURLOPT_URL, job->target);
  pp_curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curl_write_cb);
  pp_curl_easy_setopt(curl, CURLOPT_WRITEDATA, &rctx);
  pp_curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, curl_header_cb);
  pp_curl_easy_setopt(curl, CURLOPT_HEADERDATA, &rctx);
  pp_curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
  pp_curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION, curl_xferinfo_cb);
  pp_curl_easy_setopt(curl, CURLOPT_XFERINFODATA, slot);
  pp_curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
  pp_curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
  pp_curl_easy_setopt(curl, CURLOPT_MAXREDIRS, 10L);
  pp_curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT_MS, connect_timeout_ms);
  pp_curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, timeout_ms);

  if (req_headers) {
    pp_curl_easy_setopt(curl, CURLOPT_HTTPHEADER, req_headers);
  }

  if (ascii_ieq(job->method, "HEAD")) {
    pp_curl_easy_setopt(curl, CURLOPT_NOBODY, 1L);
  } else {
    if (job->has_body) {
      static const uint8_t empty_body = 0;
      const void *body_ptr = (job->body && job->body_len > 0) ? (const void *)job->body : (const void *)&empty_body;
      pp_curl_easy_setopt(curl, CURLOPT_POSTFIELDS, body_ptr);
      pp_curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)job->body_len);
    }
    if (!ascii_ieq(job->method, "GET") || job->has_body) {
      pp_curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, job->method);
    }
  }

  CURLcode res = pp_curl_easy_perform(curl);
  long status = 0;
  pp_curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);

  if (req_headers) pp_curl_slist_free_all(req_headers);
  pp_curl_easy_cleanup(curl);

  if (res != CURLE_OK) {
    free(rctx.data);
    curl_response_reset_headers(&rctx);
    out->ok = false;
    if (rctx.overflow) {
      snprintf(out->error, sizeof(out->error), "HTTP response exceeded maximum size limit (%zu bytes)", rctx.max_bytes);
    } else if (rctx.alloc_failed) {
      snprintf(out->error, sizeof(out->error), "Out of memory buffering HTTP response");
    } else if (res == CURLE_ABORTED_BY_CALLBACK || (slot && SDL_GetAtomicInt(&slot->cancelled) != 0)) {
      snprintf(out->error, sizeof(out->error), "HTTP request aborted");
    } else {
      const char *err_str = pp_curl_easy_strerror(res);
      snprintf(out->error, sizeof(out->error), "HTTP error: %.200s", err_str ? err_str : "unknown");
    }
    return;
  }

  out->ok = true;
  out->http_status = (int)status;
  snprintf(out->http_status_text, sizeof(out->http_status_text), "%s", rctx.status_text);
  out->headers = rctx.headers;
  out->header_count = rctx.header_count;
  out->data = rctx.data;
  out->data_len = rctx.len;
}

static int SDLCALL lane_worker_main(void *userdata) {
  WorkerThreadArg *arg = (WorkerThreadArg *)userdata;
  WorkerLane *lane = arg->lane;
  int slot_idx = arg->slot_index;

  for (;;) {
    SDL_LockMutex(lane->mutex);
    while (lane->running && lane->job_count == 0) {
      SDL_WaitCondition(lane->cond, lane->mutex);
    }
    if (!lane->running) {
      SDL_UnlockMutex(lane->mutex);
      break;
    }

    WorkerJob job = lane->jobs[lane->job_head];
    lane->job_head = (lane->job_head + 1) % lane->job_cap;
    lane->job_count--;

    lane->active[slot_idx].in_use = true;
    lane->active[slot_idx].request_id = job.request_id;
    SDL_SetAtomicInt(&lane->active[slot_idx].cancelled, 0);
    SDL_UnlockMutex(lane->mutex);

    WorkerCompletion comp;
    memset(&comp, 0, sizeof(comp));
    comp.kind = job.kind;
    comp.request_id = job.request_id;

    if (job.kind == WORKER_TASK_FS_READ) {
      execute_fs_read(&job, &comp);
    } else if (job.kind == WORKER_TASK_HTTP_REQ) {
      execute_http_req(&job, &lane->active[slot_idx], &comp);
    }

    worker_job_free(&job);

    SDL_LockMutex(lane->mutex);
    bool was_cancelled = SDL_GetAtomicInt(&lane->active[slot_idx].cancelled) != 0;
    lane->active[slot_idx].in_use = false;
    lane->active[slot_idx].request_id = 0;
    SDL_SetAtomicInt(&lane->active[slot_idx].cancelled, 0);

    if (!was_cancelled && lane->running) {
      while (lane->done_count == lane->done_cap && lane->running) {
        if (lane_grow_done_locked(lane)) break;
        /* Backpressure if growth fails under memory pressure rather than silently dropping a completion. */
        SDL_WaitCondition(lane->done_not_full, lane->mutex);
      }
      if (lane->running && lane->done_count < lane->done_cap) {
        size_t tail = (lane->done_head + lane->done_count) % lane->done_cap;
        lane->done[tail] = comp;
        lane->done_count++;
      } else {
        worker_completion_free(&comp);
      }
    } else {
      worker_completion_free(&comp);
    }
    lane->in_flight--;
    SDL_UnlockMutex(lane->mutex);
  }
  return 0;
}

static void lane_shutdown(WorkerLane *lane) {
  if (!lane->mutex) return;

  SDL_LockMutex(lane->mutex);
  lane->running = false;
  for (int i = 0; i < lane->thread_count; i++) {
    if (lane->active[i].in_use) {
      SDL_SetAtomicInt(&lane->active[i].cancelled, 1);
    }
  }
  if (lane->cond) {
    SDL_BroadcastCondition(lane->cond);
  }
  if (lane->done_not_full) {
    SDL_BroadcastCondition(lane->done_not_full);
  }
  SDL_UnlockMutex(lane->mutex);

  for (int i = 0; i < lane->thread_count; i++) {
    if (lane->threads[i]) {
      SDL_WaitThread(lane->threads[i], NULL);
      lane->threads[i] = NULL;
    }
  }
  lane->thread_count = 0;

  for (size_t i = 0; i < lane->job_count; i++) {
    worker_job_free(&lane->jobs[(lane->job_head + i) % lane->job_cap]);
  }
  free(lane->jobs);
  lane->jobs = NULL;
  lane->job_cap = 0;
  lane->job_head = 0;
  lane->job_count = 0;

  for (size_t i = 0; i < lane->done_count; i++) {
    worker_completion_free(&lane->done[(lane->done_head + i) % lane->done_cap]);
  }
  free(lane->done);
  lane->done = NULL;
  lane->done_cap = 0;
  lane->done_head = 0;
  lane->done_count = 0;
  lane->in_flight = 0;

  if (lane->done_not_full) {
    SDL_DestroyCondition(lane->done_not_full);
    lane->done_not_full = NULL;
  }
  if (lane->cond) {
    SDL_DestroyCondition(lane->cond);
    lane->cond = NULL;
  }
  SDL_DestroyMutex(lane->mutex);
  lane->mutex = NULL;
}

static bool lane_init(WorkerLane *lane, WorkerThreadArg *args, int thread_count, const char *name_prefix) {
  memset(lane, 0, sizeof(*lane));
  lane->mutex = SDL_CreateMutex();
  if (!lane->mutex) return false;

  lane->cond = SDL_CreateCondition();
  lane->done_not_full = SDL_CreateCondition();
  if (!lane->cond || !lane->done_not_full) {
    if (lane->done_not_full) SDL_DestroyCondition(lane->done_not_full);
    if (lane->cond) SDL_DestroyCondition(lane->cond);
    SDL_DestroyMutex(lane->mutex);
    lane->done_not_full = NULL;
    lane->cond = NULL;
    lane->mutex = NULL;
    return false;
  }

  lane->jobs = (WorkerJob *)calloc(INITIAL_QUEUE_CAP, sizeof(WorkerJob));
  lane->done = (WorkerCompletion *)calloc(INITIAL_QUEUE_CAP, sizeof(WorkerCompletion));
  if (!lane->jobs || !lane->done) {
    lane_shutdown(lane);
    return false;
  }
  lane->job_cap = INITIAL_QUEUE_CAP;
  lane->done_cap = INITIAL_QUEUE_CAP;
  lane->running = true;

  for (int i = 0; i < thread_count; i++) {
    args[i].lane = lane;
    args[i].slot_index = i;
    char tname[64];
    snprintf(tname, sizeof(tname), "%s-%d", name_prefix, i);
    lane->threads[i] = SDL_CreateThread(lane_worker_main, tname, &args[i]);
    if (!lane->threads[i]) {
      lane->thread_count = i;
      lane_shutdown(lane);
      return false;
    }
    lane->thread_count = i + 1;
  }
  return true;
}

static bool lane_enqueue_job(WorkerLane *lane, WorkerJob *job) {
  if (!lane->mutex) {
    worker_job_free(job);
    return false;
  }
  SDL_LockMutex(lane->mutex);
  if (!lane->running) {
    SDL_UnlockMutex(lane->mutex);
    worker_job_free(job);
    return false;
  }
  if (lane->job_count == lane->job_cap) {
    if (!lane_grow_jobs_locked(lane)) {
      SDL_UnlockMutex(lane->mutex);
      worker_job_free(job);
      return false;
    }
  }
  size_t tail = (lane->job_head + lane->job_count) % lane->job_cap;
  lane->jobs[tail] = *job;
  lane->job_count++;
  lane->in_flight++;
  SDL_SignalCondition(lane->cond);
  SDL_UnlockMutex(lane->mutex);
  return true;
}

static void lane_cancel(WorkerLane *lane, uint32_t request_id) {
  if (!lane->mutex) return;
  SDL_LockMutex(lane->mutex);

  /* 1. Cancel any queued jobs matching request_id without shifting unrelated entries out of order */
  if (lane->job_count > 0) {
    size_t write_idx = 0;
    size_t removed = 0;
    for (size_t i = 0; i < lane->job_count; i++) {
      WorkerJob *cur = &lane->jobs[(lane->job_head + i) % lane->job_cap];
      if (cur->request_id == request_id) {
        worker_job_free(cur);
        removed++;
      } else {
        if (write_idx != i) {
          lane->jobs[(lane->job_head + write_idx) % lane->job_cap] = *cur;
        }
        write_idx++;
      }
    }
    lane->job_count -= removed;
    lane->in_flight -= (int)removed;
  }

  /* 2. Signal any currently executing worker running request_id to abort */
  for (int i = 0; i < lane->thread_count; i++) {
    if (lane->active[i].in_use && lane->active[i].request_id == request_id) {
      SDL_SetAtomicInt(&lane->active[i].cancelled, 1);
    }
  }

  /* 3. Remove any unpolled completions matching request_id */
  if (lane->done_count > 0) {
    size_t write_idx = 0;
    size_t removed = 0;
    for (size_t i = 0; i < lane->done_count; i++) {
      WorkerCompletion *cur = &lane->done[(lane->done_head + i) % lane->done_cap];
      if (cur->request_id == request_id) {
        worker_completion_free(cur);
        removed++;
      } else {
        if (write_idx != i) {
          lane->done[(lane->done_head + write_idx) % lane->done_cap] = *cur;
        }
        write_idx++;
      }
    }
    lane->done_count -= removed;
    if (removed > 0 && lane->done_not_full) {
      SDL_BroadcastCondition(lane->done_not_full);
    }
  }

  SDL_UnlockMutex(lane->mutex);
}

static bool lane_has_pending(WorkerLane *lane) {
  if (!lane->mutex) return false;
  SDL_LockMutex(lane->mutex);
  bool pending = lane->in_flight > 0 || lane->done_count > 0;
  SDL_UnlockMutex(lane->mutex);
  return pending;
}

static bool lane_pop_completion(WorkerLane *lane, WorkerCompletion *out) {
  if (!lane->mutex || !out) return false;
  SDL_LockMutex(lane->mutex);
  if (lane->done_count == 0) {
    SDL_UnlockMutex(lane->mutex);
    return false;
  }
  *out = lane->done[lane->done_head];
  lane->done_head = (lane->done_head + 1) % lane->done_cap;
  lane->done_count--;
  if (lane->done_not_full) {
    SDL_SignalCondition(lane->done_not_full);
  }
  SDL_UnlockMutex(lane->mutex);
  return true;
}

bool worker_io_init(void) {
  if (g_initialized) return true;

#if PARTS_AND_PATTERNS_HAS_CURL
  if (curl_global_init(CURL_GLOBAL_DEFAULT) == CURLE_OK) {
    g_curl_ready = true;
  } else {
    g_curl_ready = false;
  }
#else
  g_curl_ready = dyn_curl_load();
#endif

  if (!lane_init(&g_fs_lane, g_fs_args, FS_WORKER_THREADS, "pp-fs-io")) {
#if PARTS_AND_PATTERNS_HAS_CURL
    if (g_curl_ready) curl_global_cleanup();
#else
    dyn_curl_unload();
#endif
    g_curl_ready = false;
    return false;
  }

  if (!lane_init(&g_http_lane, g_http_args, HTTP_WORKER_THREADS, "pp-http-io")) {
    lane_shutdown(&g_fs_lane);
#if PARTS_AND_PATTERNS_HAS_CURL
    if (g_curl_ready) curl_global_cleanup();
#else
    dyn_curl_unload();
#endif
    g_curl_ready = false;
    return false;
  }

  g_initialized = true;
  return true;
}

void worker_io_shutdown(void) {
  if (!g_initialized) return;
  lane_shutdown(&g_http_lane);
  lane_shutdown(&g_fs_lane);

#if PARTS_AND_PATTERNS_HAS_CURL
  if (g_curl_ready) curl_global_cleanup();
#else
  dyn_curl_unload();
#endif
  g_curl_ready = false;
  g_initialized = false;
}

bool worker_io_has_http(void) {
  if (g_initialized) return g_curl_ready;
#if PARTS_AND_PATTERNS_HAS_CURL
  return true;
#else
  bool ok = dyn_curl_load();
  if (ok) dyn_curl_unload();
  return ok;
#endif
}

bool worker_io_enqueue_fs_read(uint32_t request_id, const char *full_path) {
  if (!g_initialized || !full_path || full_path[0] == '\0') return false;
  WorkerJob job;
  memset(&job, 0, sizeof(job));
  job.kind = WORKER_TASK_FS_READ;
  job.request_id = request_id;
  job.target = pp_strdup_n(full_path, strlen(full_path));
  if (!job.target) return false;
  return lane_enqueue_job(&g_fs_lane, &job);
}

bool worker_io_enqueue_http(uint32_t request_id, const char *method, const char *url) {
  WorkerHttpRequestParams params;
  memset(&params, 0, sizeof(params));
  params.method = method ? method : "GET";
  params.url = url;
  return worker_io_enqueue_http_ex(request_id, &params);
}

bool worker_io_enqueue_http_ex(uint32_t request_id, const WorkerHttpRequestParams *params) {
  if (!g_initialized || !params || !params->url || params->url[0] == '\0') return false;
  const char *method = (params->method && params->method[0] != '\0') ? params->method : "GET";
  if (strlen(method) >= sizeof(((WorkerJob *)0)->method) || has_header_crlf(method)) {
    return false;
  }
  if (has_header_crlf(params->url)) return false;

  WorkerJob job;
  memset(&job, 0, sizeof(job));
  job.kind = WORKER_TASK_HTTP_REQ;
  job.request_id = request_id;
  snprintf(job.method, sizeof(job.method), "%s", method);
  job.target = pp_strdup_n(params->url, strlen(params->url));
  if (!job.target) return false;

  job.connect_timeout_ms = params->connect_timeout_ms;
  job.timeout_ms = params->timeout_ms;
  job.max_response_bytes = params->max_response_bytes;
  job.has_body = params->has_body;

  if (params->has_body && params->body_len > 0) {
    if (!params->body) {
      worker_job_free(&job);
      return false;
    }
    job.body = (uint8_t *)malloc(params->body_len);
    if (!job.body) {
      worker_job_free(&job);
      return false;
    }
    memcpy(job.body, params->body, params->body_len);
    job.body_len = params->body_len;
  }

  if (params->header_count > 0) {
    if (!params->headers || params->header_count > MAX_RESPONSE_HEADERS) {
      worker_job_free(&job);
      return false;
    }
    job.headers = (WorkerHttpHeader *)calloc(params->header_count, sizeof(WorkerHttpHeader));
    if (!job.headers) {
      worker_job_free(&job);
      return false;
    }
    for (size_t i = 0; i < params->header_count; i++) {
      const char *k = params->headers[i].name;
      const char *v = params->headers[i].value ? params->headers[i].value : "";
      if (!k || k[0] == '\0' || has_header_crlf(k) || has_header_crlf(v)) {
        job.header_count = i;
        worker_job_free(&job);
        return false;
      }
      job.headers[i].name = pp_strdup_n(k, strlen(k));
      job.headers[i].value = pp_strdup_n(v, strlen(v));
      if (!job.headers[i].name || !job.headers[i].value) {
        job.header_count = i + 1;
        worker_job_free(&job);
        return false;
      }
    }
    job.header_count = params->header_count;
  }

  return lane_enqueue_job(&g_http_lane, &job);
}

void worker_io_cancel(uint32_t request_id) {
  if (!g_initialized) return;
  lane_cancel(&g_http_lane, request_id);
  lane_cancel(&g_fs_lane, request_id);
}

bool worker_io_has_pending_fs(void) {
  if (!g_initialized) return false;
  return lane_has_pending(&g_fs_lane);
}

bool worker_io_has_pending_http(void) {
  if (!g_initialized) return false;
  return lane_has_pending(&g_http_lane);
}

bool worker_io_has_pending(void) {
  return worker_io_has_pending_fs() || worker_io_has_pending_http();
}

bool worker_io_pop_fs_completion(WorkerCompletion *out) {
  if (!g_initialized) return false;
  return lane_pop_completion(&g_fs_lane, out);
}

bool worker_io_pop_http_completion(WorkerCompletion *out) {
  if (!g_initialized) return false;
  return lane_pop_completion(&g_http_lane, out);
}

bool worker_io_pop_completion(WorkerCompletion *out) {
  if (worker_io_pop_fs_completion(out)) return true;
  return worker_io_pop_http_completion(out);
}

void worker_completion_free(WorkerCompletion *c) {
  if (!c) return;
  if (c->data) {
    free(c->data);
    c->data = NULL;
    c->data_len = 0;
  }
  if (c->headers) {
    free_headers(c->headers, c->header_count);
    c->headers = NULL;
    c->header_count = 0;
  }
}
