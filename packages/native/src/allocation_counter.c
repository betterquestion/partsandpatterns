// Opt-in allocation counting for --count-allocations. A counting host gives QuickJS the functions
// below; otherwise the runtime is created by JS_NewRuntime and nothing here runs.
#include "host_internal.h"

#if defined(__APPLE__)
#include <malloc/malloc.h>
#elif defined(_WIN32)
#include <malloc.h>
#elif defined(__FreeBSD__)
#include <malloc_np.h>
#elif defined(__linux__) || defined(__CYGWIN__)
#include <malloc.h>
#endif

typedef struct AllocationCounter {
  uint64_t count;
  uint64_t bytes;
} AllocationCounter;

// One runtime exists per process, and only its thread allocates through it.
static AllocationCounter g_allocations;

// Each block starts with a header holding its requested size, so that realloc growth does not depend
// on how much slack the C library happened to give it. The header keeps malloc's alignment.
#define HEADER_SIZE 16

static size_t block_usable_size(const void *block) {
#if defined(__APPLE__)
  return malloc_size(block);
#elif defined(_WIN32)
  return _msize((void *)block);
#elif defined(__linux__) || defined(__CYGWIN__) || defined(__FreeBSD__)
  return malloc_usable_size((void *)block);
#else
  (void)block;
  return 0;
#endif
}

// QuickJS counts this against its memory limit and grows buffers into the slack it reports.
static size_t counting_usable_size(const void *ptr) {
  size_t size = block_usable_size((const char *)ptr - HEADER_SIZE);
  return size > HEADER_SIZE ? size - HEADER_SIZE : 0;
}

static void count_allocation(void *opaque, size_t bytes) {
  AllocationCounter *counter = opaque;
  counter->count++;
  counter->bytes += bytes;
}

static void *start_block(void *block, size_t size) {
  if (!block) return NULL;
  *(size_t *)block = size;
  return (char *)block + HEADER_SIZE;
}

static void *counting_calloc(void *opaque, size_t count, size_t size) {
  if (size && count > (SIZE_MAX - HEADER_SIZE) / size) return NULL;
  size_t total = count * size;
  void *ptr = start_block(calloc(1, total + HEADER_SIZE), total);
  if (ptr) count_allocation(opaque, total);
  return ptr;
}

static void *counting_malloc(void *opaque, size_t size) {
  if (size > SIZE_MAX - HEADER_SIZE) return NULL;
  void *ptr = start_block(malloc(size + HEADER_SIZE), size);
  if (ptr) count_allocation(opaque, size);
  return ptr;
}

static void counting_free(void *opaque, void *ptr) {
  (void)opaque;
  if (ptr) free((char *)ptr - HEADER_SIZE);
}

// QuickJS turns a null pointer into malloc and a zero size into free before calling this.
static void *counting_realloc(void *opaque, void *ptr, size_t size) {
  if (size > SIZE_MAX - HEADER_SIZE) return NULL;
  char *block = (char *)ptr - HEADER_SIZE;
  size_t old_size = *(size_t *)block;
  void *next = start_block(realloc(block, size + HEADER_SIZE), size);
  if (next && size > old_size) count_allocation(opaque, size - old_size);
  return next;
}

static const JSMallocFunctions counting_functions = {
  counting_calloc,
  counting_malloc,
  counting_free,
  counting_realloc,
  counting_usable_size
};

JSRuntime *create_js_runtime(void) {
  if (!g_host.count_allocations) return JS_NewRuntime();
  return JS_NewRuntime2(&counting_functions, &g_allocations);
}

// Writes into a caller-owned array so that reading the counter allocates nothing.
static JSValue js_read_allocations(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  AllocationCounter now = g_allocations;
  if (argc < 1 || JS_GetTypedArrayType(argv[0]) != JS_TYPED_ARRAY_FLOAT64) {
    return JS_ThrowTypeError(ctx, "readAllocations requires a Float64Array");
  }
  size_t byte_offset = 0, byte_len = 0, bpe = 0;
  JSValue ab = JS_GetTypedArrayBuffer(ctx, argv[0], &byte_offset, &byte_len, &bpe);
  if (JS_IsException(ab)) return JS_EXCEPTION;
  size_t ab_size = 0;
  uint8_t *raw = JS_GetArrayBuffer(ctx, &ab_size, ab);
  JS_FreeValue(ctx, ab);
  if (!raw) return JS_EXCEPTION;
  if (byte_len < 2 * sizeof(double) || byte_offset > ab_size || byte_len > ab_size - byte_offset) {
    return JS_ThrowRangeError(ctx, "readAllocations requires room for two values");
  }
  double *out = (double *)(raw + byte_offset);
  out[0] = (double)now.count;
  out[1] = (double)now.bytes;
  return JS_UNDEFINED;
}

void install_allocation_bindings(JSContext *ctx, JSValue host_obj) {
  if (!g_host.count_allocations) return;
  JS_SetPropertyStr(ctx, host_obj, "readAllocations", JS_NewCFunction(ctx, js_read_allocations, "readAllocations", 1));
}
