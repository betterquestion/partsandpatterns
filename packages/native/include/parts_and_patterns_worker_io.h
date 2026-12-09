#ifndef PARTS_AND_PATTERNS_WORKER_IO_H
#define PARTS_AND_PATTERNS_WORKER_IO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum WorkerTaskKind {
  WORKER_TASK_FS_READ = 1,
  WORKER_TASK_HTTP_REQ = 2
} WorkerTaskKind;

typedef struct WorkerCompletion {
  WorkerTaskKind kind;
  uint32_t request_id;
  bool ok;
  int http_status;
  uint8_t *data;
  size_t data_len;
  char error[256];
} WorkerCompletion;

bool worker_io_init(void);
void worker_io_shutdown(void);

bool worker_io_enqueue_fs_read(uint32_t request_id, const char *full_path);
bool worker_io_enqueue_http(uint32_t request_id, const char *method, const char *url);
void worker_io_cancel(uint32_t request_id);

bool worker_io_has_pending(void);
bool worker_io_pop_completion(WorkerCompletion *out);
void worker_completion_free(WorkerCompletion *c);

#endif /* PARTS_AND_PATTERNS_WORKER_IO_H */
