#pragma once
#include <SDL3/SDL.h>
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

typedef struct PPDraw {
  uint32_t slots[17];
  uint32_t length;
  uint8_t data[];
} PPDraw;

// The renderer owns the device, the mesh vertex layout and texture slots.
SDL_GPUDevice *pp_gpu_device(void);
SDL_GPUShaderFormat pp_gpu_format(void);
SDL_GPUTextureSamplerBinding pp_gpu_sampler(uint32_t id, bool nearest, bool clamp);
SDL_GPUGraphicsPipeline *pp_gpu_pipeline(SDL_GPUShader *vs, SDL_GPUShader *fs, bool hdr, uint32_t flags, bool msaa);
bool pp_queue_draw(PPDraw *draw, const float *model);

bool pp_upload_program(const uint32_t *info, size_t count, const uint8_t *code, size_t size, const uint8_t *vs, size_t vs_size);
bool pp_upload_storage(uint32_t id, const uint8_t *data, size_t size);
void pp_delete_program(uint32_t id);
void pp_delete_storage(uint32_t id);
void pp_release_programs(void);
bool pp_run_program(const uint32_t *slots, size_t count, const uint8_t *data, size_t len, const float *model);
bool pp_bind_draw(SDL_GPUCommandBuffer *cmd, SDL_GPURenderPass *pass, const PPDraw *draw, bool hdr, bool msaa, const float *vp, const float *model, const float *frame);
