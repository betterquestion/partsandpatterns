#include "parts_and_patterns_worker_io.h"

#include <SDL3/SDL.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if PARTS_AND_PATTERNS_HAS_CURL
#include <curl/curl.h>
#endif

#define QUEUE_CAP 256

typedef struct WorkerJob {
  WorkerTaskKind kind;
  uint32_t request_id;
  char method[16];
  char target[1024];
} WorkerJob;

static SDL_Thread *g_thread = NULL;
static SDL_Mutex *g_mutex = NULL;
static SDL_Condition *g_cond = NULL;
static bool g_running = false;
static int g_in_flight = 0;

static WorkerJob g_jobs[QUEUE_CAP];
static int g_job_head = 0;
static int g_job_tail = 0;
static int g_job_count = 0;

static WorkerCompletion g_done[QUEUE_CAP];
static int g_done_head = 0;
static int g_done_tail = 0;
static int g_done_count = 0;

static uint32_t g_cancelled[QUEUE_CAP];
static int g_cancelled_count = 0;

static bool is_cancelled_locked(uint32_t id) {
  for (int i = 0; i < g_cancelled_count; i++) {
    if (g_cancelled[i] == id) return true;
  }
  return false;
}

#if PARTS_AND_PATTERNS_HAS_CURL
typedef struct CurlBuf {
  uint8_t *data;
  size_t len;
} CurlBuf;

static size_t curl_write_cb(void *ptr, size_t size, size_t nmemb, void *userdata) {
  size_t total = size * nmemb;
  CurlBuf *buf = (CurlBuf *)userdata;
  uint8_t *next = (uint8_t *)realloc(buf->data, buf->len + total + 1);
  if (!next) return 0;
  memcpy(next + buf->len, ptr, total);
  buf->len += total;
  next[buf->len] = '\0';
  buf->data = next;
  return total;
}
#endif

static void execute_job(const WorkerJob *job, WorkerCompletion *out) {
  memset(out, 0, sizeof(*out));
  out->kind = job->kind;
  out->request_id = job->request_id;

  if (job->kind == WORKER_TASK_FS_READ) {
    FILE *f = fopen(job->target, "rb");
    if (!f) {
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "File not found: %s", job->target);
      return;
    }
    if (fseek(f, 0, SEEK_END) != 0) {
      fclose(f);
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "Failed to seek file");
      return;
    }
    long sz = ftell(f);
    if (sz < 0) {
      fclose(f);
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "Failed to determine file size");
      return;
    }
    rewind(f);
    uint8_t *buf = (uint8_t *)malloc((size_t)sz + 1);
    if (!buf) {
      fclose(f);
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "Out of memory");
      return;
    }
    size_t n = fread(buf, 1, (size_t)sz, f);
    fclose(f);
    buf[n] = '\0';
    out->ok = true;
    out->data = buf;
    out->data_len = n;
    return;
  }

  if (job->kind == WORKER_TASK_HTTP_REQ) {
#if PARTS_AND_PATTERNS_HAS_CURL
    CURL *curl = curl_easy_init();
    if (!curl) {
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "Failed to initialize libcurl");
      return;
    }
    CurlBuf cbuf = { NULL, 0 };
    curl_easy_setopt(curl, CURLOPT_URL, job->target);
    curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, job->method);
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curl_write_cb);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &cbuf);
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
    CURLcode res = curl_easy_perform(curl);
    long status = 0;
    curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
    curl_easy_cleanup(curl);

    if (res != CURLE_OK) {
      free(cbuf.data);
      out->ok = false;
      snprintf(out->error, sizeof(out->error), "HTTP error: %s", curl_easy_strerror(res));
      return;
    }
    out->ok = true;
    out->http_status = (int)status;
    out->data = cbuf.data;
    out->data_len = cbuf.len;
#else
    out->ok = false;
    snprintf(out->error, sizeof(out->error), "Native HTTP backend not compiled (libcurl not found)");
#endif
  }
}

static int SDLCALL worker_main(void *userdata) {
  (void)userdata;
  for (;;) {
    SDL_LockMutex(g_mutex);
    while (g_running && g_job_count == 0) {
      SDL_WaitCondition(g_cond, g_mutex);
    }
    if (!g_running && g_job_count == 0) {
      SDL_UnlockMutex(g_mutex);
      break;
    }

    WorkerJob job = g_jobs[g_job_head];
    g_job_head = (g_job_head + 1) % QUEUE_CAP;
    g_job_count--;
    bool cancelled = is_cancelled_locked(job.request_id);
    SDL_UnlockMutex(g_mutex);

    if (!cancelled) {
      WorkerCompletion comp;
      execute_job(&job, &comp);

      SDL_LockMutex(g_mutex);
      if (!is_cancelled_locked(job.request_id) && g_done_count < QUEUE_CAP) {
        g_done[g_done_tail] = comp;
        g_done_tail = (g_done_tail + 1) % QUEUE_CAP;
        g_done_count++;
      } else {
        worker_completion_free(&comp);
      }
      g_in_flight--;
      SDL_UnlockMutex(g_mutex);
    } else {
      SDL_LockMutex(g_mutex);
      g_in_flight--;
      SDL_UnlockMutex(g_mutex);
    }
  }
  return 0;
}

bool worker_io_init(void) {
  if (g_running) return true;
#if PARTS_AND_PATTERNS_HAS_CURL
  curl_global_init(CURL_GLOBAL_DEFAULT);
#endif
  g_mutex = SDL_CreateMutex();
  g_cond = SDL_CreateCondition();
  if (!g_mutex || !g_cond) return false;
  g_running = true;
  g_in_flight = 0;
  g_thread = SDL_CreateThread(worker_main, "partsandpatterns-io", NULL);
  return g_thread != NULL;
}

void worker_io_shutdown(void) {
  if (!g_running) return;
  SDL_LockMutex(g_mutex);
  g_running = false;
  SDL_BroadcastCondition(g_cond);
  SDL_UnlockMutex(g_mutex);

  if (g_thread) {
    SDL_WaitThread(g_thread, NULL);
    g_thread = NULL;
  }

  while (g_done_count > 0) {
    WorkerCompletion c = g_done[g_done_head];
    g_done_head = (g_done_head + 1) % QUEUE_CAP;
    g_done_count--;
    worker_completion_free(&c);
  }
  g_job_head = g_job_tail = g_job_count = 0;
  g_done_head = g_done_tail = g_done_count = 0;
  g_cancelled_count = 0;

  SDL_DestroyCondition(g_cond);
  SDL_DestroyMutex(g_mutex);
  g_cond = NULL;
  g_mutex = NULL;
#if PARTS_AND_PATTERNS_HAS_CURL
  curl_global_cleanup();
#endif
}

bool worker_io_enqueue_fs_read(uint32_t request_id, const char *full_path) {
  SDL_LockMutex(g_mutex);
  if (g_job_count >= QUEUE_CAP) {
    SDL_UnlockMutex(g_mutex);
    return false;
  }
  WorkerJob *job = &g_jobs[g_job_tail];
  job->kind = WORKER_TASK_FS_READ;
  job->request_id = request_id;
  job->method[0] = '\0';
  snprintf(job->target, sizeof(job->target), "%s", full_path);
  g_job_tail = (g_job_tail + 1) % QUEUE_CAP;
  g_job_count++;
  g_in_flight++;
  SDL_SignalCondition(g_cond);
  SDL_UnlockMutex(g_mutex);
  return true;
}

bool worker_io_enqueue_http(uint32_t request_id, const char *method, const char *url) {
  SDL_LockMutex(g_mutex);
  if (g_job_count >= QUEUE_CAP) {
    SDL_UnlockMutex(g_mutex);
    return false;
  }
  WorkerJob *job = &g_jobs[g_job_tail];
  job->kind = WORKER_TASK_HTTP_REQ;
  job->request_id = request_id;
  snprintf(job->method, sizeof(job->method), "%s", method ? method : "GET");
  snprintf(job->target, sizeof(job->target), "%s", url);
  g_job_tail = (g_job_tail + 1) % QUEUE_CAP;
  g_job_count++;
  g_in_flight++;
  SDL_SignalCondition(g_cond);
  SDL_UnlockMutex(g_mutex);
  return true;
}

void worker_io_cancel(uint32_t request_id) {
  SDL_LockMutex(g_mutex);
  if (g_cancelled_count < QUEUE_CAP) {
    g_cancelled[g_cancelled_count++] = request_id;
  }
  SDL_UnlockMutex(g_mutex);
}

bool worker_io_has_pending(void) {
  SDL_LockMutex(g_mutex);
  bool pending = g_in_flight > 0 || g_done_count > 0;
  SDL_UnlockMutex(g_mutex);
  return pending;
}

bool worker_io_pop_completion(WorkerCompletion *out) {
  SDL_LockMutex(g_mutex);
  if (g_done_count == 0) {
    SDL_UnlockMutex(g_mutex);
    return false;
  }
  *out = g_done[g_done_head];
  g_done_head = (g_done_head + 1) % QUEUE_CAP;
  g_done_count--;
  SDL_UnlockMutex(g_mutex);
  return true;
}

void worker_completion_free(WorkerCompletion *c) {
  if (c->data) {
    free(c->data);
    c->data = NULL;
    c->data_len = 0;
  }
}
