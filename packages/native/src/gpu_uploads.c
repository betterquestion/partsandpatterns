#include "gpu_uploads.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

// All uploads for one extraction share a copy pass. Pages remain mapped until
// submission, but no caller-owned pointers survive a stage call.
typedef struct Page {
  SDL_GPUTransferBuffer *buffer;
  uint8_t *data;
  uint32_t used, capacity;
  struct Page *next;
} Page;

typedef struct Upload {
  SDL_GPUTransferBuffer *buffer;
  uint32_t offset, vb_size, ib_size, required_joints;
  GpuMeshSlot *mesh;
  GpuTexSlot *texture;
  SDL_GPUBuffer *vb, *ib, *skin;
  SDL_GPUTexture *image, *depth;
  uint32_t width, height, levels;
  struct Upload *next;
} Upload;

static Page *pages;
static Upload *queued;


static uint8_t *reserve(SDL_GPUDevice *device, Upload *item, uint32_t size) {
  uint64_t start = pages ? ((uint64_t)pages->used + 511) & ~UINT64_C(511) : 0;
  if (!pages || start + size > pages->capacity) {
    Page *page = calloc(1, sizeof(*page));
    if (!page) return NULL;
    page->capacity = size < 1024 * 1024 ? 1024 * 1024 : size;
    SDL_GPUTransferBufferCreateInfo info = { .usage = SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD, .size = page->capacity };
    page->buffer = SDL_CreateGPUTransferBuffer(device, &info);
    if (page->buffer) page->data = SDL_MapGPUTransferBuffer(device, page->buffer, false);
    if (!page->data) {
      if (page->buffer) SDL_ReleaseGPUTransferBuffer(device, page->buffer);
      free(page);
      return NULL;
    }
    page->next = pages;
    pages = page;
    start = 0;
  }
  item->buffer = pages->buffer;
  item->offset = (uint32_t)start;
  pages->used = item->offset + size;
  item->next = queued;
  queued = item;
  return pages->data + start;
}

bool uploads_stage_mesh(SDL_GPUDevice *device, GpuMeshSlot *slot, const void *vertices, uint32_t vb_size, const void *indices, uint32_t ib_size, const float *skin) {
  if (ib_size > UINT32_MAX - vb_size || (skin && vb_size > (UINT32_MAX - ib_size) / 2)) return false;
  Upload *item = calloc(1, sizeof(*item));
  if (!item) return false;
  if (skin) {
    for (size_t i = 0; i < vb_size / sizeof(float); i += 8) {
      double sum = 0;
      for (size_t j = 0; j < 4; j++) {
        float joint = skin[i+j], weight = skin[i+4+j];
        if (!(joint >= 0 && joint <= UINT16_MAX) || joint != (uint32_t)joint || !(weight >= 0 && weight <= 1)) {
          free(item);
          return false;
        }
        sum += weight;
        if (weight && joint >= item->required_joints) item->required_joints = (uint32_t)joint + 1;
      }
      if (fabs(sum - 1) > 1e-5) {
        free(item);
        return false;
      }
    }
  }
  item->mesh = slot;
  item->vb_size = vb_size;
  item->ib_size = ib_size;
  SDL_GPUBufferCreateInfo vb = { .usage = SDL_GPU_BUFFERUSAGE_VERTEX, .size = vb_size };
  SDL_GPUBufferCreateInfo ib = { .usage = SDL_GPU_BUFFERUSAGE_INDEX, .size = ib_size };
  item->vb = SDL_CreateGPUBuffer(device, &vb);
  if (item->vb) item->ib = SDL_CreateGPUBuffer(device, &ib);
  if (skin && item->ib) {
    SDL_GPUBufferCreateInfo info = { .usage = SDL_GPU_BUFFERUSAGE_GRAPHICS_STORAGE_READ, .size = vb_size };
    item->skin = SDL_CreateGPUBuffer(device, &info);
  }
  uint8_t *dst = item->ib && (!skin || item->skin) ? reserve(device, item, vb_size + ib_size + (skin ? vb_size : 0)) : NULL;
  if (!dst) {
    if (item->skin) SDL_ReleaseGPUBuffer(device, item->skin);
    if (item->vb) SDL_ReleaseGPUBuffer(device, item->vb);
    if (item->ib) SDL_ReleaseGPUBuffer(device, item->ib);
    free(item);
    return false;
  }
  memcpy(dst, vertices, vb_size);
  memcpy(dst + vb_size, indices, ib_size);
  if (skin) memcpy(dst + vb_size + ib_size, skin, vb_size);
  slot->pending = true;
  return true;
}

bool uploads_stage_texture(SDL_GPUDevice *device, GpuTexSlot *slot, uint32_t width, uint32_t height, const void *pixels) {
  uint64_t pitch = ((uint64_t)width * 4 + 255) & ~UINT64_C(255);
  if (!height || !pitch || pitch > UINT32_MAX / height) return false;
  Upload *item = calloc(1, sizeof(*item));
  if (!item) return false;
  item->texture = slot;
  item->width = width;
  item->height = height;
  item->levels = 1;
  for (uint32_t n = width > height ? width : height; n > 1; n >>= 1) item->levels++;
  SDL_GPUTextureCreateInfo info = {
    .type = SDL_GPU_TEXTURETYPE_2D, .format = SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM,
    .usage = SDL_GPU_TEXTUREUSAGE_SAMPLER | SDL_GPU_TEXTUREUSAGE_COLOR_TARGET,
    .width = width, .height = height, .layer_count_or_depth = 1, .num_levels = item->levels
  };
  item->image = SDL_CreateGPUTexture(device, &info);
  uint8_t *dst = item->image ? reserve(device, item, (uint32_t)(pitch * height)) : NULL;
  if (!dst) {
    if (item->image) SDL_ReleaseGPUTexture(device, item->image);
    free(item);
    return false;
  }
  for (uint32_t y = 0; y < height; y++) {
    memcpy(dst + y * pitch, (const uint8_t *)pixels + y * width * 4, width * 4);
  }
  slot->pending = true;
  return true;
}

bool uploads_stage_target(SDL_GPUDevice *device, GpuTexSlot *slot, uint32_t width, uint32_t height,
                          SDL_GPUTextureFormat color, SDL_GPUTextureFormat depth) {
  Upload *item = calloc(1, sizeof(*item));
  if (!item) return false;
  SDL_GPUTextureCreateInfo info = {
    .type = SDL_GPU_TEXTURETYPE_2D, .format = color,
    .usage = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER,
    .width = width, .height = height, .layer_count_or_depth = 1, .num_levels = 1
  };
  item->image = SDL_CreateGPUTexture(device, &info);
  info.format = depth;
  info.usage = SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER;
  if (item->image) item->depth = SDL_CreateGPUTexture(device, &info);
  if (!item->depth) {
    if (item->image) SDL_ReleaseGPUTexture(device, item->image);
    free(item);
    return false;
  }
  item->texture = slot;
  item->width = width;
  item->height = height;
  item->next = queued;
  queued = item;
  slot->pending = true;
  return true;
}

static bool submit(SDL_GPUDevice *device) {
  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(device);
  if (!cmd) return false;
  SDL_GPUCopyPass *pass = SDL_BeginGPUCopyPass(cmd);
  if (!pass) {
    SDL_CancelGPUCommandBuffer(cmd);
    return false;
  }
  for (Upload *item = queued; item; item = item->next) {
    if (item->mesh) {
      SDL_GPUTransferBufferLocation src = { .transfer_buffer = item->buffer, .offset = item->offset };
      SDL_GPUBufferRegion dst = { .buffer = item->vb, .size = item->vb_size };
      SDL_UploadToGPUBuffer(pass, &src, &dst, false);
      src.offset += item->vb_size;
      dst.buffer = item->ib;
      dst.size = item->ib_size;
      SDL_UploadToGPUBuffer(pass, &src, &dst, false);
      if (item->skin) {
        src.offset += item->ib_size;
        dst.buffer = item->skin;
        dst.size = item->vb_size;
        SDL_UploadToGPUBuffer(pass, &src, &dst, false);
      }
    } else {
      if (item->depth) continue;
      SDL_GPUTextureTransferInfo src = { .transfer_buffer = item->buffer, .offset = item->offset,
        .pixels_per_row = (item->width + 63u) & ~63u, .rows_per_layer = item->height };
      SDL_GPUTextureRegion dst = { .texture = item->image, .w = item->width, .h = item->height, .d = 1 };
      SDL_UploadToGPUTexture(pass, &src, &dst, false);
    }
  }
  SDL_EndGPUCopyPass(pass);
  for (Upload *item = queued; item; item = item->next) {
    if (item->depth) {
      // Clear even when a consumer runs before the first active producer.
      SDL_GPUColorTargetInfo clear = { .texture = item->image, .load_op = SDL_GPU_LOADOP_CLEAR, .store_op = SDL_GPU_STOREOP_STORE };
      SDL_GPURenderPass *init = SDL_BeginGPURenderPass(cmd, &clear, 1, NULL);
      if (!init) {
        SDL_CancelGPUCommandBuffer(cmd);
        return false;
      }
      SDL_EndGPURenderPass(init);
    }
    if (item->levels > 1) SDL_GenerateMipmapsForGPUTexture(cmd, item->image);
  }
  return SDL_SubmitGPUCommandBuffer(cmd);
}

bool uploads_finish(SDL_GPUDevice *device, bool commit) {
  if (!queued) return commit;
  for (Page *page = pages; page; page = page->next) SDL_UnmapGPUTransferBuffer(device, page->buffer);
  bool ok = commit && submit(device);
  while (pages) {
    Page *page = pages;
    pages = page->next;
    SDL_ReleaseGPUTransferBuffer(device, page->buffer);
    free(page);
  }
  // Swap only after a successful submit. On failure discard staged objects,
  // keeping previous resources live and freeing newly reserved slots.
  while (queued) {
    Upload *item = queued;
    queued = item->next;
    if (item->mesh) {
      GpuMeshSlot *slot = item->mesh;
      slot->pending = false;
      SDL_GPUBuffer *vb = ok ? slot->vertex_buf : item->vb;
      SDL_GPUBuffer *ib = ok ? slot->index_buf : item->ib;
      SDL_GPUBuffer *skin = ok ? slot->skin : item->skin;
      if (skin) SDL_ReleaseGPUBuffer(device, skin);
      if (vb) SDL_ReleaseGPUBuffer(device, vb);
      if (ib) SDL_ReleaseGPUBuffer(device, ib);
      if (ok) {
        slot->skin = item->skin;
        slot->required_joints = item->required_joints;
        slot->vertex_buf = item->vb;
        slot->index_buf = item->ib;
        slot->index_count = item->ib_size / 4;
      } else if (!slot->vertex_buf) slot->in_use = false;
    } else {
      GpuTexSlot *slot = item->texture;
      slot->pending = false;
      SDL_GPUTexture *old = ok ? slot->texture : item->image;
      if (old) SDL_ReleaseGPUTexture(device, old);
      SDL_GPUTexture *depth = ok ? slot->depth : item->depth;
      if (depth) SDL_ReleaseGPUTexture(device, depth);
      if (ok) slot->depth = item->depth;
      if (ok) {
        slot->texture = item->image;
        slot->width = item->width;
        slot->height = item->height;
      } else if (!slot->texture) slot->in_use = false;
    }
    free(item);
  }
  return ok;
}
