#ifndef SDL_TS_GPU_H
#define SDL_TS_GPU_H

#include <SDL3/SDL.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

bool sdlts_gpu_init(SDL_Window *window);
void sdlts_gpu_set_vsync(bool enabled);
void sdlts_gpu_shutdown(void);
bool sdlts_gpu_is_available(void);

bool sdlts_gpu_upload_mesh(
  uint32_t mesh_id,
  const float *vertices,
  size_t vertex_float_count,
  const uint32_t *indices,
  size_t index_count
);

bool sdlts_gpu_upload_texture(
  uint32_t tex_id,
  uint32_t width,
  uint32_t height,
  const uint8_t *rgba_pixels
);

bool sdlts_gpu_begin_frame(
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights_16
);

void sdlts_gpu_draw_mesh(
  uint32_t mesh_id,
  const float *model_16,
  const float *material_12,
  uint32_t base_tex_id,
  bool cast_shadows
);

void sdlts_gpu_draw_gizmo_lines(
  const float *vertices,
  size_t float_count
);

void sdlts_gpu_draw_ui_quads(
  const float *vertices,
  size_t float_count,
  uint32_t tex_id
);

void sdlts_gpu_end_frame(void);

#endif /* SDL_TS_GPU_H */
