#ifndef PARTSANDPATTERNS_C_ABI_H
#define PARTSANDPATTERNS_C_ABI_H

#include "partsandpatterns.h"

#ifdef __cplusplus
extern "C" {
#endif

#define PNP_C_ABI_VERSION 1u

typedef enum PnpValueKind {
  PNP_TYPE_VOID = 0,
  PNP_TYPE_BOOL = 1,
  PNP_TYPE_F32 = 2,
  PNP_TYPE_F64 = 3,
  PNP_TYPE_I8 = 4,
  PNP_TYPE_U8 = 5,
  PNP_TYPE_I16 = 6,
  PNP_TYPE_U16 = 7,
  PNP_TYPE_I32 = 8,
  PNP_TYPE_U32 = 9,
  PNP_TYPE_I64 = 10,
  PNP_TYPE_U64 = 11,
  PNP_TYPE_F32_VIEW = 12,
  PNP_TYPE_F64_VIEW = 13,
  PNP_TYPE_I8_VIEW = 14,
  PNP_TYPE_U8_VIEW = 15,
  PNP_TYPE_I16_VIEW = 16,
  PNP_TYPE_U16_VIEW = 17,
  PNP_TYPE_I32_VIEW = 18,
  PNP_TYPE_U32_VIEW = 19,
  PNP_TYPE_I64_VIEW = 20,
  PNP_TYPE_U64_VIEW = 21,
  PNP_TYPE_MUT_F32_VIEW = 22,
  PNP_TYPE_MUT_F64_VIEW = 23,
  PNP_TYPE_MUT_I8_VIEW = 24,
  PNP_TYPE_MUT_U8_VIEW = 25,
  PNP_TYPE_MUT_I16_VIEW = 26,
  PNP_TYPE_MUT_U16_VIEW = 27,
  PNP_TYPE_MUT_I32_VIEW = 28,
  PNP_TYPE_MUT_U32_VIEW = 29,
  PNP_TYPE_MUT_I64_VIEW = 30,
  PNP_TYPE_MUT_U64_VIEW = 31,
  PNP_TYPE_F32_COLUMN = 32,
  PNP_TYPE_F64_COLUMN = 33,
  PNP_TYPE_I32_COLUMN = 34,
  PNP_TYPE_U32_COLUMN = 35
} PnpValueKind;

typedef struct PnpRawView {
  void *data;
  uint32_t length;
} PnpRawView;

typedef struct PnpRawColumn {
  const void *data;
  uint32_t length;
  uint32_t stride;
} PnpRawColumn;

typedef union PnpArg {
  bool b;
  float f32;
  double f64;
  int32_t i32;
  uint32_t u32;
  int64_t i64;
  uint64_t u64;
  PnpRawView view;
  PnpRawColumn column;
} PnpArg;

typedef void (*PnpThunkFn)(const PnpArg *args, PnpArg *ret);

typedef struct PnpExportDesc {
  const char *module_id;
  const char *name;
  uint32_t param_count;
  const uint8_t *param_types;
  uint8_t return_type;
  PnpThunkFn thunk;
} PnpExportDesc;

const PnpExportDesc *pnp_get_static_exports(uint32_t *out_count);

typedef const PnpExportDesc *(*PnpGetExportsFn)(uint32_t *out_count);

#ifdef __cplusplus
}
#endif

#endif /* PARTSANDPATTERNS_C_ABI_H */
