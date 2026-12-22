#include "host_internal.h"
#include <math.h>
#include <stdint.h>

static void *grow_sort_buf(void *ptr, size_t *cap, size_t needed, size_t elem_size) {
  if (needed <= *cap) return ptr;
  if (needed > SIZE_MAX / elem_size) return NULL;
  size_t next_cap = *cap ? *cap : 64;
  while (next_cap < needed) {
    if (next_cap > SIZE_MAX / 2) {
      next_cap = needed;
      break;
    }
    next_cap *= 2;
  }
  if (next_cap > SIZE_MAX / elem_size) next_cap = needed;
  void *next = realloc(ptr, next_cap * elem_size);
  if (!next) return NULL;
  *cap = next_cap;
  return next;
}

// Compact surviving row indices and per-camera visibility masks. The caller
// retains offscreen casters for the shadow pass and resolves managed materials.
static JSValue extract_meshes(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 8) return JS_ThrowTypeError(ctx, "Expected mesh columns, bounds and camera data");
  uint32_t count;
  if (JS_ToUint32(ctx, &count, argv[0])) return JS_EXCEPTION;
  const bool casters = JS_ToBool(ctx, argv[1]) > 0;
  JSValue refs[6], result = JS_EXCEPTION;
  size_t n[6], held = 0;
  const void *data[6];
  for (; held < 6; ++held) {
    JSValueConst arg = argv[2 + held];
    if (held < 3) data[held] = get_f32_view(ctx, arg, &refs[held], &n[held]);
    else if (held == 3) data[held] = get_u8_view(ctx, arg, &refs[held], &n[held]);
    else data[held] = get_u32_view(ctx, arg, &refs[held], &n[held]);
    if (!data[held]) goto done;
  }
  if (count > n[0]/16 || count > n[1]/4 || n[2] % 24 || n[2]/24 > 32 ||
      count > n[3] || count > n[4]/2 || n[5] != n[2]/24) {
    result = JS_ThrowRangeError(ctx, "Invalid mesh extraction column lengths");
    goto done;
  }
  const float *matrices = data[0], *planes = data[2];
  float *bounds = (float *)data[1];
  const uint8_t *visible = data[3];
  uint32_t *rows = (uint32_t *)data[4];
  const uint32_t *camera_layers = data[5];
  uint32_t written = 0;
  for (size_t row = 0; row < count; ++row) {
    float *b = bounds + row * 4;
    if (!visible[row] || b[3] < 0) continue;
    const float *m = matrices + row * 16;
    const double x = b[0], y = b[1], z = b[2];
    double center[3], largest = 0;
    for (int i = 0; i < 3; ++i) {
      center[i] = x*m[i] + y*m[i+4] + z*m[i+8] + m[i+12];
      const float *axis = m + i*4;
      double scale = (double)axis[0]*axis[0] + (double)axis[1]*axis[1] + (double)axis[2]*axis[2];
      if (scale > largest) largest = scale;
    }
    const double radius = b[3] * sqrt(largest);
    uint32_t mask = 0;
    const uint32_t layers = rows[2*row];
    for (size_t camera = 0; camera < n[5]; ++camera) {
      if (!(layers & camera_layers[camera])) continue;
      const float *p = planes + camera*24;
      int i = 0;
      for (; i < 6; ++i, p += 4) {
        if (center[0]*p[0] + center[1]*p[1] + center[2]*p[2] + p[3] < -radius) break;
      }
      if (i == 6) mask |= UINT32_C(1) << camera;
    }
    if (!mask && !casters && n[5]) continue;
    rows[2*written] = (uint32_t)row;
    rows[2*written+1] = mask;
    ++written;
    for (int i = 0; i < 3; ++i) b[i] = (float)center[i];
    b[3] = (float)radius;
  }
  result = JS_NewUint32(ctx, written);
done:
  while (held) JS_FreeValue(ctx, refs[--held]);
  return result;
}

// Modes are packed by the renderer: 0 inherits, 1 hides, 2 forces visible.
// The nearest explicit ancestor wins. Bound the walk even for corrupt cycles.
static JSValue propagate_visibility(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 7) return JS_ThrowTypeError(ctx, "Expected visibility columns and hierarchy");
  uint32_t offset, count, now;
  if (JS_ToUint32(ctx, &offset, argv[2]) || JS_ToUint32(ctx, &count, argv[3]) ||
      JS_ToUint32(ctx, &now, argv[6])) return JS_EXCEPTION;
  JSValue refs[4], result = JS_EXCEPTION;
  const void *data[4];
  size_t sizes[4], held = 0;
  for (; held < 4; ++held) {
    JSValueConst arg = argv[held < 2 ? held : held + 2];
    if (held % 2) data[held] = get_u32_view(ctx, arg, &refs[held], &sizes[held]);
    else data[held] = get_u8_view(ctx, arg, &refs[held], &sizes[held]);
    if (!data[held]) goto done;
  }
  if (sizes[0] != sizes[1] || offset > sizes[0] || count > sizes[0] - offset ||
      count > sizes[2] || count > sizes[3]) {
    result = JS_ThrowRangeError(ctx, "Invalid visibility column lengths");
    goto done;
  }
  const uint8_t *modes = data[0];
  const uint32_t *parents = data[1];
  uint8_t *visible = (uint8_t *)data[2];
  uint32_t *ticks = (uint32_t *)data[3];
  for (size_t row = 0; row < count; ++row) {
    size_t index = offset + row;
    for (size_t depth = 0; !modes[index] && depth < 4096; ++depth) {
      const uint32_t parent = parents[index];
      if (parent == UINT32_MAX) break;
      if (parent >= sizes[0]) {
        result = JS_ThrowRangeError(ctx, "Invalid visibility parent");
        goto done;
      }
      index = parent;
    }
    const uint8_t value = modes[index] != 1;
    if (visible[row] != value) {
      visible[row] = value;
      ticks[row] = now;
    }
  }
  result = JS_UNDEFINED;
done:
  while (held) JS_FreeValue(ctx, refs[--held]);
  return result;
}

typedef struct SpriteSortEntry {
  float key;
  uint32_t idx;
} SpriteSortEntry;

static int compare_sprite_sort_entry(const void *a, const void *b) {
  const SpriteSortEntry *ea = (const SpriteSortEntry *)a;
  const SpriteSortEntry *eb = (const SpriteSortEntry *)b;
  if (ea->key < eb->key) return -1;
  if (ea->key > eb->key) return 1;
  const int na = isnan(ea->key);
  const int nb = isnan(eb->key);
  if (na != nb) return na ? 1 : -1;
  return (ea->idx > eb->idx) - (ea->idx < eb->idx);
}

static JSValue js_extract_sprites(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 19) return JS_ThrowTypeError(ctx, "Expected sprite extraction columns, camera and output buffers");
  uint32_t count = 0, cam_layers = 0, out_offset = 0;
  if (JS_ToUint32(ctx, &count, argv[0]) ||
      JS_ToUint32(ctx, &cam_layers, argv[13]) ||
      JS_ToUint32(ctx, &out_offset, argv[15])) {
    return JS_EXCEPTION;
  }

  JSValue refs[16];
  size_t held = 0;
  JSValue result = JS_EXCEPTION;
  for (size_t i = 0; i < 16; ++i) refs[i] = JS_UNDEFINED;

  size_t n_matrices = 0, n_visible = 0, n_textures = 0, n_colors = 0;
  size_t n_widths = 0, n_heights = 0, n_anchors = 0, n_uv_rects = 0;
  size_t n_flip_x = 0, n_flip_y = 0, n_layers = 0, n_planes = 0;
  size_t n_cam_mode = 0, n_out_floats = 0, n_out_meta = 0, n_out_keys = 0;

  const float *matrices = get_f32_view(ctx, argv[1], &refs[held++], &n_matrices);
  if (!matrices) goto done;
  const uint8_t *visible = get_u8_view(ctx, argv[2], &refs[held++], &n_visible);
  if (!visible) goto done;
  const uint32_t *textures = get_u32_view(ctx, argv[3], &refs[held++], &n_textures);
  if (!textures) goto done;
  const float *colors = get_f32_view(ctx, argv[4], &refs[held++], &n_colors);
  if (!colors) goto done;
  const float *widths = get_f32_view(ctx, argv[5], &refs[held++], &n_widths);
  if (!widths) goto done;
  const float *heights = get_f32_view(ctx, argv[6], &refs[held++], &n_heights);
  if (!heights) goto done;
  const float *anchors = get_f32_view(ctx, argv[7], &refs[held++], &n_anchors);
  if (!anchors) goto done;
  const float *uv_rects = get_f32_view(ctx, argv[8], &refs[held++], &n_uv_rects);
  if (!uv_rects) goto done;
  const uint8_t *flip_x = get_u8_view(ctx, argv[9], &refs[held++], &n_flip_x);
  if (!flip_x) goto done;
  const uint8_t *flip_y = get_u8_view(ctx, argv[10], &refs[held++], &n_flip_y);
  if (!flip_y) goto done;

  const uint32_t *layers = NULL;
  if (!JS_IsNull(argv[11]) && !JS_IsUndefined(argv[11])) {
    layers = get_u32_view(ctx, argv[11], &refs[held++], &n_layers);
    if (!layers) goto done;
  }

  const float *planes = get_f32_view(ctx, argv[12], &refs[held++], &n_planes);
  if (!planes) goto done;
  const float *cam_mode = get_f32_view(ctx, argv[14], &refs[held++], &n_cam_mode);
  if (!cam_mode) goto done;
  float *out_floats = (float *)get_f32_view(ctx, argv[16], &refs[held++], &n_out_floats);
  if (!out_floats) goto done;
  uint32_t *out_meta = (uint32_t *)get_u32_view(ctx, argv[17], &refs[held++], &n_out_meta);
  if (!out_meta) goto done;
  float *out_sort_keys = (float *)get_f32_view(ctx, argv[18], &refs[held++], &n_out_keys);
  if (!out_sort_keys) goto done;

  if (count > n_matrices / 16 || count > n_visible || count > n_textures ||
      count > n_colors / 4 || count > n_widths || count > n_heights ||
      count > n_anchors / 2 || count > n_uv_rects / 4 ||
      count > n_flip_x || count > n_flip_y ||
      (layers && count > n_layers) ||
      n_planes < 24 || n_cam_mode < 1 || (cam_mode[0] != 0.0f && n_cam_mode < 4)) {
    result = JS_ThrowRangeError(ctx, "Invalid sprite extraction column lengths");
    goto done;
  }

  size_t out_cap = n_out_floats / 24;
  if (n_out_meta / 2 < out_cap) out_cap = n_out_meta / 2;
  if (n_out_keys < out_cap) out_cap = n_out_keys;
  if ((size_t)out_offset > out_cap) {
    result = JS_ThrowRangeError(ctx, "Sprite extraction output offset exceeds buffer capacity");
    goto done;
  }

  const bool is_3d = cam_mode[0] != 0.0f;
  const float cpx = is_3d ? cam_mode[1] : 0.0f;
  const float cpy = is_3d ? cam_mode[2] : 0.0f;
  const float cpz = is_3d ? cam_mode[3] : 0.0f;
  const uint32_t draw_flags = PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED | PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND;
  uint32_t out_idx = out_offset;

  for (uint32_t i = 0; i < count; ++i) {
    if (!visible[i]) continue;
    const uint32_t layer = layers ? layers[i] : 1u;
    if ((layer & cam_layers) == 0) continue;

    const float *m = matrices + (size_t)i * 16;
    const float w = widths[i];
    const float h = heights[i];
    const float ax = anchors[(size_t)i * 2];
    const float ay = anchors[(size_t)i * 2 + 1];

    const float ox = (0.5f - ax) * w;
    const float oy = (0.5f - ay) * h;
    const float cx = m[12] + m[0] * ox + m[4] * oy;
    const float cy = m[13] + m[1] * ox + m[5] * oy;
    const float cz = m[14] + m[2] * ox + m[6] * oy;

    const float ux = m[0] * 0.5f * w;
    const float uy = m[1] * 0.5f * w;
    const float uz = m[2] * 0.5f * w;
    const float vx = m[4] * 0.5f * h;
    const float vy = m[5] * 0.5f * h;
    const float vz = m[6] * 0.5f * h;

    const float ex = fabsf(ux) + fabsf(vx);
    const float ey = fabsf(uy) + fabsf(vy);
    const float ez = fabsf(uz) + fabsf(vz);

    bool culled = false;
    for (int p = 0; p < 6; ++p) {
      const float nx = planes[p * 4];
      const float ny = planes[p * 4 + 1];
      const float nz = planes[p * 4 + 2];
      const float d = planes[p * 4 + 3];
      if (nx * cx + ny * cy + nz * cz + d < -(ex * fabsf(nx) + ey * fabsf(ny) + ez * fabsf(nz))) {
        culled = true;
        break;
      }
    }
    if (culled) continue;
    if ((size_t)out_idx >= out_cap) break;

    float *dst_f = out_floats + (size_t)out_idx * 24;
    dst_f[0] = m[0] * w;
    dst_f[1] = m[1] * w;
    dst_f[2] = m[2] * w;
    dst_f[3] = m[3] * w;
    dst_f[4] = m[4] * h;
    dst_f[5] = m[5] * h;
    dst_f[6] = m[6] * h;
    dst_f[7] = m[7] * h;
    dst_f[8] = m[8];
    dst_f[9] = m[9];
    dst_f[10] = m[10];
    dst_f[11] = m[11];
    dst_f[12] = cx;
    dst_f[13] = cy;
    dst_f[14] = cz;
    dst_f[15] = m[15];

    const float *col = colors + (size_t)i * 4;
    dst_f[16] = col[0];
    dst_f[17] = col[1];
    dst_f[18] = col[2];
    dst_f[19] = col[3];

    const float *uv = uv_rects + (size_t)i * 4;
    const float ru0 = uv[0], rv0 = uv[1], ru1 = uv[2], rv1 = uv[3];
    const bool fx = flip_x[i] != 0;
    const bool fy = flip_y[i] != 0;
    dst_f[20] = fx ? ru1 : ru0;
    dst_f[21] = fy ? rv1 : rv0;
    dst_f[22] = fx ? ru0 : ru1;
    dst_f[23] = fy ? rv0 : rv1;

    uint32_t *dst_m = out_meta + (size_t)out_idx * 2;
    dst_m[0] = textures[i];
    dst_m[1] = draw_flags;

    if (is_3d) {
      const float dx = m[12] - cpx;
      const float dy = m[13] - cpy;
      const float dz = m[14] - cpz;
      out_sort_keys[out_idx] = -(dx * dx + dy * dy + dz * dz);
    } else {
      out_sort_keys[out_idx] = m[14];
    }
    ++out_idx;
  }

  result = JS_NewUint32(ctx, out_idx);
done:
  while (held) JS_FreeValue(ctx, refs[--held]);
  return result;
}

static SpriteSortEntry *g_sprite_sort_entries = NULL;
static size_t g_sprite_sort_entries_cap = 0;
static float *g_sprite_sort_floats = NULL;
static size_t g_sprite_sort_floats_cap = 0;
static uint32_t *g_sprite_sort_meta = NULL;
static size_t g_sprite_sort_meta_cap = 0;

static JSValue js_sort_packed_sprites(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 4) return JS_ThrowTypeError(ctx, "Expected count, floats, meta and sortKeys");
  uint32_t count = 0;
  if (JS_ToUint32(ctx, &count, argv[0])) return JS_EXCEPTION;

  JSValue refs[3] = { JS_UNDEFINED, JS_UNDEFINED, JS_UNDEFINED };
  size_t n_floats = 0, n_meta = 0, n_keys = 0;
  JSValue result = JS_EXCEPTION;

  float *floats = (float *)get_f32_view(ctx, argv[1], &refs[0], &n_floats);
  if (!floats) goto done;
  uint32_t *meta = (uint32_t *)get_u32_view(ctx, argv[2], &refs[1], &n_meta);
  if (!meta) goto done;
  float *sort_keys = (float *)get_f32_view(ctx, argv[3], &refs[2], &n_keys);
  if (!sort_keys) goto done;

  if (count > n_floats / 24 || count > n_meta / 2 || count > n_keys) {
    result = JS_ThrowRangeError(ctx, "Invalid packed sprite buffer lengths");
    goto done;
  }

  if (count <= 1) {
    result = JS_UNDEFINED;
    goto done;
  }

  bool sorted = true;
  for (uint32_t i = 1; i < count; ++i) {
    if (!(sort_keys[i] >= sort_keys[i - 1])) {
      sorted = false;
      break;
    }
  }
  if (sorted) {
    result = JS_UNDEFINED;
    goto done;
  }

  SpriteSortEntry *entries = (SpriteSortEntry *)grow_sort_buf(g_sprite_sort_entries, &g_sprite_sort_entries_cap, count, sizeof(SpriteSortEntry));
  if (entries) g_sprite_sort_entries = entries;
  float *tmp_floats = (float *)grow_sort_buf(g_sprite_sort_floats, &g_sprite_sort_floats_cap, (size_t)count * 24, sizeof(float));
  if (tmp_floats) g_sprite_sort_floats = tmp_floats;
  uint32_t *tmp_meta = (uint32_t *)grow_sort_buf(g_sprite_sort_meta, &g_sprite_sort_meta_cap, (size_t)count * 2, sizeof(uint32_t));
  if (tmp_meta) g_sprite_sort_meta = tmp_meta;
  if (!entries || !tmp_floats || !tmp_meta) {
    result = JS_ThrowOutOfMemory(ctx);
    goto done;
  }

  for (uint32_t i = 0; i < count; ++i) {
    entries[i].key = sort_keys[i];
    entries[i].idx = i;
  }
  qsort(entries, count, sizeof(SpriteSortEntry), compare_sprite_sort_entry);

  for (uint32_t i = 0; i < count; ++i) {
    const uint32_t src = entries[i].idx;
    memcpy(tmp_floats + (size_t)i * 24, floats + (size_t)src * 24, 24 * sizeof(float));
    tmp_meta[(size_t)i * 2] = meta[(size_t)src * 2];
    tmp_meta[(size_t)i * 2 + 1] = meta[(size_t)src * 2 + 1];
    sort_keys[i] = entries[i].key;
  }
  memcpy(floats, tmp_floats, (size_t)count * 24 * sizeof(float));
  memcpy(meta, tmp_meta, (size_t)count * 2 * sizeof(uint32_t));

  result = JS_UNDEFINED;
done:
  for (int i = 0; i < 3; ++i) JS_FreeValue(ctx, refs[i]);
  return result;
}

typedef struct MeshSortEntry {
  uint32_t double_sided;
  uint32_t mesh_id;
  uint32_t mat_idx;
  uint32_t receive_shadows;
  uint32_t idx;
} MeshSortEntry;

static int compare_mesh_sort_entry(const void *a, const void *b) {
  const MeshSortEntry *ea = (const MeshSortEntry *)a;
  const MeshSortEntry *eb = (const MeshSortEntry *)b;
  if (ea->double_sided != eb->double_sided) return (ea->double_sided > eb->double_sided) - (ea->double_sided < eb->double_sided);
  if (ea->mesh_id != eb->mesh_id) return (ea->mesh_id > eb->mesh_id) - (ea->mesh_id < eb->mesh_id);
  if (ea->mat_idx != eb->mat_idx) return (ea->mat_idx > eb->mat_idx) - (ea->mat_idx < eb->mat_idx);
  if (ea->receive_shadows != eb->receive_shadows) return (ea->receive_shadows > eb->receive_shadows) - (ea->receive_shadows < eb->receive_shadows);
  return (ea->idx > eb->idx) - (ea->idx < eb->idx);
}

static inline bool mesh_meta_less(const uint32_t *a, const uint32_t *b) {
  const uint32_t ads = a[2] & 1u, bds = b[2] & 1u;
  if (ads != bds) return ads < bds;
  if (a[0] != b[0]) return a[0] < b[0];
  if (a[1] != b[1]) return a[1] < b[1];
  const uint32_t ars = a[2] & 2u, brs = b[2] & 2u;
  return ars < brs;
}

static MeshSortEntry *g_mesh_sort_entries = NULL;
static size_t g_mesh_sort_entries_cap = 0;
static float *g_mesh_sort_floats = NULL;
static size_t g_mesh_sort_floats_cap = 0;
static uint32_t *g_mesh_sort_meta = NULL;
static size_t g_mesh_sort_meta_cap = 0;

static JSValue js_extract_packed_meshes(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 25) return JS_ThrowTypeError(ctx, "Expected packed mesh extraction columns, slot tables, camera and output buffers");
  uint32_t count = 0, cam_index = 0, ex_flags = 0, packed_camera_mask = 0, out_offset = 0;
  if (JS_ToUint32(ctx, &count, argv[0]) ||
      JS_ToUint32(ctx, &cam_index, argv[13]) ||
      JS_ToUint32(ctx, &ex_flags, argv[14]) ||
      JS_ToUint32(ctx, &packed_camera_mask, argv[15]) ||
      JS_ToUint32(ctx, &out_offset, argv[16])) {
    return JS_EXCEPTION;
  }
  const bool casts = JS_ToBool(ctx, argv[1]) > 0;
  const bool receives = JS_ToBool(ctx, argv[2]) > 0;
  const bool emit_fallback = (ex_flags & 1u) != 0;
  const bool bounds_are_world = (ex_flags & 2u) != 0;

  JSValue refs[18];
  size_t held = 0;
  JSValue result = JS_EXCEPTION;
  for (size_t i = 0; i < 18; ++i) refs[i] = JS_UNDEFINED;

  size_t n_matrices = 0, n_bounds = 0, n_visible = 0, n_mesh_ids = 0, n_tints = 0;
  size_t n_mat_ids = 0, n_mat_meta = 0, n_layers = 0, n_planes = 0, n_cam_layers = 0;
  size_t n_out_floats = 0, n_out_meta = 0, n_out_fb = 0, n_out_counts = 0;
  size_t n_mesh_tbl_handles = 0, n_mesh_tbl_bounds = 0;
  size_t n_mat_tbl_handles = 0, n_mat_tbl_indices = 0;

  const float *matrices = get_f32_view(ctx, argv[3], &refs[held++], &n_matrices);
  if (!matrices) goto done;
  float *world_bounds = NULL;
  if (emit_fallback || bounds_are_world) {
    world_bounds = (float *)get_f32_view(ctx, argv[4], &refs[held++], &n_bounds);
    if (!world_bounds) goto done;
  }
  const uint8_t *visible = get_u8_view(ctx, argv[5], &refs[held++], &n_visible);
  if (!visible) goto done;
  const uint32_t *mesh_ids = get_u32_view(ctx, argv[6], &refs[held++], &n_mesh_ids);
  if (!mesh_ids) goto done;
  const float *tints = get_f32_view(ctx, argv[7], &refs[held++], &n_tints);
  if (!tints) goto done;
  const uint32_t *mat_ids = get_u32_view(ctx, argv[8], &refs[held++], &n_mat_ids);
  if (!mat_ids) goto done;
  const uint32_t *mat_meta = get_u32_view(ctx, argv[9], &refs[held++], &n_mat_meta);
  if (!mat_meta) goto done;

  const uint32_t *layers = NULL;
  if (!JS_IsNull(argv[10]) && !JS_IsUndefined(argv[10])) {
    layers = get_u32_view(ctx, argv[10], &refs[held++], &n_layers);
    if (!layers) goto done;
  }

  const float *planes = get_f32_view(ctx, argv[11], &refs[held++], &n_planes);
  if (!planes) goto done;
  const uint32_t *camera_layers = get_u32_view(ctx, argv[12], &refs[held++], &n_cam_layers);
  if (!camera_layers) goto done;
  float *out_floats = (float *)get_f32_view(ctx, argv[17], &refs[held++], &n_out_floats);
  if (!out_floats) goto done;
  uint32_t *out_meta = (uint32_t *)get_u32_view(ctx, argv[18], &refs[held++], &n_out_meta);
  if (!out_meta) goto done;

  uint32_t *out_fb = NULL;
  if (emit_fallback) {
    out_fb = (uint32_t *)get_u32_view(ctx, argv[19], &refs[held++], &n_out_fb);
    if (!out_fb) goto done;
  }

  uint32_t *out_counts = (uint32_t *)get_u32_view(ctx, argv[20], &refs[held++], &n_out_counts);
  if (!out_counts) goto done;

  const uint32_t *mesh_tbl_handles = NULL;
  const float *mesh_tbl_bounds = NULL;
  if (!bounds_are_world) {
    mesh_tbl_handles = get_u32_view(ctx, argv[21], &refs[held++], &n_mesh_tbl_handles);
    if (!mesh_tbl_handles) goto done;
    mesh_tbl_bounds = get_f32_view(ctx, argv[22], &refs[held++], &n_mesh_tbl_bounds);
    if (!mesh_tbl_bounds) goto done;
  }

  const uint32_t *mat_tbl_handles = get_u32_view(ctx, argv[23], &refs[held++], &n_mat_tbl_handles);
  if (!mat_tbl_handles) goto done;
  const uint32_t *mat_tbl_indices = get_u32_view(ctx, argv[24], &refs[held++], &n_mat_tbl_indices);
  if (!mat_tbl_indices) goto done;

  const size_t num_cams = n_cam_layers;
  const size_t mat_count = n_mat_meta / 2;
  if (count > n_matrices / 16 || ((emit_fallback || bounds_are_world) && count > n_bounds / 4) ||
      count > n_visible || count > n_mesh_ids || count > n_tints / 4 || count > n_mat_ids ||
      (layers && count > n_layers) ||
      num_cams == 0 || num_cams > 32 || n_planes != num_cams * 24 ||
      cam_index >= num_cams || n_out_counts < 3 ||
      (emit_fallback && count > n_out_fb / 2) ||
      (!bounds_are_world && (n_mesh_tbl_handles == 0 || n_mesh_tbl_handles > n_mesh_tbl_bounds / 4)) ||
      mat_count == 0 || n_mat_tbl_handles == 0 || n_mat_tbl_handles != n_mat_tbl_indices) {
    result = JS_ThrowRangeError(ctx, "Invalid packed mesh extraction column lengths");
    goto done;
  }

  size_t out_cap = n_out_floats / 20;
  if (n_out_meta / 3 < out_cap) out_cap = n_out_meta / 3;
  const uint32_t cam_bit = UINT32_C(1) << cam_index;
  const bool pack_this_cam = (packed_camera_mask & cam_bit) != 0;
  if (pack_this_cam && (size_t)out_offset > out_cap) {
    result = JS_ThrowRangeError(ctx, "Packed mesh output offset exceeds buffer capacity");
    goto done;
  }

  uint32_t out_idx = out_offset;
  uint32_t fb_idx = 0;
  uint32_t unique_packed_visible = 0;
  const uint32_t recv_bit = receives ? 2u : 0u;
  const float *this_planes = planes + (size_t)cam_index * 24;
  const uint32_t this_cam_layers = camera_layers[cam_index];
  const uint32_t handle_idx_mask = UINT32_C(0xfffff);

  for (uint32_t row = 0; row < count; ++row) {
    if (!visible[row]) {
      if (emit_fallback) {
        world_bounds[(size_t)row * 4 + 3] = -1.0f;
      }
      continue;
    }

    const float *m = matrices + (size_t)row * 16;
    const uint32_t mesh_id = mesh_ids[row];
    double cx, cy, cz, radius;
    if (bounds_are_world) {
      const float *wb = world_bounds + (size_t)row * 4;
      if (wb[3] < 0.0f) continue;
      cx = wb[0];
      cy = wb[1];
      cz = wb[2];
      radius = wb[3];
    } else {
      const uint32_t mesh_slot = mesh_id & handle_idx_mask;
      if (mesh_slot == 0 || mesh_slot >= n_mesh_tbl_handles || mesh_tbl_handles[mesh_slot] != mesh_id) {
        if (emit_fallback) {
          world_bounds[(size_t)row * 4 + 3] = -1.0f;
        }
        continue;
      }
      const float *local_b = mesh_tbl_bounds + (size_t)mesh_slot * 4;
      if (local_b[3] < 0.0f) {
        if (emit_fallback) {
          world_bounds[(size_t)row * 4 + 3] = -1.0f;
        }
        continue;
      }
      const double x = local_b[0], y = local_b[1], z = local_b[2];
      cx = x * m[0] + y * m[4] + z * m[8] + m[12];
      cy = x * m[1] + y * m[5] + z * m[9] + m[13];
      cz = x * m[2] + y * m[6] + z * m[10] + m[14];
      double largest = 0.0;
      for (int axis_i = 0; axis_i < 3; ++axis_i) {
        const float *axis = m + axis_i * 4;
        const double scale = (double)axis[0] * axis[0] + (double)axis[1] * axis[1] + (double)axis[2] * axis[2];
        if (scale > largest) largest = scale;
      }
      radius = local_b[3] * sqrt(largest);
      if (emit_fallback) {
        float *wb = world_bounds + (size_t)row * 4;
        wb[0] = (float)cx;
        wb[1] = (float)cy;
        wb[2] = (float)cz;
        wb[3] = (float)radius;
      }
    }

    const uint32_t layer = layers ? layers[row] : 1u;
    const uint32_t raw_mat_id = mat_ids[row];
    const uint32_t mat_slot = raw_mat_id & handle_idx_mask;
    const uint32_t mat_idx = (mat_slot < n_mat_tbl_handles && mat_tbl_handles[mat_slot] == raw_mat_id)
      ? mat_tbl_indices[mat_slot]
      : 0u;
    const bool eligible = !casts && mat_idx != UINT32_MAX;
    if (eligible && mat_idx >= mat_count) {
      result = JS_ThrowRangeError(ctx, "Material index out of bounds");
      goto done;
    }

    if (emit_fallback) {
      uint32_t mask = 0;
      for (size_t c = 0; c < num_cams; ++c) {
        if (!(layer & camera_layers[c])) continue;
        const float *p = planes + c * 24;
        int i = 0;
        for (; i < 6; ++i, p += 4) {
          if (cx * p[0] + cy * p[1] + cz * p[2] + p[3] < -radius) break;
        }
        if (i == 6) mask |= UINT32_C(1) << c;
      }
      if (eligible) {
        const uint32_t packed_mask = mask & packed_camera_mask;
        const uint32_t fallback_mask = mask & ~packed_camera_mask;
        if ((packed_mask & cam_bit) && (size_t)out_idx < out_cap) {
          float *dst_f = out_floats + (size_t)out_idx * 20;
          memcpy(dst_f, m, 16 * sizeof(float));
          memcpy(dst_f + 16, tints + (size_t)row * 4, 4 * sizeof(float));
          uint32_t *dst_m = out_meta + (size_t)out_idx * 3;
          dst_m[0] = mesh_id;
          dst_m[1] = mat_idx;
          dst_m[2] = (mat_meta[(size_t)mat_idx * 2 + 1] & 1u) | recv_bit;
          ++out_idx;
        }
        if (fallback_mask != 0) {
          out_fb[(size_t)fb_idx * 2] = row;
          out_fb[(size_t)fb_idx * 2 + 1] = fallback_mask;
          ++fb_idx;
        } else if (packed_mask != 0) {
          ++unique_packed_visible;
        }
      } else {
        if (mask != 0 || casts) {
          out_fb[(size_t)fb_idx * 2] = row;
          out_fb[(size_t)fb_idx * 2 + 1] = mask;
          ++fb_idx;
        }
      }
    } else if (eligible && pack_this_cam) {
      if (!(layer & this_cam_layers)) continue;
      const float *p = this_planes;
      int i = 0;
      for (; i < 6; ++i, p += 4) {
        if (cx * p[0] + cy * p[1] + cz * p[2] + p[3] < -radius) break;
      }
      if (i == 6 && (size_t)out_idx < out_cap) {
        float *dst_f = out_floats + (size_t)out_idx * 20;
        memcpy(dst_f, m, 16 * sizeof(float));
        memcpy(dst_f + 16, tints + (size_t)row * 4, 4 * sizeof(float));
        uint32_t *dst_m = out_meta + (size_t)out_idx * 3;
        dst_m[0] = mesh_id;
        dst_m[1] = mat_idx;
        dst_m[2] = (mat_meta[(size_t)mat_idx * 2 + 1] & 1u) | recv_bit;
        ++out_idx;
      }
    }
  }

  out_counts[0] = out_idx;
  out_counts[1] = fb_idx;
  out_counts[2] = unique_packed_visible;
  result = JS_UNDEFINED;
done:
  while (held) JS_FreeValue(ctx, refs[--held]);
  return result;
}

static JSValue js_sort_packed_meshes(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 3) return JS_ThrowTypeError(ctx, "Expected count, floats and meta");
  uint32_t count = 0;
  if (JS_ToUint32(ctx, &count, argv[0])) return JS_EXCEPTION;

  JSValue refs[2] = { JS_UNDEFINED, JS_UNDEFINED };
  size_t n_floats = 0, n_meta = 0;
  JSValue result = JS_EXCEPTION;

  float *floats = (float *)get_f32_view(ctx, argv[1], &refs[0], &n_floats);
  if (!floats) goto done;
  uint32_t *meta = (uint32_t *)get_u32_view(ctx, argv[2], &refs[1], &n_meta);
  if (!meta) goto done;

  if (count > n_floats / 20 || count > n_meta / 3) {
    result = JS_ThrowRangeError(ctx, "Invalid packed mesh buffer lengths");
    goto done;
  }

  if (count <= 1) {
    result = JS_UNDEFINED;
    goto done;
  }

  bool sorted = true;
  for (uint32_t i = 1; i < count; ++i) {
    if (mesh_meta_less(meta + (size_t)i * 3, meta + (size_t)(i - 1) * 3)) {
      sorted = false;
      break;
    }
  }
  if (sorted) {
    result = JS_UNDEFINED;
    goto done;
  }

  MeshSortEntry *entries = (MeshSortEntry *)grow_sort_buf(g_mesh_sort_entries, &g_mesh_sort_entries_cap, count, sizeof(MeshSortEntry));
  if (entries) g_mesh_sort_entries = entries;
  float *tmp_floats = (float *)grow_sort_buf(g_mesh_sort_floats, &g_mesh_sort_floats_cap, (size_t)count * 20, sizeof(float));
  if (tmp_floats) g_mesh_sort_floats = tmp_floats;
  uint32_t *tmp_meta = (uint32_t *)grow_sort_buf(g_mesh_sort_meta, &g_mesh_sort_meta_cap, (size_t)count * 3, sizeof(uint32_t));
  if (tmp_meta) g_mesh_sort_meta = tmp_meta;
  if (!entries || !tmp_floats || !tmp_meta) {
    result = JS_ThrowOutOfMemory(ctx);
    goto done;
  }

  for (uint32_t i = 0; i < count; ++i) {
    const uint32_t *m = meta + (size_t)i * 3;
    entries[i].double_sided = m[2] & 1u;
    entries[i].mesh_id = m[0];
    entries[i].mat_idx = m[1];
    entries[i].receive_shadows = m[2] & 2u;
    entries[i].idx = i;
  }
  qsort(entries, count, sizeof(MeshSortEntry), compare_mesh_sort_entry);

  for (uint32_t i = 0; i < count; ++i) {
    const uint32_t src = entries[i].idx;
    memcpy(tmp_floats + (size_t)i * 20, floats + (size_t)src * 20, 20 * sizeof(float));
    memcpy(tmp_meta + (size_t)i * 3, meta + (size_t)src * 3, 3 * sizeof(uint32_t));
  }
  memcpy(floats, tmp_floats, (size_t)count * 20 * sizeof(float));
  memcpy(meta, tmp_meta, (size_t)count * 3 * sizeof(uint32_t));

  result = JS_UNDEFINED;
done:
  for (int i = 0; i < 2; ++i) JS_FreeValue(ctx, refs[i]);
  return result;
}

void install_culling_bindings(JSContext *ctx, JSValue host_obj) {
  JS_SetPropertyStr(ctx, host_obj, "propagateVisibility", JS_NewCFunction(ctx, propagate_visibility, "propagateVisibility", 7));
  JS_SetPropertyStr(ctx, host_obj, "extractMeshes", JS_NewCFunction(ctx, extract_meshes, "extractMeshes", 8));
  JS_SetPropertyStr(ctx, host_obj, "extractPackedMeshes", JS_NewCFunction(ctx, js_extract_packed_meshes, "extractPackedMeshes", 25));
  JS_SetPropertyStr(ctx, host_obj, "sortPackedMeshes", JS_NewCFunction(ctx, js_sort_packed_meshes, "sortPackedMeshes", 3));
  JS_SetPropertyStr(ctx, host_obj, "extractSprites", JS_NewCFunction(ctx, js_extract_sprites, "extractSprites", 19));
  JS_SetPropertyStr(ctx, host_obj, "sortPackedSprites", JS_NewCFunction(ctx, js_sort_packed_sprites, "sortPackedSprites", 4));
}
