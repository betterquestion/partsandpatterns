#include "partsandpatterns_c_abi.h"

#if defined(__GNUC__) || defined(__clang__)
__attribute__((weak))
#endif
const PnpExportDesc *pnp_get_static_exports(uint32_t *out_count) {
  if (out_count) {
    *out_count = 0u;
  }
  return NULL;
}
