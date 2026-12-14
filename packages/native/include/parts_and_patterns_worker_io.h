#ifndef PARTS_AND_PATTERNS_WORKER_IO_H
#define PARTS_AND_PATTERNS_WORKER_IO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum WorkerTaskKind {
  WORKER_TASK_FS_READ = 1,
  WORKER_TASK_HTTP_REQ = 2
} WorkerTaskKind;

typedef struct WorkerHttpHeader {
  char *name;
  char *value;
} WorkerHttpHeader;

typedef struct WorkerHttpRequestParams {
  const char *method;
  const char *url;
  const WorkerHttpHeader *headers;
  size_t header_count;
  const uint8_t *body;
  size_t body_len;
  bool has_body;
  uint32_t connect_timeout_ms;
  uint32_t timeout_ms;
  size_t max_response_bytes;
} WorkerHttpRequestParams;

typedef struct WorkerCompletion {
  WorkerTaskKind kind;
  uint32_t request_id;
  bool ok;
  int http_status;
  char http_status_text[128];
  WorkerHttpHeader *headers;
  size_t header_count;
  uint8_t *data;
  size_t data_len;
  char error[256];
} WorkerCompletion;

bool worker_io_init(void);
void worker_io_shutdown(void);
bool worker_io_has_http(void);

bool worker_io_enqueue_fs_read(uint32_t request_id, const char *root, const char *relative);
bool worker_io_enqueue_http(uint32_t request_id, const char *method, const char *url);
bool worker_io_enqueue_http_ex(uint32_t request_id, const WorkerHttpRequestParams *params);
void worker_io_cancel(uint32_t request_id);

bool worker_io_has_pending_fs(void);
bool worker_io_has_pending_http(void);
bool worker_io_has_pending(void);

bool worker_io_pop_fs_completion(WorkerCompletion *out);
bool worker_io_pop_http_completion(WorkerCompletion *out);
bool worker_io_pop_completion(WorkerCompletion *out);
void worker_completion_free(WorkerCompletion *c);

#endif /* PARTS_AND_PATTERNS_WORKER_IO_H */
