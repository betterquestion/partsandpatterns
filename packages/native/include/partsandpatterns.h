#ifndef PARTSANDPATTERNS_H
#define PARTSANDPATTERNS_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
#define PNP_EXTERN_C extern "C"
#else
#define PNP_EXTERN_C
#endif

#if defined(_WIN32) && defined(PNP_BUILD_SHARED)
#define PNP_VISIBILITY __declspec(dllexport)
#elif (defined(__GNUC__) || defined(__clang__)) && defined(PNP_BUILD_SHARED)
#define PNP_VISIBILITY __attribute__((visibility("default")))
#else
#define PNP_VISIBILITY
#endif

#define PNP_EXPORT PNP_EXTERN_C PNP_VISIBILITY

#ifdef __cplusplus
extern "C" {
#endif

typedef struct PnpFloat32View {
  const float *data;
  uint32_t length;
} PnpFloat32View;

typedef struct PnpMutableFloat32View {
  float *data;
  uint32_t length;
} PnpMutableFloat32View;

typedef struct PnpFloat64View {
  const double *data;
  uint32_t length;
} PnpFloat64View;

typedef struct PnpMutableFloat64View {
  double *data;
  uint32_t length;
} PnpMutableFloat64View;

typedef struct PnpInt8View {
  const int8_t *data;
  uint32_t length;
} PnpInt8View;

typedef struct PnpMutableInt8View {
  int8_t *data;
  uint32_t length;
} PnpMutableInt8View;

typedef struct PnpUint8View {
  const uint8_t *data;
  uint32_t length;
} PnpUint8View;

typedef struct PnpMutableUint8View {
  uint8_t *data;
  uint32_t length;
} PnpMutableUint8View;

typedef struct PnpInt16View {
  const int16_t *data;
  uint32_t length;
} PnpInt16View;

typedef struct PnpMutableInt16View {
  int16_t *data;
  uint32_t length;
} PnpMutableInt16View;

typedef struct PnpUint16View {
  const uint16_t *data;
  uint32_t length;
} PnpUint16View;

typedef struct PnpMutableUint16View {
  uint16_t *data;
  uint32_t length;
} PnpMutableUint16View;

typedef struct PnpInt32View {
  const int32_t *data;
  uint32_t length;
} PnpInt32View;

typedef struct PnpMutableInt32View {
  int32_t *data;
  uint32_t length;
} PnpMutableInt32View;

typedef struct PnpUint32View {
  const uint32_t *data;
  uint32_t length;
} PnpUint32View;

typedef struct PnpMutableUint32View {
  uint32_t *data;
  uint32_t length;
} PnpMutableUint32View;

typedef struct PnpInt64View {
  const int64_t *data;
  uint32_t length;
} PnpInt64View;

typedef struct PnpMutableInt64View {
  int64_t *data;
  uint32_t length;
} PnpMutableInt64View;

typedef struct PnpUint64View {
  const uint64_t *data;
  uint32_t length;
} PnpUint64View;

typedef struct PnpMutableUint64View {
  uint64_t *data;
  uint32_t length;
} PnpMutableUint64View;

/*
 * Read-only columns that may be interleaved with others, for column filter kernels. length
 * counts rows, and row i is data[i * stride].
 */
typedef struct PnpFloat32Column {
  const float *data;
  uint32_t length;
  uint32_t stride;
} PnpFloat32Column;

typedef struct PnpFloat64Column {
  const double *data;
  uint32_t length;
  uint32_t stride;
} PnpFloat64Column;

typedef struct PnpInt32Column {
  const int32_t *data;
  uint32_t length;
  uint32_t stride;
} PnpInt32Column;

typedef struct PnpUint32Column {
  const uint32_t *data;
  uint32_t length;
  uint32_t stride;
} PnpUint32Column;

#ifdef __cplusplus
}
#endif

#endif /* PARTSANDPATTERNS_H */
