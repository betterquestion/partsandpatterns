#include "gpu_capture.h"
#include <limits.h>

// SDL swapchain textures are write-only. Keep the final composite in a readable
// target and present it with a blit. Only download pixels once, at shutdown.
SDL_GPUTexture *pp_capture_target(FrameCapture *capture, SDL_GPUDevice *device,
                                  SDL_GPUTextureFormat format, Uint32 width, Uint32 height) {
  if (capture->texture && capture->width == width && capture->height == height &&
      capture->format == format) return capture->texture;
  if (capture->texture) SDL_ReleaseGPUTexture(device, capture->texture);
  SDL_GPUTextureCreateInfo info = {
    .type = SDL_GPU_TEXTURETYPE_2D, .format = format,
    .usage = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER,
    .width = width, .height = height, .layer_count_or_depth = 1, .num_levels = 1
  };
  capture->texture = SDL_CreateGPUTexture(device, &info);
  capture->width = width;
  capture->height = height;
  capture->format = format;
  return capture->texture;
}

SDL_Surface *pp_read_capture(const FrameCapture *capture, SDL_GPUDevice *device) {
  if (!capture->texture) {
    SDL_SetError("No rendered window frame available");
    return NULL;
  }
  SDL_PixelFormat pixels;
  switch (capture->format) {
    case SDL_GPU_TEXTUREFORMAT_B8G8R8A8_UNORM:
    case SDL_GPU_TEXTUREFORMAT_B8G8R8A8_UNORM_SRGB:
      pixels = SDL_PIXELFORMAT_BGRA32;
      break;
    case SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM:
    case SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM_SRGB:
      pixels = SDL_PIXELFORMAT_RGBA32;
      break;
    default:
      SDL_SetError("Unsupported screenshot pixel format");
      return NULL;
  }
  Uint32 w = capture->width, h = capture->height;
  if (!w || !h || w > INT_MAX / 4 || w > UINT32_MAX / 4 / h) {
    SDL_SetError("Invalid screenshot dimensions");
    return NULL;
  }
  SDL_GPUTransferBufferCreateInfo info = {
    .usage = SDL_GPU_TRANSFERBUFFERUSAGE_DOWNLOAD, .size = w * h * 4
  };
  SDL_GPUTransferBuffer *buffer = SDL_CreateGPUTransferBuffer(device, &info);
  if (!buffer) return NULL;
  SDL_Surface *surface = NULL;
  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(device);
  if (!cmd) goto cleanup;
  SDL_GPUCopyPass *copy = SDL_BeginGPUCopyPass(cmd);
  if (!copy) {
    SDL_CancelGPUCommandBuffer(cmd);
    goto cleanup;
  }
  SDL_GPUTextureRegion source = { .texture = capture->texture, .w = w, .h = h, .d = 1 };
  SDL_GPUTextureTransferInfo dest = { .transfer_buffer = buffer, .pixels_per_row = w, .rows_per_layer = h };
  SDL_DownloadFromGPUTexture(copy, &source, &dest);
  SDL_EndGPUCopyPass(copy);
  SDL_GPUFence *fence = SDL_SubmitGPUCommandBufferAndAcquireFence(cmd);
  if (!fence) goto cleanup;
  bool ready = SDL_WaitForGPUFences(device, true, &fence, 1);
  SDL_ReleaseGPUFence(device, fence);
  if (!ready) goto cleanup;
  void *data = SDL_MapGPUTransferBuffer(device, buffer, false);
  if (data) {
    SDL_Surface *raw = SDL_CreateSurfaceFrom((int)w, (int)h, pixels, data, (int)w * 4);
    if (raw) {
      // The window compositor ignores alpha.
      surface = SDL_ConvertSurface(raw, SDL_PIXELFORMAT_RGB24);
      SDL_DestroySurface(raw);
    }
    SDL_UnmapGPUTransferBuffer(device, buffer);
  }
cleanup:
  SDL_ReleaseGPUTransferBuffer(device, buffer);
  return surface;
}

void pp_present_capture(const FrameCapture *capture, SDL_GPUCommandBuffer *cmd, SDL_GPUTexture *present) {
  SDL_GPUBlitInfo blit = {
    .source = { .texture = capture->texture, .w = capture->width, .h = capture->height },
    .destination = { .texture = present, .w = capture->width, .h = capture->height },
    .load_op = SDL_GPU_LOADOP_DONT_CARE, .filter = SDL_GPU_FILTER_NEAREST
  };
  SDL_BlitGPUTexture(cmd, &blit);
}
