#ifndef PARTS_AND_PATTERNS_GPU_H
#define PARTS_AND_PATTERNS_GPU_H

#include <SDL3/SDL.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS 408u
#define PARTS_AND_PATTERNS_GPU_MATERIAL_FLOATS 20u

#define PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED (1u << 0)
#define PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND  (1u << 1)
#define PARTS_AND_PATTERNS_DRAW_FLAG_SHADOW_ONLY  (1u << 2)
#define PARTS_AND_PATTERNS_DRAW_FLAG_ADDITIVE     (1u << 3)
#define PARTS_AND_PATTERNS_DRAW_FLAG_REACTIVE     (1u << 4)

#define PARTS_AND_PATTERNS_TONEMAP_NONE     0u
#define PARTS_AND_PATTERNS_TONEMAP_REINHARD 1u
#define PARTS_AND_PATTERNS_TONEMAP_ACES     2u
#define PARTS_AND_PATTERNS_TONEMAP_AGX      3u

bool parts_and_patterns_gpu_init(SDL_Window *window);
void parts_and_patterns_gpu_set_vsync(bool enabled);
void parts_and_patterns_gpu_enable_capture(void);
SDL_Surface *parts_and_patterns_gpu_read_capture(void);
void parts_and_patterns_gpu_shutdown(void);
bool parts_and_patterns_gpu_is_available(void);

bool parts_and_patterns_gpu_begin_uploads(void);
bool parts_and_patterns_gpu_end_uploads(bool commit);
bool parts_and_patterns_gpu_upload_skinned(uint32_t id, const float *v, size_t n, const uint32_t *indices, size_t count, const float *skin);
bool parts_and_patterns_gpu_draw_skinned(uint32_t id, const float *model, const float *material,
    size_t floats, uint32_t tex, bool cast, uint32_t flags, const float *pose, size_t length);
bool parts_and_patterns_gpu_draw_skinned_motion(uint32_t id, const float *model, const float *material,
    size_t floats, uint32_t tex, bool cast, uint32_t flags, const float *pose, size_t length,
    const float *previous, const float *previous_pose, size_t previous_length);
bool parts_and_patterns_gpu_upload_mesh(
  uint32_t mesh_id,
  const float *vertices,
  size_t vertex_float_count,
  const uint32_t *indices,
  size_t index_count
);

bool parts_and_patterns_gpu_upload_texture(
  uint32_t tex_id,
  uint32_t width,
  uint32_t height,
  const uint8_t *rgba_pixels
);

bool parts_and_patterns_gpu_create_render_texture(uint32_t id, uint32_t width, uint32_t height);
bool parts_and_patterns_gpu_set_camera_target(uint32_t id);
bool parts_and_patterns_gpu_delete_mesh(uint32_t mesh_id);
bool parts_and_patterns_gpu_delete_texture(uint32_t tex_id);

bool parts_and_patterns_gpu_begin_frame(
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights_16
);

bool parts_and_patterns_gpu_begin_frame_lights(
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights,
  size_t lights_float_count
);

bool parts_and_patterns_gpu_begin_camera(
  bool clear_color_target,
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights,
  size_t lights_float_count
);

void parts_and_patterns_gpu_set_taa(const float *data);
void parts_and_patterns_gpu_set_reactive_view(void);
void parts_and_patterns_gpu_set_temporal_view(bool motion, const float *matrices);
void parts_and_patterns_gpu_draw_motion_mesh(uint32_t id, const float *model, const float *material,
  size_t floats, uint32_t tex, bool cast, uint32_t flags, const float *previous);
void parts_and_patterns_gpu_set_render_scale(float scale, bool fsr1);
void parts_and_patterns_gpu_set_camera_post_fx(
  float bloom_intensity,
  float bloom_threshold,
  float exposure,
  float saturation,
  uint32_t tonemap_mode,
  bool fxaa
);

void parts_and_patterns_gpu_draw_mesh(
  uint32_t mesh_id,
  const float *model_16,
  const float *material_12,
  uint32_t base_tex_id,
  bool cast_shadows
);

void parts_and_patterns_gpu_draw_mesh_ex(
  uint32_t mesh_id,
  const float *model_16,
  const float *material,
  size_t material_float_count,
  uint32_t base_tex_id,
  bool cast_shadows,
  uint32_t draw_flags
);

void parts_and_patterns_gpu_draw_sprites(
  uint32_t mesh_id,
  uint32_t count,
  const float *packed_floats,
  const uint32_t *packed_meta
);

uint32_t parts_and_patterns_gpu_draw_meshes(
  uint32_t count,
  const float *packed_floats,
  const uint32_t *packed_meta,
  uint32_t material_count,
  const float *material_floats,
  const uint32_t *material_meta,
  bool shadows_enabled
);

void parts_and_patterns_gpu_draw_gizmo_lines(
  const float *vertices,
  size_t float_count
);

void parts_and_patterns_gpu_draw_ui_quads(
  const float *vertices,
  size_t float_count,
  uint32_t tex_id
);

uint32_t parts_and_patterns_gpu_saved_draws(void);
bool parts_and_patterns_gpu_end_frame(void);

#endif /* PARTS_AND_PATTERNS_GPU_H */
