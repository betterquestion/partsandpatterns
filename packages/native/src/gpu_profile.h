#pragma once

#ifdef PP_VULKAN_TIMESTAMPS
#include "vulkan_timestamps.h"
typedef struct {
  Uint32 frame;
  Uint32 count;
  const char *names[PP_MAX_PASSES];
  double ms[PP_MAX_PASSES];
} PassResults;
void pp_profile_request(Uint32 frame);
const PassResults *pp_profile_poll(bool wait);
void pp_profile_begin(SDL_GPUDevice *device, SDL_GPUCommandBuffer *cmd);
void pp_profile_start_pass(SDL_GPUCommandBuffer *cmd, const char *name);
void pp_profile_end_pass(SDL_GPUCommandBuffer *cmd);
void pp_profile_submit(SDL_GPUCommandBuffer *cmd);
void pp_profile_cancel(void);
void pp_profile_shutdown(void);
#else
#define pp_profile_begin(device, cmd) ((void)0)
#define pp_profile_start_pass(cmd, name) ((void)0)
#define pp_profile_end_pass(cmd) ((void)0)
#define pp_profile_submit(cmd) ((void)SDL_SubmitGPUCommandBuffer(cmd))
#define pp_profile_cancel() ((void)0)
#define pp_profile_shutdown() ((void)0)
#endif
