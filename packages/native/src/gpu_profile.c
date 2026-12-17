#include "gpu_profile.h"
#include <string.h>

// One query pool per in-flight frame. Skip samples rather than stall rendering.
typedef struct {
  PPQueries *pool;
  SDL_GPUFence *fence;
  PassResults results;
} Capture;

static SDL_GPUDevice *owner;
static Capture captures[4];
static Capture *active;
static Uint32 requested;
static bool unavailable;

void pp_profile_request(Uint32 frame) {
  requested = frame;
}

void pp_profile_begin(SDL_GPUDevice *device, SDL_GPUCommandBuffer *cmd) {
  if (!requested || unavailable) return;
  Uint32 frame = requested;
  requested = 0;
  if (!owner) {
    const char *driver = SDL_GetGPUDeviceDriver(device);
    if (!driver || strcmp(driver, "vulkan") != 0) {
      unavailable = true;
      return;
    }
    owner = device;
  }
  for (size_t i = 0; i < SDL_arraysize(captures); i++) {
    Capture *c = &captures[i];
    if (c->fence) continue;
    if (!c->pool) c->pool = pp_queries_create(cmd, 2 * PP_MAX_PASSES);
    if (!c->pool) {
      unavailable = true;
      return;
    }
    pp_queries_reset(c->pool, cmd, 2 * PP_MAX_PASSES);
    c->results.count = 0;
    c->results.frame = frame;
    active = c;
    return;
  }
}

void pp_profile_start_pass(SDL_GPUCommandBuffer *cmd, const char *name) {
  if (!active || active->results.count >= PP_MAX_PASSES) return;
  active->results.names[active->results.count] = name;
  pp_queries_stamp(active->pool, cmd, 2 * active->results.count);
}

void pp_profile_end_pass(SDL_GPUCommandBuffer *cmd) {
  if (!active || active->results.count >= PP_MAX_PASSES) return;
  pp_queries_stamp(active->pool, cmd, 2 * active->results.count + 1);
  active->results.count++;
}

void pp_profile_cancel(void) {
  active = NULL;
}

bool pp_profile_submit(SDL_GPUCommandBuffer *cmd) {
  if (!active) return SDL_SubmitGPUCommandBuffer(cmd);
  active->fence = SDL_SubmitGPUCommandBufferAndAcquireFence(cmd);
  bool submitted = active->fence != NULL;
  if (!submitted) unavailable = true;
  active = NULL;
  return submitted;
}

const PassResults *pp_profile_poll(bool wait) {
  for (size_t i = 0; i < SDL_arraysize(captures); i++) {
    Capture *c = &captures[i];
    if (!c->fence) continue;
    if (wait && !SDL_WaitForGPUFences(owner, true, &c->fence, 1)) continue;
    if (!wait && !SDL_QueryGPUFence(owner, c->fence)) continue;
    SDL_ReleaseGPUFence(owner, c->fence);
    c->fence = NULL;
    if (pp_queries_read(c->pool, c->results.count, c->results.ms)) return &c->results;
  }
  return NULL;
}

void pp_profile_shutdown(void) {
  if (owner) SDL_WaitForGPUIdle(owner);
  for (size_t i = 0; i < SDL_arraysize(captures); i++) {
    Capture *c = &captures[i];
    if (c->fence) SDL_ReleaseGPUFence(owner, c->fence);
    if (c->pool) pp_queries_destroy(c->pool);
  }
  memset(captures, 0, sizeof(captures));
  active = NULL;
  owner = NULL;
  requested = 0;
  unavailable = false;
}
