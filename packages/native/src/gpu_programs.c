#include "gpu_programs.h"
#include <stdlib.h>
#include <string.h>

#define CAPACITY 256
#define PIPELINE_STATES 64

typedef struct {
  uint32_t id, textures, inputs, outputs, uniform_bytes, sizes[8];
  uint32_t vertex_inputs, fragment_inputs, vertex_bytes, fragment_bytes;
  bool vertex_frame, fragment_frame;
  SDL_GPUShader *vertex, *fragment;
  SDL_GPUComputePipeline *compute;
  SDL_GPUGraphicsPipeline *pipelines[4][PIPELINE_STATES];
} Program;

typedef struct {
  uint32_t id;
  size_t size;
  SDL_GPUBuffer *buffer;
} Storage;

static Program programs[CAPACITY];
static Storage buffers[CAPACITY];

static Program *program_for(uint32_t id) {
  for (unsigned i = 0; i < CAPACITY; i++) if (programs[i].id == id) return &programs[i];
  return NULL;
}

static Storage *buffer_for(uint32_t id) {
  for (unsigned i = 0; i < CAPACITY; i++) if (buffers[i].id == id) return &buffers[i];
  return NULL;
}

static void release(Program *p) {
  SDL_GPUDevice *device = pp_gpu_device();
  for (unsigned i = 0; i < 4; i++) {
    for (unsigned j = 0; j < PIPELINE_STATES; j++) {
      if (p->pipelines[i][j]) SDL_ReleaseGPUGraphicsPipeline(device, p->pipelines[i][j]);
    }
  }
  if (p->compute) SDL_ReleaseGPUComputePipeline(device, p->compute);
  if (p->vertex) SDL_ReleaseGPUShader(device, p->vertex);
  if (p->fragment) SDL_ReleaseGPUShader(device, p->fragment);
  memset(p, 0, sizeof(*p));
}

void pp_delete_program(uint32_t id) {
  Program *p = program_for(id);
  if (id && p) release(p);
}

void pp_delete_storage(uint32_t id) {
  Storage *s = buffer_for(id);
  if (id && s) {
    SDL_ReleaseGPUBuffer(pp_gpu_device(), s->buffer);
    memset(s, 0, sizeof(*s));
  }
}

void pp_release_programs(void) {
  for (unsigned i = 0; i < CAPACITY; i++) {
    if (programs[i].id) release(&programs[i]);
    if (buffers[i].id) pp_delete_storage(buffers[i].id);
  }
}

static bool valid_code(const uint8_t *code, size_t size) {
  if (size < 16 || size > 16 * 1024 * 1024) return false;
  switch (pp_gpu_format()) {
    case SDL_GPU_SHADERFORMAT_SPIRV: return size % 4 == 0 && !memcmp(code, "\x03\x02\x23\x07", 4);
    case SDL_GPU_SHADERFORMAT_DXIL: return !memcmp(code, "DXBC", 4);
    case SDL_GPU_SHADERFORMAT_MSL: return code[size-1] == 0;
    default: return false;
  }
}

bool pp_upload_program(const uint32_t *info, size_t count, const uint8_t *code, size_t size, const uint8_t *vs, size_t vs_size) {
  // id, compute, samplers, reads, writes, uniform bytes, workgroup XYZ, minimum buffer sizes
  SDL_GPUDevice *device = pp_gpu_device();
  if (!device || count < 9 || !info[0] || info[1] > 1 || info[2] > 4 || info[3] > 4 || info[4] > 4 ||
      info[5] > 4096 || count < 9 + info[3] + info[4] || !valid_code(code, size)) return false;
  const size_t base = 9 + info[3] + info[4];
  // Graphics shaders can append vertex uniform bytes, read count and sizes.
  if (count != base && (info[1] || count < base + 2 || info[base] > 4096 ||
      info[base+1] > 4)) return false;
  uint32_t frame_stages = 0;
  if (count > base) {
    const size_t end = base + 2 + info[base+1];
    if (count == end + 1 && info[end] <= 3) frame_stages = info[end];
    else if (count != end) return false;
  }
  Program *slot = program_for(info[0]);
  if (!slot) slot = program_for(0);
  if (!slot) return false;
  Program p = { .id = info[0], .textures = info[2], .inputs = info[3], .outputs = info[4], .uniform_bytes = info[5] };
  memcpy(p.sizes, info + 9, (p.inputs + p.outputs) * sizeof(uint32_t));
  SDL_GPUShaderFormat format = pp_gpu_format();
  bool dx = format == SDL_GPU_SHADERFORMAT_DXIL;
  if (info[1]) {
    if (!info[6] || !info[7] || !info[8] || info[6] > 1024 || info[7] > 1024 || info[8] > 64 ||
        info[6] * info[7] * info[8] > 1024) return false;
    SDL_GPUComputePipelineCreateInfo ci = {
      .format = format, .code = code, .code_size = size, .entrypoint = dx ? "main" : "cs_main",
      .num_samplers = p.textures, .num_readonly_storage_buffers = p.inputs, .num_readwrite_storage_buffers = p.outputs,
      .num_uniform_buffers = p.uniform_bytes != 0, .threadcount_x = info[6], .threadcount_y = info[7], .threadcount_z = info[8]
    };
    p.compute = SDL_CreateGPUComputePipeline(device, &ci);
    if (!p.compute) return false;
  } else {
    if (p.outputs || !valid_code(vs, vs_size)) return false;
    p.vertex_frame = (frame_stages & 1) != 0;
    p.fragment_frame = (frame_stages & 2) != 0;
    p.fragment_inputs = p.inputs;
    p.fragment_bytes = p.uniform_bytes;
    if (count > base) {
      p.vertex_bytes = info[base];
      p.vertex_inputs = info[base+1];
      // Both stages consume a prefix of the same material buffers.
      if (p.vertex_bytes > p.uniform_bytes) p.uniform_bytes = p.vertex_bytes;
      if (p.vertex_inputs > p.inputs) p.inputs = p.vertex_inputs;
      for (uint32_t i = 0; i < p.vertex_inputs; ++i) {
        if (info[base+2+i] > p.sizes[i]) p.sizes[i] = info[base+2+i];
      }
    }
    SDL_GPUShaderCreateInfo si = {
      .format = format, .stage = SDL_GPU_SHADERSTAGE_VERTEX, .code = vs, .code_size = vs_size,
      .entrypoint = dx ? "main" : "vs_main", .num_uniform_buffers = 2 + (p.vertex_bytes != 0) + p.vertex_frame,
      .num_storage_buffers = p.vertex_inputs
    };
    p.vertex = SDL_CreateGPUShader(device, &si);
    if (!p.vertex) return false;
    si.stage = SDL_GPU_SHADERSTAGE_FRAGMENT;
    si.code = code;
    si.code_size = size;
    si.entrypoint = dx ? "main" : "fs_main";
    si.num_samplers = p.textures;
    si.num_storage_buffers = p.fragment_inputs;
    si.num_uniform_buffers = (p.fragment_bytes != 0) + p.fragment_frame;
    p.fragment = SDL_CreateGPUShader(device, &si);
    if (!p.fragment) {
      release(&p);
      return false;
    }
  }
  release(slot);
  *slot = p;
  return true;
}

bool pp_upload_storage(uint32_t id, const uint8_t *data, size_t len) {
  SDL_GPUDevice *device = pp_gpu_device();
  if (!device || !id || !len || len % 4 || len > UINT32_MAX) return false;
  Storage *slot = buffer_for(id);
  if (!slot) slot = buffer_for(0);
  if (!slot) return false;
  SDL_GPUBufferCreateInfo info = {
    .size = (uint32_t)len,
    .usage = SDL_GPU_BUFFERUSAGE_GRAPHICS_STORAGE_READ | SDL_GPU_BUFFERUSAGE_COMPUTE_STORAGE_READ | SDL_GPU_BUFFERUSAGE_COMPUTE_STORAGE_WRITE
  };
  SDL_GPUBuffer *buffer = SDL_CreateGPUBuffer(device, &info);
  if (!buffer) return false;
  SDL_GPUTransferBufferCreateInfo ti = { .size = info.size, .usage = SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD };
  SDL_GPUTransferBuffer *stage = SDL_CreateGPUTransferBuffer(device, &ti);
  void *dst = stage ? SDL_MapGPUTransferBuffer(device, stage, false) : NULL;
  bool ok = false;
  if (dst) {
    memcpy(dst, data, len);
    SDL_UnmapGPUTransferBuffer(device, stage);
    SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(device);
    SDL_GPUCopyPass *pass = cmd ? SDL_BeginGPUCopyPass(cmd) : NULL;
    if (pass) {
      SDL_GPUTransferBufferLocation src = { .transfer_buffer = stage };
      SDL_GPUBufferRegion region = { .buffer = buffer, .size = info.size };
      SDL_UploadToGPUBuffer(pass, &src, &region, false);
      SDL_EndGPUCopyPass(pass);
      ok = SDL_SubmitGPUCommandBuffer(cmd);
    } else if (cmd) SDL_CancelGPUCommandBuffer(cmd);
  }
  if (stage) SDL_ReleaseGPUTransferBuffer(device, stage);
  if (ok) {
    if (slot->buffer) SDL_ReleaseGPUBuffer(device, slot->buffer);
    *slot = (Storage){ id, len, buffer };
  } else SDL_ReleaseGPUBuffer(device, buffer);
  return ok;
}

typedef struct {
  SDL_GPUTextureSamplerBinding samplers[4];
  SDL_GPUBuffer *input[4];
  SDL_GPUStorageBufferReadWriteBinding output[4];
} Resources;

static bool resolve(const Program *p, const uint32_t *s, Resources *r) {
  for (unsigned i = 0; i < p->textures; i++) {
    r->samplers[i] = pp_gpu_sampler(s[9+i], (s[4] >> i) & 1u, (s[5] >> i) & 1u);
    if (!r->samplers[i].texture) return false;
  }
  const uint32_t *ids = s + 9 + p->textures;
  for (unsigned i = 0; i < p->inputs + p->outputs; i++) {
    Storage *b = buffer_for(ids[i]);
    if (!ids[i] || !b || b->size < p->sizes[i]) return false;
    if (i < p->inputs) r->input[i] = b->buffer;
    else {
      for (unsigned j = 0; j < i; j++) if (ids[j] == ids[i]) return false;
      r->output[i-p->inputs].buffer = b->buffer;
    }
  }
  return true;
}

bool pp_run_program(const uint32_t *s, size_t count, const uint8_t *data, size_t len, const float *model, const float *previous) {
  // id, samplers, reads, writes, nearest mask, clamp mask, dispatch XYZ or mesh/state/instance count, resource IDs
  if (count < 9 || !s[0] || len > 4096) return false;
  Program *p = program_for(s[0]);
  if (!p || !!model == !!p->compute || s[1] != p->textures || s[2] != p->inputs || s[3] != p->outputs ||
      count != 9 + p->textures + p->inputs + p->outputs || len < p->uniform_bytes) return false;
  Resources r = {0};
  if (!resolve(p, s, &r)) return false;
  if (model) {
    if (s[7] & ~(PP_CUSTOM_MOTION | PP_CUSTOM_REACTIVE | (PIPELINE_STATES - 1u))) return false;
    PPDraw *draw = calloc(1, sizeof(*draw) + len);
    if (!draw) return false;
    memcpy(draw->slots, s, count * sizeof(*s));
    draw->length = (uint32_t)len;
    if (len) memcpy(draw->data, data, len);
    if (pp_queue_draw(draw, model, previous)) return true;
    free(draw);
    return false;
  }
  for (unsigned i = 6; i <= 8; i++) if (s[i] < 1 || s[i] > 65535) return false;
  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(pp_gpu_device());
  if (!cmd) return false;
  SDL_GPUComputePass *pass = SDL_BeginGPUComputePass(cmd, NULL, 0, r.output, p->outputs);
  if (!pass) {
    SDL_CancelGPUCommandBuffer(cmd);
    return false;
  }
  SDL_BindGPUComputePipeline(pass, p->compute);
  if (p->uniform_bytes) SDL_PushGPUComputeUniformData(cmd, 0, data, p->uniform_bytes);
  if (p->inputs) SDL_BindGPUComputeStorageBuffers(pass, 0, r.input, p->inputs);
  if (p->textures) SDL_BindGPUComputeSamplers(pass, 0, r.samplers, p->textures);
  SDL_DispatchGPUCompute(pass, s[6], s[7], s[8]);
  SDL_EndGPUComputePass(pass);
  return SDL_SubmitGPUCommandBuffer(cmd);
}

bool pp_bind_draw(SDL_GPUCommandBuffer *cmd, SDL_GPURenderPass *pass, const PPDraw *draw, bool hdr, bool msaa, bool replay, const float *vp, const float *model, const float *frame) {
  const uint32_t *s = draw->slots;
  Program *p = program_for(s[0]);
  Resources r = {0};
  if (!p || p->compute || p->textures != s[1] || p->inputs != s[2] || p->uniform_bytes > draw->length || !resolve(p, s, &r)) return false;
  uint32_t state = s[7] & (PIPELINE_STATES - 1u);
  // Replaying a depth writer must match its visible fragments without changing depth.
  bool equal = replay && ((state & 16u) || (s[7] & PP_CUSTOM_MOTION));
  if (replay) state &= ~16u;
  if (equal) state &= ~8u;
  SDL_GPUGraphicsPipeline **pipe = &p->pipelines[equal ? 3 : msaa ? 2 : hdr][state];
  if (!*pipe) *pipe = pp_gpu_pipeline(p->vertex, p->fragment, hdr, state, msaa, equal);
  if (!*pipe) return false;
  SDL_BindGPUGraphicsPipeline(pass, *pipe);
  SDL_PushGPUVertexUniformData(cmd, 0, vp, 64);
  SDL_PushGPUVertexUniformData(cmd, 1, model, 64);
  if (p->vertex_bytes) SDL_PushGPUVertexUniformData(cmd, 2, draw->data, p->vertex_bytes);
  if (p->vertex_frame) SDL_PushGPUVertexUniformData(cmd, 2 + (p->vertex_bytes != 0), frame, 32);
  if (p->fragment_frame) SDL_PushGPUFragmentUniformData(cmd, p->fragment_bytes != 0, frame, 32);
  if (p->vertex_inputs) SDL_BindGPUVertexStorageBuffers(pass, 0, r.input, p->vertex_inputs);
  if (p->fragment_bytes) SDL_PushGPUFragmentUniformData(cmd, 0, draw->data, p->fragment_bytes);
  if (p->textures) SDL_BindGPUFragmentSamplers(pass, 0, r.samplers, p->textures);
  if (p->fragment_inputs) SDL_BindGPUFragmentStorageBuffers(pass, 0, r.input, p->fragment_inputs);
  return true;
}
