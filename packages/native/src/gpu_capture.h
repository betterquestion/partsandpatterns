#pragma once
#include <SDL3/SDL.h>

typedef struct {
  bool enabled;
  SDL_GPUTexture *texture;
  SDL_GPUTextureFormat format;
  uint32_t width, height;
} FrameCapture;

SDL_GPUTexture *pp_capture_target(FrameCapture *capture, SDL_GPUDevice *device,
                                  SDL_GPUTextureFormat format, uint32_t width, uint32_t height);
SDL_Surface *pp_read_capture(const FrameCapture *capture, SDL_GPUDevice *device);
void pp_present_capture(const FrameCapture *capture, SDL_GPUCommandBuffer *cmd, SDL_GPUTexture *present);
