/* A game-written filter: hexes within max_distance steps of a center, in axial coordinates. */
#include <partsandpatterns.h>

PNP_EXPORT uint32_t within_hex_distance(
  PnpMutableUint32View selected,
  uint32_t count,
  PnpInt32Column q,
  PnpInt32Column r,
  int32_t center_q,
  int32_t center_r,
  int32_t max_distance
) {
  if (count > selected.length) {
    count = selected.length;
  }
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected.data[i];
    if (row >= q.length || row >= r.length) {
      continue;
    }
    const int64_t dq = (int64_t)q.data[row * q.stride] - center_q;
    const int64_t dr = (int64_t)r.data[row * r.stride] - center_r;
    const int64_t ds = -dq - dr;
    const int64_t distance = ((dq < 0 ? -dq : dq) + (dr < 0 ? -dr : dr) + (ds < 0 ? -ds : ds)) / 2;
    if (distance <= max_distance) {
      selected.data[kept++] = row;
    }
  }
  return kept;
}
