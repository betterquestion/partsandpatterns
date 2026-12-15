#pragma once
#include <SDL3/SDL.h>
#include <stdint.h>
#include <stdbool.h>

typedef struct GpuMeshSlot {
  bool in_use, pending;
  uint32_t mesh_id;
  SDL_GPUBuffer *vertex_buf;
  SDL_GPUBuffer *index_buf, *skin;
  uint32_t index_count, required_joints;
} GpuMeshSlot;

typedef struct GpuTexSlot {
  bool in_use, pending;
  uint32_t tex_id;
  SDL_GPUTexture *texture, *depth;
  uint32_t width;
  uint32_t height;
} GpuTexSlot;

bool uploads_stage_mesh(SDL_GPUDevice *device, GpuMeshSlot *slot, const void *vertices, uint32_t vb_size, const void *indices, uint32_t ib_size, const float *skin);
bool uploads_stage_texture(SDL_GPUDevice *device, GpuTexSlot *slot, uint32_t width, uint32_t height, const void *pixels);
bool uploads_stage_target(SDL_GPUDevice *, GpuTexSlot *, uint32_t, uint32_t, SDL_GPUTextureFormat, SDL_GPUTextureFormat);
bool uploads_finish(SDL_GPUDevice *device, bool commit);
