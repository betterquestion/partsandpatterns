#pragma once
#include <SDL3/SDL_gpu.h>
#include "parts_and_patterns_plugin_abi.h"

#define PP_MAX_PASSES 160
typedef struct PPQueries PPQueries;
PPQueries *pp_queries_create(SDL_GPUCommandBuffer *cmd, Uint32 capacity);
void pp_queries_reset(PPQueries *q, SDL_GPUCommandBuffer *cmd, Uint32 capacity);
void pp_queries_stamp(PPQueries *q, SDL_GPUCommandBuffer *cmd, Uint32 index);
bool pp_queries_read(PPQueries *q, Uint32 pairs, double *ms);
void pp_queries_destroy(PPQueries *q);

bool pp_vulkan_interop_device(SDL_GPUDevice *device, PartsAndPatternsGpuDeviceInfo *out);
void *pp_vulkan_interop_cmd(SDL_GPUCommandBuffer *cmd);
bool pp_vulkan_interop_texture(SDL_GPUTexture *tex, PartsAndPatternsGpuTextureHandle *out);
