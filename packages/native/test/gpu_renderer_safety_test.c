#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/gpu_renderer.c"
SDL_GPUTexture *pp_capture_target(FrameCapture *capture, SDL_GPUDevice *device,
                                  SDL_GPUTextureFormat format, uint32_t width, uint32_t height) {
  (void)capture; (void)device; (void)format; (void)width; (void)height;
  abort();
}
SDL_Surface *pp_read_capture(const FrameCapture *capture, SDL_GPUDevice *device) {
  (void)capture; (void)device;
  abort();
}
void pp_present_capture(const FrameCapture *capture, SDL_GPUCommandBuffer *cmd, SDL_GPUTexture *present) {
  (void)capture; (void)cmd; (void)present;
  abort();
}

void pp_release_programs(void) {}
static void *g_mock_recon_cap = NULL;
void *parts_and_patterns_plugins_get_capability(PartsAndPatternsCapabilityId cap_id) {
  return cap_id == PARTS_AND_PATTERNS_CAP_RECONSTRUCTION ? g_mock_recon_cap : NULL;
}
void parts_and_patterns_plugins_set_gpu_runtime(const char *backend, const char *device, const char *driver, uint32_t shader_formats, bool fp16) {
  (void)backend; (void)device; (void)driver; (void)shader_formats; (void)fp16;
}
const char *SDL_GetGPUDeviceDriver(SDL_GPUDevice *device) {
  (void)device;
  return "vulkan";
}
SDL_PropertiesID SDL_GetGPUDeviceProperties(SDL_GPUDevice *device) {
  (void)device;
  return 1u;
}
const char *SDL_GetStringProperty(SDL_PropertiesID props, const char *name, const char *default_value) {
  (void)props;
  if (strcmp(name, SDL_PROP_GPU_DEVICE_NAME_STRING) == 0) return "MockGPU";
  if (strcmp(name, SDL_PROP_GPU_DEVICE_DRIVER_INFO_STRING) == 0) return "MockDriver 1.0";
  return default_value;
}
bool pp_bind_draw(SDL_GPUCommandBuffer *cmd, SDL_GPURenderPass *pass, const PPDraw *draw, bool hdr, bool msaa, bool replay, const float *vp, const float *model, const float *frame) {
  (void)cmd; (void)pass; (void)draw; (void)replay; (void)hdr; (void)msaa; (void)vp; (void)model; (void)frame;
  return false;
}

typedef struct MockState {
  int live_buffers;
  int live_transfer_buffers;
  int live_textures;
  int live_shaders;
  int live_pipelines;
  int live_cmds;
  int next_id;

  // Fault injection counters: 0 = never fail, 1 = fail next call, N = fail Nth call
  int fail_create_buffer_at;
  int fail_create_transfer_at;
  int fail_map_transfer_at;
  int fail_create_texture_at;
  int fail_acquire_cmd_at;
  int fail_begin_copy_pass_at;
  int fail_begin_render_pass_at;
  int fail_submit_cmd_at;
  bool fail_swapchain_acquire;

  // Counters for draws & uploads
  int copy_pass_count;
  int render_pass_count;
  SDL_GPULoadOp pass_load_ops[16];
  SDL_GPUGraphicsPipeline *bound_pipelines[32];
  int bound_pipeline_count;
  int draw_primitives_calls;
  uint32_t last_draw_prim_verts[8];
  uint32_t last_draw_prim_first[8];
  int draw_indexed_calls;
  uint32_t instances;
  int vertex_storage_binds;
  uint32_t sampler_bind_counts[32];
  int sampler_bind_count;
  uint32_t frag_uniform_slots[32];
  int frag_uniform_count;
  uint32_t vert_uniform_slots[32];
  uint32_t vert_uniform_lengths[32];
  float vert_uniform_first4[32][4];
  int vert_uniform_count;
  int canceled_cmds;
  int submitted_cmds;

  SDL_GPUTexture swap_tex;
} MockState;

static MockState g_mock;
static SDL_GPUShaderFormat supported = SDL_GPU_SHADERFORMAT_SPIRV;
static bool no_d32, no_depth;
static int samplers, mipmaps;
SDL_GPUShaderFormat SDL_GetGPUShaderFormats(SDL_GPUDevice *device) { assert(device); return supported; }
SDL_GPUSampler *SDL_CreateGPUSampler(SDL_GPUDevice *device, const SDL_GPUSamplerCreateInfo *info) {
  assert(device);
  SDL_GPUSampler *result = malloc(sizeof(*result));
  *result = *info;
  samplers++;
  return result;
}
void SDL_ReleaseGPUSampler(SDL_GPUDevice *device, SDL_GPUSampler *sampler) {
  assert(device && sampler);
  free(sampler);
  samplers--;
}
void SDL_GenerateMipmapsForGPUTexture(SDL_GPUCommandBuffer *cmd, SDL_GPUTexture *texture) {
  assert(cmd && texture && (texture->w > 1 || texture->h > 1));
  mipmaps++;
}

static bool consume_fail(int *counter) {
  if (*counter <= 0) return false;
  (*counter)--;
  return *counter == 0;
}

static void reset_faults(void) {
  g_mock.fail_create_buffer_at = 0;
  g_mock.fail_create_transfer_at = 0;
  g_mock.fail_map_transfer_at = 0;
  g_mock.fail_create_texture_at = 0;
  g_mock.fail_acquire_cmd_at = 0;
  g_mock.fail_begin_copy_pass_at = 0;
  g_mock.fail_begin_render_pass_at = 0;
  g_mock.fail_submit_cmd_at = 0;
  g_mock.fail_swapchain_acquire = false;
}

static void reset_frame_counters(void) {
  g_mock.copy_pass_count = 0;
  g_mock.render_pass_count = 0;
  g_mock.bound_pipeline_count = 0;
  g_mock.draw_primitives_calls = 0;
  g_mock.draw_indexed_calls = 0;
  g_mock.instances = 0;
  g_mock.vertex_storage_binds = 0;
  g_mock.sampler_bind_count = 0;
  g_mock.frag_uniform_count = 0;
  g_mock.vert_uniform_count = 0;
  g_mock.canceled_cmds = 0;
  g_mock.submitted_cmds = 0;
  memset(g_mock.sampler_bind_counts, 0, sizeof(g_mock.sampler_bind_counts));
  memset(g_mock.frag_uniform_slots, 0, sizeof(g_mock.frag_uniform_slots));
  memset(g_mock.vert_uniform_slots, 0, sizeof(g_mock.vert_uniform_slots));
  memset(g_mock.vert_uniform_lengths, 0, sizeof(g_mock.vert_uniform_lengths));
  memset(g_mock.vert_uniform_first4, 0, sizeof(g_mock.vert_uniform_first4));
  memset(g_mock.pass_load_ops, 0, sizeof(g_mock.pass_load_ops));
  memset(g_mock.bound_pipelines, 0, sizeof(g_mock.bound_pipelines));
  memset(g_mock.last_draw_prim_verts, 0, sizeof(g_mock.last_draw_prim_verts));
  memset(g_mock.last_draw_prim_first, 0, sizeof(g_mock.last_draw_prim_first));
}

const char *SDL_GetError(void) { return "mock error"; }

SDL_GPUDevice *SDL_CreateGPUDevice(SDL_GPUShaderFormat format_flags, bool debug_mode, const char *name) {
  (void)format_flags; (void)debug_mode; (void)name;
  SDL_GPUDevice *dev = (SDL_GPUDevice *)calloc(1, sizeof(SDL_GPUDevice));
  dev->id = ++g_mock.next_id;
  return dev;
}
void SDL_DestroyGPUDevice(SDL_GPUDevice *device) { free(device); }
bool SDL_ClaimWindowForGPUDevice(SDL_GPUDevice *device, SDL_Window *window) { (void)device; (void)window; return true; }
void SDL_ReleaseWindowFromGPUDevice(SDL_GPUDevice *device, SDL_Window *window) { (void)device; (void)window; }
static int viewports;
void SDL_SetGPUViewport(SDL_GPURenderPass *pass, const SDL_GPUViewport *viewport) {
  assert(pass && viewport->w > 0 && viewport->x + viewport->w <= SHADOW_MAP_SIZE);
  viewports++;
}
void SDL_SetGPUScissor(SDL_GPURenderPass *pass, const SDL_Rect *rect) {
  assert(pass && rect->y >= 0 && rect->y + rect->h <= SHADOW_MAP_SIZE);
}
bool SDL_GPUTextureSupportsSampleCount(SDL_GPUDevice *device, SDL_GPUTextureFormat format, SDL_GPUSampleCount count) {
  (void)device; (void)format;
  return count == SDL_GPU_SAMPLECOUNT_4;
}
bool SDL_GPUTextureSupportsFormat(SDL_GPUDevice *device, SDL_GPUTextureFormat format, SDL_GPUTextureType type, SDL_GPUTextureUsageFlags usage) {
  (void)device; (void)type;
  if (usage & SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET) {
    assert(usage & SDL_GPU_TEXTUREUSAGE_SAMPLER);
    return !no_depth && (!no_d32 || format != SDL_GPU_TEXTUREFORMAT_D32_FLOAT);
  }
  return true;
}
SDL_GPUTextureFormat SDL_GetGPUSwapchainTextureFormat(SDL_GPUDevice *device, SDL_Window *window) {
  (void)device; (void)window;
  return SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM;
}
bool SDL_WindowSupportsGPUPresentMode(SDL_GPUDevice *device, SDL_Window *window, SDL_GPUPresentMode present_mode) {
  (void)device; (void)window; (void)present_mode;
  return true;
}
bool SDL_SetGPUSwapchainParameters(SDL_GPUDevice *device, SDL_Window *window, SDL_GPUSwapchainComposition composition, SDL_GPUPresentMode present_mode) {
  (void)device; (void)window; (void)composition; (void)present_mode;
  return true;
}

SDL_GPUShader *SDL_CreateGPUShader(SDL_GPUDevice *device, const SDL_GPUShaderCreateInfo *createinfo) {
  (void)device; (void)createinfo;
  assert(createinfo->format == supported && createinfo->code_size > 4);
  if (supported == SDL_GPU_SHADERFORMAT_SPIRV) assert(createinfo->code[0] == 3);
  if (supported == SDL_GPU_SHADERFORMAT_MSL) assert(strstr((const char *)createinfo->code, createinfo->entrypoint));
  if (supported == SDL_GPU_SHADERFORMAT_DXIL) assert(!memcmp(createinfo->code, "DXBC", 4) && !strcmp(createinfo->entrypoint, "main"));
  SDL_GPUShader *s = (SDL_GPUShader *)calloc(1, sizeof(SDL_GPUShader));
  s->id = ++g_mock.next_id;
  g_mock.live_shaders++;
  return s;
}
void SDL_ReleaseGPUShader(SDL_GPUDevice *device, SDL_GPUShader *shader) {
  (void)device;
  assert(shader != NULL);
  g_mock.live_shaders--;
  free(shader);
}

SDL_GPUGraphicsPipeline *SDL_CreateGPUGraphicsPipeline(SDL_GPUDevice *device, const SDL_GPUGraphicsPipelineCreateInfo *createinfo) {
  (void)device; (void)createinfo;
  SDL_GPUGraphicsPipeline *p = (SDL_GPUGraphicsPipeline *)calloc(1, sizeof(SDL_GPUGraphicsPipeline));
  p->id = ++g_mock.next_id;
  g_mock.live_pipelines++;
  return p;
}
void SDL_ReleaseGPUGraphicsPipeline(SDL_GPUDevice *device, SDL_GPUGraphicsPipeline *pipeline) {
  (void)device;
  assert(pipeline != NULL);
  g_mock.live_pipelines--;
  free(pipeline);
}

SDL_GPUBuffer *SDL_CreateGPUBuffer(SDL_GPUDevice *device, const SDL_GPUBufferCreateInfo *createinfo) {
  (void)device;
  assert(createinfo != NULL && createinfo->size > 0);
  if (consume_fail(&g_mock.fail_create_buffer_at)) return NULL;
  SDL_GPUBuffer *b = (SDL_GPUBuffer *)calloc(1, sizeof(SDL_GPUBuffer));
  b->id = ++g_mock.next_id;
  b->size = createinfo->size;
  b->usage = createinfo->usage;
  g_mock.live_buffers++;
  return b;
}
void SDL_ReleaseGPUBuffer(SDL_GPUDevice *device, SDL_GPUBuffer *buffer) {
  (void)device;
  assert(buffer != NULL);
  g_mock.live_buffers--;
  free(buffer);
}

SDL_GPUTransferBuffer *SDL_CreateGPUTransferBuffer(SDL_GPUDevice *device, const SDL_GPUTransferBufferCreateInfo *createinfo) {
  (void)device;
  assert(createinfo != NULL && createinfo->size > 0);
  if (consume_fail(&g_mock.fail_create_transfer_at)) return NULL;
  SDL_GPUTransferBuffer *tb = (SDL_GPUTransferBuffer *)calloc(1, sizeof(SDL_GPUTransferBuffer));
  tb->id = ++g_mock.next_id;
  tb->size = createinfo->size;
  tb->data = (uint8_t *)calloc(1, createinfo->size);
  assert(tb->data != NULL);
  g_mock.live_transfer_buffers++;
  return tb;
}
void SDL_ReleaseGPUTransferBuffer(SDL_GPUDevice *device, SDL_GPUTransferBuffer *transfer_buffer) {
  (void)device;
  assert(transfer_buffer != NULL);
  assert(!transfer_buffer->mapped);
  g_mock.live_transfer_buffers--;
  free(transfer_buffer->data);
  free(transfer_buffer);
}
void *SDL_MapGPUTransferBuffer(SDL_GPUDevice *device, SDL_GPUTransferBuffer *transfer_buffer, bool cycle) {
  (void)device; (void)cycle;
  assert(transfer_buffer != NULL);
  if (consume_fail(&g_mock.fail_map_transfer_at)) return NULL;
  transfer_buffer->mapped = true;
  return transfer_buffer->data;
}
void SDL_UnmapGPUTransferBuffer(SDL_GPUDevice *device, SDL_GPUTransferBuffer *transfer_buffer) {
  (void)device;
  assert(transfer_buffer != NULL);
  assert(transfer_buffer->mapped);
  transfer_buffer->mapped = false;
}

SDL_GPUTexture *SDL_CreateGPUTexture(SDL_GPUDevice *device, const SDL_GPUTextureCreateInfo *createinfo) {
  (void)device;
  assert(createinfo != NULL && createinfo->width > 0 && createinfo->height > 0);
  if (consume_fail(&g_mock.fail_create_texture_at)) return NULL;
  SDL_GPUTexture *t = (SDL_GPUTexture *)calloc(1, sizeof(SDL_GPUTexture));
  t->id = ++g_mock.next_id;
  t->w = createinfo->width;
  t->h = createinfo->height;
  t->format = createinfo->format;
  g_mock.live_textures++;
  return t;
}
void SDL_ReleaseGPUTexture(SDL_GPUDevice *device, SDL_GPUTexture *texture) {
  (void)device;
  assert(texture != NULL);
  g_mock.live_textures--;
  free(texture);
}

SDL_GPUCommandBuffer *SDL_AcquireGPUCommandBuffer(SDL_GPUDevice *device) {
  (void)device;
  if (consume_fail(&g_mock.fail_acquire_cmd_at)) return NULL;
  SDL_GPUCommandBuffer *cmd = (SDL_GPUCommandBuffer *)calloc(1, sizeof(SDL_GPUCommandBuffer));
  cmd->id = ++g_mock.next_id;
  cmd->active = true;
  g_mock.live_cmds++;
  return cmd;
}
bool SDL_SubmitGPUCommandBuffer(SDL_GPUCommandBuffer *command_buffer) {
  assert(command_buffer != NULL && command_buffer->active);
  command_buffer->active = false;
  g_mock.live_cmds--;
  free(command_buffer);
  if (consume_fail(&g_mock.fail_submit_cmd_at)) return false;
  g_mock.submitted_cmds++;
  return true;
}
bool SDL_CancelGPUCommandBuffer(SDL_GPUCommandBuffer *command_buffer) {
  assert(command_buffer != NULL && command_buffer->active);
  command_buffer->active = false;
  g_mock.live_cmds--;
  g_mock.canceled_cmds++;
  free(command_buffer);
  return true;
}
bool SDL_WaitAndAcquireGPUSwapchainTexture(SDL_GPUCommandBuffer *command_buffer, SDL_Window *window, SDL_GPUTexture **swapchain_texture, uint32_t *swapchain_texture_width, uint32_t *swapchain_texture_height) {
  assert(command_buffer != NULL && window != NULL);
  if (g_mock.fail_swapchain_acquire) {
    *swapchain_texture = NULL;
    return false;
  }
  *swapchain_texture = &g_mock.swap_tex;
  *swapchain_texture_width = 640;
  *swapchain_texture_height = 480;
  return true;
}

SDL_GPUCopyPass *SDL_BeginGPUCopyPass(SDL_GPUCommandBuffer *command_buffer) {
  assert(command_buffer != NULL);
  if (consume_fail(&g_mock.fail_begin_copy_pass_at)) return NULL;
  SDL_GPUCopyPass *p = (SDL_GPUCopyPass *)calloc(1, sizeof(SDL_GPUCopyPass));
  p->id = ++g_mock.next_id;
  g_mock.copy_pass_count++;
  return p;
}
void SDL_UploadToGPUBuffer(SDL_GPUCopyPass *copy_pass, const SDL_GPUTransferBufferLocation *source, const SDL_GPUBufferRegion *destination, bool cycle) {
  (void)cycle;
  assert(copy_pass != NULL && source != NULL && source->transfer_buffer != NULL && destination != NULL && destination->buffer != NULL);
  assert(source->offset + destination->size <= source->transfer_buffer->size);
  assert(destination->offset + destination->size <= destination->buffer->size);
}
void SDL_UploadToGPUTexture(SDL_GPUCopyPass *copy_pass, const SDL_GPUTextureTransferInfo *source, const SDL_GPUTextureRegion *destination, bool cycle) {
  (void)cycle;
  assert(copy_pass != NULL && source != NULL && source->transfer_buffer != NULL && destination != NULL && destination->texture != NULL);
  assert(!source->transfer_buffer->mapped && !(source->offset % 512) && !(source->pixels_per_row % 64));
  assert(source->offset + source->pixels_per_row * 4 * destination->h <= source->transfer_buffer->size);
}
void SDL_CopyGPUTextureToTexture(SDL_GPUCopyPass *copy_pass, const SDL_GPUTextureLocation *source, const SDL_GPUTextureLocation *destination, uint32_t w, uint32_t h, uint32_t d, bool cycle) {
  (void)w; (void)h; (void)d; (void)cycle;
  assert(copy_pass != NULL && source != NULL && source->texture != NULL && destination != NULL && destination->texture != NULL);
}
void SDL_EndGPUCopyPass(SDL_GPUCopyPass *copy_pass) {
  assert(copy_pass != NULL);
  free(copy_pass);
}

SDL_GPURenderPass *SDL_BeginGPURenderPass(SDL_GPUCommandBuffer *command_buffer, const SDL_GPUColorTargetInfo *color_target_infos, uint32_t num_color_targets, const SDL_GPUDepthStencilTargetInfo *depth_stencil_target_info) {
  (void)depth_stencil_target_info;
  assert(command_buffer != NULL);
  if (consume_fail(&g_mock.fail_begin_render_pass_at)) return NULL;
  SDL_GPURenderPass *p = (SDL_GPURenderPass *)calloc(1, sizeof(SDL_GPURenderPass));
  p->id = ++g_mock.next_id;
  if (g_mock.render_pass_count < 16 && color_target_infos != NULL && num_color_targets > 0) {
    g_mock.pass_load_ops[g_mock.render_pass_count] = color_target_infos[0].load_op;
  }
  g_mock.render_pass_count++;
  return p;
}
void SDL_BindGPUGraphicsPipeline(SDL_GPURenderPass *render_pass, SDL_GPUGraphicsPipeline *graphics_pipeline) {
  assert(render_pass != NULL && graphics_pipeline != NULL);
  if (g_mock.bound_pipeline_count < 32) {
    g_mock.bound_pipelines[g_mock.bound_pipeline_count++] = graphics_pipeline;
  }
}
void SDL_PushGPUVertexUniformData(SDL_GPUCommandBuffer *command_buffer, uint32_t slot_index, const void *data, uint32_t length) {
  assert(command_buffer != NULL && data != NULL && length > 0);
  if (g_mock.vert_uniform_count < 32) {
    int idx = g_mock.vert_uniform_count++;
    g_mock.vert_uniform_slots[idx] = slot_index;
    g_mock.vert_uniform_lengths[idx] = length;
    if (length >= 4 * sizeof(float)) {
      memcpy(g_mock.vert_uniform_first4[idx], data, 4 * sizeof(float));
    }
  }
}
void SDL_PushGPUFragmentUniformData(SDL_GPUCommandBuffer *command_buffer, uint32_t slot_index, const void *data, uint32_t length) {
  assert(command_buffer != NULL && data != NULL && length > 0);
  if (g_mock.frag_uniform_count < 32) {
    g_mock.frag_uniform_slots[g_mock.frag_uniform_count++] = slot_index;
  }
}
void SDL_BindGPUFragmentSamplers(SDL_GPURenderPass *render_pass, uint32_t first_slot, const SDL_GPUTextureSamplerBinding *bindings, uint32_t num_bindings) {
  (void)first_slot;
  assert(render_pass != NULL && bindings != NULL && num_bindings > 0);
  if (g_mock.sampler_bind_count < 32) {
    g_mock.sampler_bind_counts[g_mock.sampler_bind_count++] = num_bindings;
  }
  for (uint32_t i = 0; i < num_bindings; i++) {
    assert(bindings[i].texture && bindings[i].sampler);
  }
}
void SDL_BindGPUVertexStorageBuffers(SDL_GPURenderPass *pass, uint32_t first, SDL_GPUBuffer *const *buffers, uint32_t count) {
  assert(pass && !first && count == 2 && buffers[0] && buffers[1]);
  g_mock.vertex_storage_binds++;
}

void SDL_BindGPUVertexBuffers(SDL_GPURenderPass *render_pass, uint32_t first_slot, const SDL_GPUBufferBinding *bindings, uint32_t num_bindings) {
  (void)first_slot;
  assert(render_pass != NULL && bindings != NULL && num_bindings > 0);
  for (uint32_t i = 0; i < num_bindings; i++) {
    assert(bindings[i].buffer != NULL);
  }
}
void SDL_BindGPUIndexBuffer(SDL_GPURenderPass *render_pass, const SDL_GPUBufferBinding *binding, SDL_GPUIndexElementSize index_element_size) {
  (void)index_element_size;
  assert(render_pass != NULL && binding != NULL && binding->buffer != NULL);
}
void SDL_DrawGPUIndexedPrimitives(SDL_GPURenderPass *render_pass, uint32_t num_indices, uint32_t num_instances, uint32_t first_index, int32_t vertex_offset, uint32_t first_instance) {
  (void)num_indices; (void)num_instances; (void)first_index; (void)vertex_offset; (void)first_instance;
  assert(render_pass != NULL);
  g_mock.draw_indexed_calls++;
  g_mock.instances += num_instances;
}
void SDL_DrawGPUPrimitives(SDL_GPURenderPass *render_pass, uint32_t num_vertices, uint32_t num_instances, uint32_t first_vertex, uint32_t first_instance) {
  (void)num_instances; (void)first_instance;
  assert(render_pass != NULL);
  if (g_mock.draw_primitives_calls < 8) {
    g_mock.last_draw_prim_verts[g_mock.draw_primitives_calls] = num_vertices;
    g_mock.last_draw_prim_first[g_mock.draw_primitives_calls] = first_vertex;
  }
  g_mock.draw_primitives_calls++;
}
void SDL_EndGPURenderPass(SDL_GPURenderPass *render_pass) {
  assert(render_pass != NULL);
  free(render_pass);
}

static void test_checked_arithmetic(void) {
  uint32_t out32 = 0;
  assert(checked_mul_size_to_u32(1024, 4, &out32) && out32 == 4096);
  assert(!checked_mul_size_to_u32((size_t)UINT32_MAX / 4u + 1u, 4, &out32));

  assert(checked_add_u32(UINT32_MAX - 10u, 10u, &out32) && out32 == UINT32_MAX);
  assert(!checked_add_u32(UINT32_MAX - 10u, 11u, &out32));

  assert(checked_rgba_byte_size(16, 16, &out32) && out32 == 1024);
  assert(!checked_rgba_byte_size(65536u, 65536u, &out32));
  assert(!checked_rgba_byte_size(0x40000001u, 1u, &out32));
  assert(!checked_rgba_byte_size(0u, 10u, &out32));

  // Must not overflow or infinite-loop near UINT32_MAX
  assert(checked_grow_u32(0, 4096, 100, &out32) && out32 == 4096);
  assert(checked_grow_u32(4096, 4096, 0x80000001u, &out32) && out32 == 0x80000001u);
  assert(checked_grow_u32(0x80000000u, 4096, UINT32_MAX, &out32) && out32 == UINT32_MAX);

  size_t out_sz = 0;
  assert(checked_grow_float_cap(0, 1024, 2048, &out_sz) && out_sz == 2048);
  assert(!checked_grow_float_cap(0, 1024, (size_t)UINT32_MAX / sizeof(float) + 1u, &out_sz));
}

static void test_white_texture_protection_and_texture_faults(SDL_Window *win) {
  reset_faults();
  assert(parts_and_patterns_gpu_init(win));
  SDL_GPUTexture *orig_white = g_gpu.white_texture;
  assert(orig_white != NULL);

  const uint8_t px[16] = {
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255
  };

  // Uploading to texture ID 0 must be rejected and leave white_texture untouched
  assert(!parts_and_patterns_gpu_upload_texture(0, 2, 2, px));
  assert(g_gpu.white_texture == orig_white);
  assert(find_tex_slot(0, false) == NULL);

  // Overflow dimensions rejected cleanly
  assert(!parts_and_patterns_gpu_upload_texture(1, 65536u, 65536u, px));
  assert(find_tex_slot(1, false) == NULL);

  // CreateTexture failure must not leave slot in_use with NULL texture
  g_mock.fail_create_texture_at = 1;
  assert(!parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(find_tex_slot(1, false) == NULL);
  reset_faults();

  // Succeed uploading texture 1
  assert(parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  GpuTexSlot *slot1 = find_tex_slot(1, false);
  assert(slot1 != NULL && slot1->in_use && slot1->texture != NULL);
  SDL_GPUTexture *v1_tex = slot1->texture;
  int live_tex_before = g_mock.live_textures;

  // Fail re-upload at every stage: existing texture must remain intact & no leaks!
  g_mock.fail_create_texture_at = 1;
  assert(!parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(slot1->texture == v1_tex && g_mock.live_textures == live_tex_before);
  reset_faults();

  g_mock.fail_create_transfer_at = 1;
  assert(!parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(slot1->texture == v1_tex && g_mock.live_textures == live_tex_before && g_mock.live_transfer_buffers == 0);
  reset_faults();

  g_mock.fail_map_transfer_at = 1;
  assert(!parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(slot1->texture == v1_tex && g_mock.live_textures == live_tex_before && g_mock.live_transfer_buffers == 0);
  reset_faults();

  g_mock.fail_acquire_cmd_at = 1;
  assert(!parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(slot1->texture == v1_tex && g_mock.live_textures == live_tex_before && g_mock.live_cmds == 0);
  reset_faults();

  g_mock.fail_begin_copy_pass_at = 1;
  assert(!parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(slot1->texture == v1_tex && g_mock.live_textures == live_tex_before && g_mock.live_cmds == 0);
  reset_faults();

  g_mock.fail_submit_cmd_at = 1;
  assert(!parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(slot1->texture == v1_tex && g_mock.live_textures == live_tex_before && g_mock.live_cmds == 0);
  reset_faults();

  // Successful atomic replacement swaps texture and frees old one
  assert(parts_and_patterns_gpu_upload_texture(1, 2, 2, px));
  assert(slot1->texture != NULL && slot1->texture != v1_tex);
  assert(g_mock.live_textures == live_tex_before);

  parts_and_patterns_gpu_shutdown();
  assert(g_mock.live_textures == 0 && g_mock.live_buffers == 0 && g_mock.live_transfer_buffers == 0 && g_mock.live_cmds == 0);
}

static void test_mesh_upload_faults_and_atomic_replacement(SDL_Window *win) {
  reset_faults();
  assert(parts_and_patterns_gpu_init(win));

  const float verts[24] = { 0 };
  const uint32_t indices[3] = { 0, 1, 2 };

  // Overflow checks
  assert(!parts_and_patterns_gpu_upload_mesh(10, verts, (size_t)UINT32_MAX / 4u + 1u, indices, 3));
  assert(!parts_and_patterns_gpu_upload_mesh(10, verts, 24, indices, (size_t)UINT32_MAX / 4u + 1u));
  assert(find_mesh_slot(10, false) == NULL);

  // Initial upload fails on second buffer (index buffer) -> no leak, no slot created
  g_mock.fail_create_buffer_at = 2;
  assert(!parts_and_patterns_gpu_upload_mesh(10, verts, 24, indices, 3));
  assert(find_mesh_slot(10, false) == NULL && g_mock.live_buffers == 0);
  reset_faults();

  // Succeed initial upload
  assert(parts_and_patterns_gpu_upload_mesh(10, verts, 24, indices, 3));
  GpuMeshSlot *slot = find_mesh_slot(10, false);
  assert(slot != NULL && slot->vertex_buf != NULL && slot->index_buf != NULL && slot->index_count == 3);
  SDL_GPUBuffer *v1_vb = slot->vertex_buf;
  SDL_GPUBuffer *v1_ib = slot->index_buf;

  // Fail re-upload at every stage -> v1 buffers preserved atomically!
  int *faults[] = {
    &g_mock.fail_create_buffer_at,
    &g_mock.fail_create_transfer_at,
    &g_mock.fail_map_transfer_at,
    &g_mock.fail_acquire_cmd_at,
    &g_mock.fail_begin_copy_pass_at,
    &g_mock.fail_submit_cmd_at
  };
  for (size_t i = 0; i < sizeof(faults) / sizeof(faults[0]); i++) {
    *faults[i] = 1;
    assert(!parts_and_patterns_gpu_upload_mesh(10, verts, 24, indices, 3));
    assert(slot->vertex_buf == v1_vb && slot->index_buf == v1_ib && slot->index_count == 3);
    assert(g_mock.live_buffers == 2 && g_mock.live_transfer_buffers == 0 && g_mock.live_cmds == 0);
    reset_faults();
  }

  // Successful re-upload replaces both buffers and releases old ones
  assert(parts_and_patterns_gpu_upload_mesh(10, verts, 24, indices, 3));
  assert(slot->vertex_buf != v1_vb && slot->index_buf != v1_ib);
  assert(g_mock.live_buffers == 2);

  parts_and_patterns_gpu_shutdown();
  assert(g_mock.live_buffers == 0 && g_mock.live_textures == 0 && g_mock.live_transfer_buffers == 0);
}

static void test_gizmo_append_ui_stride_and_pass_faults(SDL_Window *win) {
  reset_faults();
  assert(parts_and_patterns_gpu_init(win));

  const float identity16[16] = {
    1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1
  };
  const float cam4[4] = { 0, 0, 5, 1 };
  const float lights16[16] = { 0 };

  // Gizmo append & alignment
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights16));
  float gizmo_seg1[14] = { 1,2,3, 1,0,0,1,  4,5,6, 1,0,0,1 };
  float gizmo_seg2[14] = { 7,8,9, 0,1,0,1,  10,11,12, 0,1,0,1 };
  float gizmo_bad[21] = { 0 }; // not multiple of 14
  parts_and_patterns_gpu_draw_gizmo_lines(gizmo_seg1, 14);
  parts_and_patterns_gpu_draw_gizmo_lines(gizmo_bad, 21); // rejected
  parts_and_patterns_gpu_draw_gizmo_lines(gizmo_seg2, 14); // appended!
  assert(g_gpu.pending_gizmo_floats == 28);
  assert(g_gpu.pending_gizmo_verts[0] == 1.0f && g_gpu.pending_gizmo_verts[14] == 7.0f);

  // UI stride validation (must be >= 24 and multiple of 8)
  float ui_tri[24] = { 0 };
  float ui_bad[25] = { 0 }; // misaligned!
  parts_and_patterns_gpu_draw_ui_quads(ui_tri, 24, 0);
  parts_and_patterns_gpu_draw_ui_quads(ui_bad, 25, 0); // rejected!
  parts_and_patterns_gpu_draw_ui_quads(ui_tri, 24, 0);
  assert(g_gpu.ui_batch_count == 2);
  assert(g_gpu.ui_batches[0].vertex_offset == 0 && g_gpu.ui_batches[0].vertex_count == 3);
  assert(g_gpu.ui_batches[1].vertex_offset == 3 && g_gpu.ui_batches[1].vertex_count == 3);

  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_mock.submitted_cmds == 1);
  // Gizmo draw (4 verts) + 2 UI batches (3 verts each) = 3 DrawGPUPrimitives calls
  assert(g_mock.draw_primitives_calls == 3);
  assert(g_mock.last_draw_prim_verts[0] == 4);
  assert(g_mock.last_draw_prim_verts[1] == 3 && g_mock.last_draw_prim_first[1] == 0);
  assert(g_mock.last_draw_prim_verts[2] == 3 && g_mock.last_draw_prim_first[2] == 3);
  // Frame state reset after end_frame
  assert(g_gpu.pending_gizmo_floats == 0 && g_gpu.pending_ui_floats == 0 && g_gpu.ui_batch_count == 0);

  // Dynamic buffer allocation failure must preserve old buffer & cap and not draw stale data
  uint32_t old_gizmo_cap = g_gpu.gizmo_buf_cap;
  SDL_GPUBuffer *old_gizmo_buf = g_gpu.gizmo_buf;
  assert(old_gizmo_buf != NULL && old_gizmo_cap == 4096);
  // Queue > 4096 bytes (> 1024 floats -> e.g. 1400 floats = 5600 bytes)
  float *big_gizmo = (float *)calloc(1400, sizeof(float));
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights16));
  parts_and_patterns_gpu_draw_gizmo_lines(big_gizmo, 1400);
  g_mock.fail_create_buffer_at = 1;
  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_gpu.gizmo_buf == old_gizmo_buf && g_gpu.gizmo_buf_cap == old_gizmo_cap);
  assert(g_mock.draw_primitives_calls == 0); // did NOT draw failed gizmo upload
  reset_faults();
  free(big_gizmo);

  // Copy pass NULL in end_frame: must not crash or draw un-uploaded gizmos/UI
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights16));
  parts_and_patterns_gpu_draw_gizmo_lines(gizmo_seg1, 14);
  parts_and_patterns_gpu_draw_ui_quads(ui_tri, 24, 0);
  g_mock.fail_begin_copy_pass_at = 1;
  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_mock.draw_primitives_calls == 0);
  assert(g_mock.submitted_cmds == 1);
  reset_faults();

  // Empty scenes only run a main pass.
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights16));
  reset_frame_counters();
  assert(parts_and_patterns_gpu_end_frame());
  assert(g_mock.render_pass_count == 1 && g_mock.submitted_cmds == 1);
  reset_faults();

  // Main render pass NULL: cancels cmd cleanly
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights16));
  g_mock.fail_begin_render_pass_at = 1;
  reset_frame_counters();
  assert(!parts_and_patterns_gpu_end_frame());
  assert(g_mock.canceled_cmds == 1 && g_mock.submitted_cmds == 0 && g_mock.live_cmds == 0);
  reset_faults();

  parts_and_patterns_gpu_shutdown();
  assert(g_mock.live_buffers == 0 && g_mock.live_textures == 0 && g_mock.live_transfer_buffers == 0 && g_mock.live_pipelines == 0 && g_mock.live_shaders == 0 && g_mock.live_cmds == 0);
}

static void test_delete_multicam_pipelines_and_post_fx(SDL_Window *win) {
  memset(&g_mock, 0, sizeof(g_mock));
  assert(parts_and_patterns_gpu_init(win));

  float verts[24] = { 0 };
  uint32_t indices[3] = { 0, 1, 2 };
  uint8_t px[16] = { 255 };
  assert(parts_and_patterns_gpu_upload_mesh(100, verts, 24, indices, 3));
  assert(parts_and_patterns_gpu_upload_texture(200, 2, 2, px));

  // Deleting reserved texture 0 or unknown IDs must return false
  assert(!parts_and_patterns_gpu_delete_texture(0));
  assert(!parts_and_patterns_gpu_delete_texture(999));
  assert(!parts_and_patterns_gpu_delete_mesh(999));

  // Multi-camera frame with doubleSided + alphaMode blend + shadow-only + bloom post-FX
  const float identity16[16] = {
    1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1
  };
  const float cam4[4] = { 0, 0, 5, 1 };
  float lights208[PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS];
  memset(lights208, 0, sizeof(lights208));
  lights208[12] = 1.0f;
  lights208[13] = 1.0f;
  lights208[14] = (float)PARTS_AND_PATTERNS_TONEMAP_ACES;
  float mat16[PARTS_AND_PATTERNS_GPU_MATERIAL_FLOATS] = {
    1, 1, 1, 1,  0, 0, 0, 0,  0.5f, 0, 0, 0,  0, 0, 1, 1
  };

  float influences[24] = {0};
  for (int i = 0; i < 3; i++) influences[i * 8 + 4] = 1;
  influences[0] = 1;
  assert(parts_and_patterns_gpu_upload_skinned(101, verts, 24, indices, 3, influences));
  GpuMeshSlot *rig = find_mesh_slot(101, false);
  SDL_GPUBuffer *old_skin = rig->skin;
  assert(old_skin && rig->required_joints == 2);
  g_mock.fail_create_buffer_at = 3;
  assert(!parts_and_patterns_gpu_upload_skinned(101, verts, 24, indices, 3, influences));
  reset_faults();
  influences[4] = -1;
  assert(!parts_and_patterns_gpu_upload_skinned(101, verts, 24, indices, 3, influences));
  assert(rig->skin == old_skin);
  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  float pose[32] = {0};
  assert(!parts_and_patterns_gpu_draw_skinned(101, identity16, mat16, 16, 0, false, 0, pose, 16));
  assert(!parts_and_patterns_gpu_draw_skinned(101, identity16, mat16, 16, 0, false, 0, pose, 31));
  for (int i = 0; i < 100; i++) {
    pose[28] = (float)i;
    assert(parts_and_patterns_gpu_draw_skinned(101, identity16, mat16, 16, 0, false, 0, pose, 32));
  }
  assert(g_gpu.draws[99].joint_start == 198 && g_gpu.joint_data[32 + 28] == 1);
  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_mock.draw_indexed_calls == 1 && g_mock.instances == 100 && !g_gpu.joint_bytes);

  // A mismatched previous palette must never index into the next instance.
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights208));
  float previous_pose[32] = {0};
  previous_pose[28] = -5;
  parts_and_patterns_gpu_set_temporal_view(true, previous_pose);
  for (int i = 0; i < 3; i++) {
    pose[28] = (float)i;
    assert(parts_and_patterns_gpu_draw_skinned_motion(101, identity16, mat16, 16, 0, false, 0,
        pose, 32, identity16, previous_pose, i == 1 ? 16 : 32));
  }
  previous_pose[28] = 123;
  assert(g_gpu.motion_count == 2 && g_gpu.motion_draws[1].index == 2);
  assert(g_gpu.draws[1].joint_start == 4 && g_gpu.draws[2].joint_start == 6);
  assert(g_gpu.joint_data[32 + 28] == -5 && g_gpu.joint_data[128 + 28] == -5);
  assert(g_gpu.joint_bytes == 5 * sizeof(pose) && g_gpu.history_bytes == 2 * sizeof(pose));
  reset_frame_counters();
  assert(parts_and_patterns_gpu_end_frame());
  assert(g_mock.draw_indexed_calls == 3 && g_mock.instances == 5 && !g_gpu.history_bytes);
  assert(parts_and_patterns_gpu_upload_mesh(101, verts, 24, indices, 3) && !rig->skin);
  assert(parts_and_patterns_gpu_delete_mesh(101));

  // Vary tint and atlas coordinates, split on material changes and preserve order.
  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  for (unsigned i = 0; i < 50000; i++) {
    mat16[0] = i % 2;
    mat16[12] = (i % 4) * 0.125f;
    mat16[8] = i == 25000 ? 0.8f : 0.5f;
    parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND);
  }
  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_mock.instances == 50000 && g_mock.draw_indexed_calls == 3);
  assert(parts_and_patterns_gpu_saved_draws() == 49997);
  mat16[0] = 1;
  mat16[12] = 0;

  // AgX and FXAA must each request the HDR composite without a bloom blur.
  for (int fx = 0; fx < 2; fx++) {
    assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
    parts_and_patterns_gpu_set_camera_post_fx(0, 1, 1, 1, fx ? PARTS_AND_PATTERNS_TONEMAP_ACES : PARTS_AND_PATTERNS_TONEMAP_AGX, fx != 0);
    parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0u);
    reset_frame_counters();
    parts_and_patterns_gpu_end_frame();
    assert(g_mock.draw_primitives_calls == 1 && g_mock.draw_indexed_calls == 1);
    assert(!g_gpu.bloom_tex_a && !g_gpu.bloom_tex_b);
    assert(g_mock.bound_pipelines[0] == g_gpu.pbr_hdr_opaque_cull);
    assert(g_mock.bound_pipelines[1] == g_gpu.post_composite_pipeline);
  }
  // Scaling alone requests a composite, with full-resolution overlay depth.
  assert(scene_extent(641, 0.5f) == 321 && scene_extent(1, 0.1f) == 1);
  for (int attempt = 0; attempt < 5; attempt++) {
    assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
    assert(g_gpu.cameras[0].render_scale == 1);
    parts_and_patterns_gpu_set_render_scale(attempt == 2 ? -1 : 0.5f, attempt >= 3);
    parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0u);
    reset_frame_counters();
    if (attempt == 0) g_mock.fail_create_texture_at = 1;
    // A failed full-size EASU allocation must retain bilinear scaling.
    if (attempt == 3) g_mock.fail_create_texture_at = 2;
    parts_and_patterns_gpu_end_frame();
    assert(g_gpu.window_depth.width == 640 && g_gpu.window_depth.height == 480);
    if (attempt == 1 || attempt >= 3) {
      assert(g_gpu.post_w == 320 && g_gpu.post_h == 240);
      assert(g_gpu.scaled_depth.width == 320 && g_gpu.scaled_depth.height == 240);
      assert(g_gpu.cameras[0].frame[4] == 320 && g_gpu.cameras[0].frame[5] == 240);
      if (attempt == 4) {
        assert(g_gpu.fsr_input->w == 320 && g_gpu.fsr_input->h == 240);
        assert(g_gpu.fsr_input->format == SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM);
        assert(g_gpu.fsr_output->w == 640 && g_gpu.fsr_output->h == 480);
        assert(g_gpu.fsr_output->format == SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM);
        assert(g_mock.draw_primitives_calls == 3);
        assert(g_mock.bound_pipelines[2] == g_gpu.easu && g_mock.bound_pipelines[3] == g_gpu.rcas);
      } else {
        assert(g_mock.draw_primitives_calls == 1);
        assert(g_mock.bound_pipelines[1] == g_gpu.post_composite_pipeline);
      }
    } else {
      assert(g_mock.draw_primitives_calls == 0 && g_gpu.cameras[0].frame[4] == 640);
    }
  }
  // Diagnostic targets are transient. Missing history must clear the
  // velocity target, and an allocation failure must preserve scene rendering.
  float stable[32];
  memcpy(stable, identity16, sizeof(float) * 16);
  memcpy(stable + 16, identity16, sizeof(float) * 16);
  assert(!g_gpu.velocity && !g_gpu.temporal_depth.texture);
  for (int frame = 0; frame < 5; frame++) {
    assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights208));
    parts_and_patterns_gpu_set_render_scale(0.5f, false);
    if (frame < 4) parts_and_patterns_gpu_set_temporal_view(frame != 3, stable);
    if (frame == 1) parts_and_patterns_gpu_draw_motion_mesh(100, identity16, mat16, 16, 200, false, 0, identity16);
    else parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0);
    reset_frame_counters();
    if (!frame) g_mock.fail_create_texture_at = 1;
    assert(parts_and_patterns_gpu_end_frame());
    assert(g_mock.draw_indexed_calls == (frame == 1 ? 2 : 1));
    assert(g_mock.draw_primitives_calls == 1);
    assert((g_gpu.temporal_depth.texture != NULL) == (frame >= 1 && frame <= 3));
    if (frame == 1 || frame == 2) {
      assert(g_gpu.velocity && g_gpu.velocity->w == 320 && g_gpu.velocity->h == 240);
      assert(g_mock.render_pass_count == 3 && g_mock.bound_pipelines[1] == g_gpu.motion_pipeline);
    } else {
      assert(!g_gpu.velocity && !g_gpu.motion_draws && g_mock.render_pass_count == 2);
    }
  }
  // A reactive pass replays only transparent draws, preserves the normal
  // instance savings and releases its target when no camera needs it.
  for (int frame = 0; frame < 3; frame++) {
    assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights208));
    if (frame == 0) parts_and_patterns_gpu_set_reactive_view();
    if (frame == 1) parts_and_patterns_gpu_set_temporal_view(true, stable);
    parts_and_patterns_gpu_set_render_scale(0.5f, false);
    parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0);
    for (int i = 0; i < 2; i++) {
      parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND);
    }
    reset_frame_counters();
    assert(parts_and_patterns_gpu_end_frame());
    assert(parts_and_patterns_gpu_saved_draws() == 1);
    assert(g_mock.draw_indexed_calls == (frame == 2 ? 2 : 3));
    assert((g_gpu.velocity != NULL) == (frame == 1));
    if (frame == 2) assert(!g_gpu.reactive);
    else assert(g_gpu.reactive && g_gpu.reactive->w == 320 && g_gpu.reactive->h == 240);
  }
  // TAA skips empty motion passes, uses RG16F for dynamic-only motion, and fuses
  // display composition unless bloom, scaling, FXAA or AgX require a separate pass.
  float taa_data[54] = {0};
  memcpy(taa_data, identity16, sizeof(float) * 16);
  memcpy(taa_data + 16, identity16, sizeof(float) * 16);
  memcpy(taa_data + 36, identity16, sizeof(float) * 16);
  taa_data[33] = 1.0f;
  taa_data[34] = 0.875f;
  for (int frame = 0; frame < 4; frame++) {
    assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights208));
    parts_and_patterns_gpu_set_taa(taa_data);
    parts_and_patterns_gpu_set_render_scale(frame == 3 ? 0.5f : 1.0f, false);
    parts_and_patterns_gpu_set_camera_post_fx(frame == 2 ? 0.5f : 0.0f, 1.0f, 1.0f, 1.0f, PARTS_AND_PATTERNS_TONEMAP_ACES, false);
    if (frame == 1) parts_and_patterns_gpu_draw_motion_mesh(100, identity16, mat16, 16, 200, false, 0, identity16);
    else parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0);
    reset_frame_counters();
    assert(parts_and_patterns_gpu_end_frame());
    if (frame == 0) {
      assert(!g_gpu.velocity && g_mock.render_pass_count == 2 && g_mock.bound_pipelines[1] == g_gpu.taa_composite_pipeline);
    } else if (frame == 1) {
      assert(g_gpu.velocity && g_gpu.velocity_format == SDL_GPU_TEXTUREFORMAT_R16G16_FLOAT);
      assert(g_mock.render_pass_count == 3 && g_mock.bound_pipelines[1] == g_gpu.motion_pipeline_rg16 &&
             g_mock.bound_pipelines[2] == g_gpu.taa_composite_pipeline);
    } else if (frame == 2) {
      assert(!g_gpu.velocity && g_mock.bound_pipelines[1] == g_gpu.taa_pipeline);
    } else {
      assert(!g_gpu.velocity && g_gpu.post_w == 320 && g_gpu.post_h == 240);
      assert(g_gpu.history[0].w[0] == 640 && g_gpu.history[0].h[0] == 480);
      assert(g_mock.render_pass_count == 2 && g_mock.bound_pipelines[1] == g_gpu.taau_composite_pipeline);
    }
  }
  // Verify per-camera and render-target TAA history slots and automatic release on removal.
  assert(parts_and_patterns_gpu_create_render_texture(301, 256, 128));
  float taa_rt[54] = {0};
  ((uint32_t *)taa_rt)[32] = 2u;
  taa_rt[34] = 0.875f;
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights208));
  assert(parts_and_patterns_gpu_set_camera_target(301));
  parts_and_patterns_gpu_set_taa(taa_rt);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0);
  assert(parts_and_patterns_gpu_begin_camera(true, 0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_set_taa(taa_data);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0);
  reset_frame_counters();
  assert(parts_and_patterns_gpu_end_frame());
  assert(g_gpu.taa_target_pipeline && g_gpu.history[0].color[0] && g_gpu.history[1].color[0]);
  assert(g_gpu.history[1].target_id == 301 && g_gpu.history[1].w[0] == 256 && g_gpu.history[1].h[0] == 128);
  // Drop render-target TAA on next frame: only its slot is released while window camera keeps history.
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights208));
  parts_and_patterns_gpu_set_taa(taa_data);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0);
  assert(parts_and_patterns_gpu_end_frame());
  assert(g_gpu.history[0].color[0] && !g_gpu.history[1].color[0]);
  parts_and_patterns_gpu_delete_texture(301);
  // Verify the full atlas and resolve path with a single caster.
  lights208[211] = 1;
  lights208[228] = 10;
  viewports = 0;
  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, true, 0u);
  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(viewports == 10 && g_mock.draw_indexed_calls == 11);
  assert(g_mock.bound_pipelines[10] == g_gpu.ms_pbr[0]);
  assert(g_gpu.ms_color && g_gpu.ms_depth);
  SDL_GPUTexture *old_ms = g_gpu.ms_color;
  SDL_GPUColorTargetInfo color = { .load_op = SDL_GPU_LOADOP_CLEAR };
  SDL_GPUDepthStencilTargetInfo depth = {0};
  g_mock.fail_create_texture_at = 2;
  assert(!attach_msaa(111, 113, &color, &depth));
  assert(g_gpu.ms_color == old_ms && !color.texture && !depth.texture);
  assert(attach_msaa(111, 113, &color, &depth));
  assert(color.store_op == SDL_GPU_STOREOP_RESOLVE && depth.texture == g_gpu.ms_depth);
  lights208[211] = lights208[228] = 0;
  // Camera 0 (clear=true, direct): opaque single, opaque double, blend single, blend double, shadow-only
  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, true, 0u);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, true, PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND | PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, true, PARTS_AND_PATTERNS_DRAW_FLAG_SHADOW_ONLY);

  // Camera 1 (clear=false overlay, with Bloom active!)
  assert(parts_and_patterns_gpu_begin_camera(false, 0, 0, 0, 0, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_set_camera_post_fx(0.4f, 1.0f, 1.2f, 0.8f, PARTS_AND_PATTERNS_TONEMAP_REINHARD, false);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED);

  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_mock.submitted_cmds == 1);
  // Camera 0: shadow pass (CLEAR) + main pass (CLEAR) = 2 passes
  // Camera 1 (bloom): HDR pass (CLEAR) + extract + 4 blur + composite overlay (LOAD) = 7 passes
  // Total = 9 passes
  assert(g_mock.render_pass_count == 9);
  assert(g_mock.pass_load_ops[1] == SDL_GPU_LOADOP_CLEAR);
  assert(g_mock.pass_load_ops[8] == SDL_GPU_LOADOP_LOAD);
  // Shadow casters: 3 draws (opaque single, opaque double, shadow-only); Main cam0: 4 draws; HDR cam1: 1 draw => 8 indexed draws
  assert(g_mock.draw_indexed_calls == 8);
  // Fullscreen bloom passes: extract + 4 blur + composite = 6 DrawGPUPrimitives calls (3 verts each)
  assert(g_mock.draw_primitives_calls == 6);

  // Verify pipeline selection happened for all 4 PBR swapchain variants + shadow double + post overlay
  bool saw_opaque_cull = false, saw_opaque_dbl = false, saw_blend_cull = false, saw_blend_dbl = false, saw_shadow_dbl = false, saw_post_overlay = false;
  for (int i = 0; i < g_mock.bound_pipeline_count; i++) {
    if (g_mock.bound_pipelines[i] == g_gpu.pbr_pipeline) saw_opaque_cull = true;
    if (g_mock.bound_pipelines[i] == g_gpu.pbr_opaque_double) saw_opaque_dbl = true;
    if (g_mock.bound_pipelines[i] == g_gpu.pbr_blend_cull) saw_blend_cull = true;
    if (g_mock.bound_pipelines[i] == g_gpu.pbr_blend_double) saw_blend_dbl = true;
    if (g_mock.bound_pipelines[i] == g_gpu.shadow_pipeline_double) saw_shadow_dbl = true;
    if (g_mock.bound_pipelines[i] == g_gpu.post_composite_overlay_pipeline) saw_post_overlay = true;
  }
  assert(saw_opaque_cull && saw_opaque_dbl && saw_blend_cull && saw_blend_dbl && saw_shadow_dbl && saw_post_overlay);

  // Mid-frame deletion safety: deleting a mesh/texture queued for draw must clear pending pointers safely
  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, identity16, identity16, cam4, lights208, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 200, false, 0u);
  int bufs_before = g_mock.live_buffers;
  int texs_before = g_mock.live_textures;
  assert(parts_and_patterns_gpu_delete_mesh(100));
  assert(parts_and_patterns_gpu_delete_texture(200));
  assert(g_mock.live_buffers == bufs_before - 2);
  assert(g_mock.live_textures == texs_before - 1);
  // Deleting again returns false
  assert(!parts_and_patterns_gpu_delete_mesh(100));
  assert(!parts_and_patterns_gpu_delete_texture(200));
  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_mock.submitted_cmds == 1);
  assert(g_mock.draw_indexed_calls == 0); // deleted mesh safely skipped

  parts_and_patterns_gpu_shutdown();
  assert(g_mock.live_buffers == 0 && g_mock.live_textures == 0 && g_mock.live_transfer_buffers == 0 && g_mock.live_pipelines == 0 && g_mock.live_shaders == 0 && g_mock.live_cmds == 0);
}

static void test_staged_uploads(SDL_Window *win) {
  memset(&g_mock, 0, sizeof(g_mock));
  assert(parts_and_patterns_gpu_init(win));
  const float vertices[24] = {0};
  const uint32_t indices[3] = {0, 1, 2};
  const uint8_t pixels[3 * 7 * 4] = {0};
  reset_frame_counters();
  mipmaps = 0;
  assert(parts_and_patterns_gpu_begin_uploads());
  assert(!parts_and_patterns_gpu_begin_uploads());
  assert(parts_and_patterns_gpu_upload_mesh(1, vertices, 24, indices, 3));
  assert(parts_and_patterns_gpu_upload_texture(1, 3, 7, pixels));
  assert(parts_and_patterns_gpu_upload_texture(2, 3, 7, pixels));
  assert(!parts_and_patterns_gpu_upload_texture(2, 3, 7, pixels));
  assert(!parts_and_patterns_gpu_delete_texture(2));
  assert(g_mock.submitted_cmds == 0 && g_mock.live_transfer_buffers == 1);
  assert(parts_and_patterns_gpu_end_uploads(true));
  assert(g_mock.submitted_cmds == 1 && g_mock.copy_pass_count == 1 && mipmaps == 2);
  SDL_GPUTexture *old = find_tex_slot(1, false)->texture;
  SDL_GPUBuffer *vb = find_mesh_slot(1, false)->vertex_buf;
  assert(parts_and_patterns_gpu_begin_uploads());
  assert(parts_and_patterns_gpu_upload_mesh(1, vertices, 24, indices, 3));
  assert(parts_and_patterns_gpu_upload_texture(1, 3, 7, pixels));
  assert(parts_and_patterns_gpu_upload_texture(3, 3, 7, pixels));
  g_mock.fail_submit_cmd_at = 1;
  assert(!parts_and_patterns_gpu_end_uploads(true));
  assert(find_tex_slot(1, false)->texture == old && find_mesh_slot(1, false)->vertex_buf == vb);
  assert(!find_tex_slot(3, false) && g_mock.live_transfer_buffers == 0);
  assert(parts_and_patterns_gpu_begin_uploads());
  assert(parts_and_patterns_gpu_upload_texture(3, 3, 7, pixels));
  assert(!parts_and_patterns_gpu_end_uploads(false));
  assert(!find_tex_slot(3, false));
  parts_and_patterns_gpu_shutdown();
  assert(!g_mock.live_buffers && !g_mock.live_textures && !g_mock.live_transfer_buffers && !samplers);
}

static void test_render_targets(SDL_Window *win) {
  memset(&g_mock, 0, sizeof(g_mock));
  assert(parts_and_patterns_gpu_init(win));
  int initial = g_mock.live_textures;
  assert(!parts_and_patterns_gpu_create_render_texture(0, 20, 20));
  assert(!parts_and_patterns_gpu_create_render_texture(1, 8193, 1));
  assert(parts_and_patterns_gpu_create_render_texture(1, 128, 64));
  GpuTexSlot *slot = find_tex_slot(1, false);
  assert(slot && slot->depth && slot->width == 128 && slot->height == 64);
  SDL_GPUTexture *original = slot->texture;
  g_mock.fail_create_texture_at = 2;
  assert(!parts_and_patterns_gpu_create_render_texture(1, 64, 32));
  assert(slot->texture == original && g_mock.live_textures == initial + 2);
  assert(parts_and_patterns_gpu_begin_uploads());
  assert(parts_and_patterns_gpu_create_render_texture(1, 64, 32));
  assert(!parts_and_patterns_gpu_end_uploads(false));
  assert(slot->texture == original && g_mock.live_textures == initial + 2);
  const float data[16] = {0};
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, data, data, data, data));
  assert(!parts_and_patterns_gpu_set_camera_target(3));
  assert(g_gpu.camera_count == 0);
  assert(parts_and_patterns_gpu_begin_camera(false, 0, 0, 0, 1, data, data, data, data, 16));
  assert(parts_and_patterns_gpu_set_camera_target(1));
  assert(!parts_and_patterns_gpu_delete_texture(1));
  // The second sampler aliases the active color attachment. Reject before queuing.
  assert(find_mesh_slot(15, true));
  PPDraw *custom = calloc(1, sizeof(*custom));
  assert(custom);
  custom->slots[1] = 2;
  custom->slots[6] = 15;
  custom->slots[10] = 1;
  assert(!pp_queue_draw(custom, data, NULL));
  assert(g_gpu.draw_count == 0);
  custom->slots[10] = 2;
  assert(pp_queue_draw(custom, data, NULL));
  assert(parts_and_patterns_gpu_begin_camera(false, 0, 0, 0, 1, data, data, data, data, 16));
  assert(parts_and_patterns_gpu_set_camera_target(1));
  assert(g_gpu.cameras[0].clear_color_target && !g_gpu.cameras[1].clear_color_target);
  reset_frame_counters();
  parts_and_patterns_gpu_end_frame();
  assert(g_mock.render_pass_count == 2 && g_mock.submitted_cmds == 1);
  assert(parts_and_patterns_gpu_delete_texture(1) && g_mock.live_textures == initial);
  parts_and_patterns_gpu_shutdown();
  assert(!g_mock.live_textures);
}

typedef struct MockReconState {
  int init_calls;
  int reconstruct_calls;
  int shutdown_calls;
  int return_code;
  PartsAndPatternsGpuDeviceInfo last_device;
  PartsAndPatternsReconstructionFrame last_frame;
} MockReconState;

static int mock_recon_init(void *user_data, const PartsAndPatternsGpuDeviceInfo *device) {
  MockReconState *st = (MockReconState *)user_data;
  st->init_calls++;
  st->last_device = *device;
  return 0;
}

static int mock_recon_run(void *user_data, const PartsAndPatternsReconstructionFrame *frame) {
  MockReconState *st = (MockReconState *)user_data;
  st->reconstruct_calls++;
  st->last_frame = *frame;
  return st->return_code;
}

static void mock_recon_shutdown(void *user_data) {
  MockReconState *st = (MockReconState *)user_data;
  st->shutdown_calls++;
}

static void test_reconstruction_plugin_hook(SDL_Window *win) {
  reset_frame_counters();
  assert(parts_and_patterns_gpu_init(win));
  const float verts[8 * 3] = { 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1 };
  const uint32_t idx[3] = { 0, 1, 2 };
  assert(parts_and_patterns_gpu_upload_mesh(100, verts, 3, idx, 3));
  float identity16[16] = { 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1 };
  float cam4[4] = { 0, 0, 5, 1 };
  float lights[PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS] = {0};
  float mat16[16] = { 1,1,1,1, 0, 0.5f, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 };
  float taa_data[54] = {0};
  memcpy(taa_data, identity16, sizeof(identity16));
  memcpy(taa_data + 16, identity16, sizeof(identity16));
  memcpy(taa_data + 36, identity16, sizeof(identity16));
  ((uint32_t *)taa_data)[32] = 7u;
  taa_data[34] = 0.875f;
  taa_data[35] = 0.25f;
  taa_data[52] = 0.002f;
  taa_data[53] = -0.004f;

  MockReconState st = {0};
  PartsAndPatternsReconstructionVtable vtable = {
    .struct_size = sizeof(vtable),
    .abi_version = PARTS_AND_PATTERNS_RECONSTRUCTION_ABI_VERSION,
    .user_data = &st,
    .init = mock_recon_init,
    .reconstruct = mock_recon_run,
    .shutdown = mock_recon_shutdown
  };
  g_mock_recon_cap = &vtable;

  // 1. Plugin returns 0: reconstructs 0.5x scaled HDR into 640x480 recon_output and bypasses built-in TAAU.
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights));
  parts_and_patterns_gpu_set_taa(taa_data);
  parts_and_patterns_gpu_set_render_scale(0.5f, false);
  parts_and_patterns_gpu_set_camera_post_fx(0.0f, 1.0f, 1.75f, 1.0f, PARTS_AND_PATTERNS_TONEMAP_ACES, false);
  parts_and_patterns_gpu_draw_motion_mesh(100, identity16, mat16, 16, 0, false, 0, identity16);
  reset_frame_counters();
  assert(parts_and_patterns_gpu_end_frame());
  assert(st.init_calls == 1 && st.reconstruct_calls == 1);
  assert(st.last_device.backend == PARTS_AND_PATTERNS_GPU_BACKEND_VULKAN);
  assert(st.last_device.sdl_device == g_gpu.device);
  assert(strcmp(st.last_device.device_name, "MockGPU") == 0);
  assert(st.last_frame.camera_id == 7u && st.last_frame.target_id == 0u);
  assert(st.last_frame.render_width == 320 && st.last_frame.render_height == 240);
  assert(st.last_frame.output_width == 640 && st.last_frame.output_height == 480);
  assert(st.last_frame.exposure == 1.75f && st.last_frame.sharpness == 0.25f);
  assert(st.last_frame.color.sdl_texture == g_gpu.hdr_color_tex);
  assert(st.last_frame.depth.sdl_texture == g_gpu.temporal_depth.texture);
  assert(st.last_frame.motion.sdl_texture == g_gpu.velocity);
  assert(st.last_frame.output.sdl_texture == g_gpu.recon_output);
  assert((st.last_frame.flags & PARTS_AND_PATTERNS_RECON_FLAG_RESET) != 0);
  assert((st.last_frame.flags & PARTS_AND_PATTERNS_RECON_FLAG_HAS_MOTION) != 0);
  assert(!g_gpu.taau_composite_pipeline && !g_gpu.taa_composite_pipeline);

  // 2. Plugin declines (returns -1): falls back cleanly to built-in TAAU and releases recon_output.
  st.return_code = -1;
  assert(parts_and_patterns_gpu_begin_frame(0, 0, 0, 1, identity16, identity16, cam4, lights));
  parts_and_patterns_gpu_set_taa(taa_data);
  parts_and_patterns_gpu_set_render_scale(0.5f, false);
  parts_and_patterns_gpu_draw_mesh_ex(100, identity16, mat16, 16, 0, false, 0);
  assert(parts_and_patterns_gpu_end_frame());
  assert(st.reconstruct_calls == 2 && g_gpu.taau_composite_pipeline != NULL && g_gpu.recon_output == NULL);

  parts_and_patterns_gpu_shutdown();
  assert(st.shutdown_calls == 1);
  g_mock_recon_cap = NULL;
  assert(!g_mock.live_textures);
}

static void test_sprite_pipeline_routing(SDL_Window *win) {
  memset(&g_mock, 0, sizeof(g_mock));
  assert(parts_and_patterns_gpu_init(win));
  for (unsigned t = 0; t < 3; t++) {
    for (unsigned a = 0; a < 2; a++) {
      assert(g_gpu.sprite_pipelines[t][a] != NULL);
    }
  }

  float verts[24] = { 0 };
  uint32_t indices[3] = { 0, 1, 2 };
  uint8_t px[16] = { 255 };
  assert(parts_and_patterns_gpu_upload_mesh(10, verts, 24, indices, 3));
  assert(parts_and_patterns_gpu_upload_texture(20, 2, 2, px));
  assert(parts_and_patterns_gpu_upload_texture(21, 2, 2, px));
  uint8_t px4x2[4 * 2 * 4] = { 255 };
  assert(parts_and_patterns_gpu_upload_texture(23, 4, 2, px4x2));
  assert(parts_and_patterns_gpu_create_render_texture(22, 8, 8));

  const float id[16] = { 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1 };
  const float cam4[4] = { 0, 0, 5, 1 };
  float lights[PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS] = { 0 };
  lights[12] = 1.0f;
  lights[13] = 1.0f;
  lights[14] = (float)PARTS_AND_PATTERNS_TONEMAP_ACES;

  // 1. Packed drawSprites: alpha + additive on swapchain bind 1 sampler, 0 storage buffers, 0 material UBO pushes.
  float packed[48] = { 0 };
  memcpy(packed, id, sizeof(id));
  packed[16] = packed[17] = packed[18] = packed[19] = 1.0f;
  packed[22] = packed[23] = 1.0f;
  memcpy(packed + 24, id, sizeof(id));
  packed[40] = packed[41] = packed[42] = packed[43] = 1.0f;
  packed[46] = packed[47] = 1.0f;
  const uint32_t spr_flags = PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED | PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND;
  uint32_t meta[4] = { 20, spr_flags, 20, spr_flags | PARTS_AND_PATTERNS_DRAW_FLAG_ADDITIVE };

  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, id, id, cam4, lights, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_draw_sprites(10, 2, packed, meta);
  reset_frame_counters();
  assert(parts_and_patterns_gpu_end_frame());
  assert(g_mock.bound_pipeline_count == 2);
  assert(g_mock.bound_pipelines[0] == g_gpu.sprite_pipelines[0][0]);
  assert(g_mock.bound_pipelines[1] == g_gpu.sprite_pipelines[0][1]);
  assert(g_mock.vertex_storage_binds == 0);
  assert(g_mock.sampler_bind_count == 2 && g_mock.sampler_bind_counts[0] == 1 && g_mock.sampler_bind_counts[1] == 1);
  // Only the single camera lights push (slot 0); zero material pushes (slot 1).
  assert(g_mock.frag_uniform_count == 1 && g_mock.frag_uniform_slots[0] == 0);
  // Camera view_proj pushed once to VS slot 0 (full 144 bytes); half_texel pushed to VS slot 1 per pipeline/tex bind.
  assert(g_mock.vert_uniform_count == 3);
  assert(g_mock.vert_uniform_slots[0] == 0 && g_mock.vert_uniform_lengths[0] == sizeof(g_gpu.cameras[0].vs_uniform));
  assert(g_mock.vert_uniform_slots[1] == 1 && g_mock.vert_uniform_lengths[1] == 16);
  assert(g_mock.vert_uniform_first4[1][0] == 0.25f && g_mock.vert_uniform_first4[1][1] == 0.25f);
  assert(g_mock.vert_uniform_slots[2] == 1 && g_mock.vert_uniform_lengths[2] == 16);
  assert(g_mock.vert_uniform_first4[2][0] == 0.25f && g_mock.vert_uniform_first4[2][1] == 0.25f);

  // 2. HDR (via FXAA) and MSAA route to sprite_pipelines[1][*] and sprite_pipelines[2][*].
  for (int mode = 0; mode < 2; mode++) {
    lights[211] = mode ? 1.0f : 0.0f;
    assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, id, id, cam4, lights, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
    if (!mode) parts_and_patterns_gpu_set_camera_post_fx(0, 1, 1, 1, PARTS_AND_PATTERNS_TONEMAP_ACES, true);
    parts_and_patterns_gpu_draw_sprites(10, 2, packed, meta);
    reset_frame_counters();
    assert(parts_and_patterns_gpu_end_frame());
    int target = mode ? 2 : 1;
    assert(g_mock.bound_pipelines[0] == g_gpu.sprite_pipelines[target][0]);
    assert(g_mock.bound_pipelines[1] == g_gpu.sprite_pipelines[target][1]);
    assert(g_mock.vertex_storage_binds == 0);
  }
  lights[211] = 0.0f;

  // 3. Fallback conditions stay on PBR and transitions sprite -> PBR -> sprite rebind cleanly.
  float spr_mat[24] = { 1,1,1,1,  0,0,0,0,  1,1,0,1,  0,0,1,1,  0,0,-2,0,  0,0,0,0 };
  float emissive_mat[24]; memcpy(emissive_mat, spr_mat, sizeof(spr_mat)); emissive_mat[4] = 0.5f;
  float lit_mat[24]; memcpy(lit_mat, spr_mat, sizeof(spr_mat)); lit_mat[9] = 0.0f;
  float mask_mat[24]; memcpy(mask_mat, spr_mat, sizeof(spr_mat)); mask_mat[18] = 0.5f;
  float map_mat[24]; memcpy(map_mat, spr_mat, sizeof(spr_mat));
  uint32_t map_id = 21;
  memcpy(map_mat + 20, &map_id, sizeof(map_id));

  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, id, id, cam4, lights, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_draw_mesh_ex(10, id, spr_mat, 24, 20, false, spr_flags);       // sprite
  parts_and_patterns_gpu_draw_mesh_ex(10, id, spr_mat, 24, 22, false, spr_flags);       // depth tex -> PBR (material[11]==3)
  parts_and_patterns_gpu_draw_mesh_ex(10, id, emissive_mat, 24, 20, false, spr_flags);  // emissive -> PBR
  parts_and_patterns_gpu_draw_mesh_ex(10, id, lit_mat, 24, 20, false, spr_flags);       // lit -> PBR
  parts_and_patterns_gpu_draw_mesh_ex(10, id, mask_mat, 24, 20, false, spr_flags);      // mask -> PBR
  parts_and_patterns_gpu_draw_mesh_ex(10, id, map_mat, 24, 20, false, spr_flags);       // PBR map -> PBR
  parts_and_patterns_gpu_draw_mesh_ex(10, id, spr_mat, 24, 20, false, spr_flags);       // back to sprite (2x2)
  parts_and_patterns_gpu_draw_mesh_ex(10, id, spr_mat, 24, 23, false, spr_flags);       // non-square sprite (4x2)
  parts_and_patterns_gpu_draw_mesh_ex(10, id, spr_mat, 24, 0, false, spr_flags);        // white fallback (1x1)
  reset_frame_counters();
  assert(parts_and_patterns_gpu_end_frame());
  assert(g_mock.bound_pipeline_count == 3);
  assert(g_mock.bound_pipelines[0] == g_gpu.sprite_pipelines[0][0]);
  assert(g_mock.bound_pipelines[1] == g_gpu.pbr_blend_double);
  assert(g_mock.bound_pipelines[2] == g_gpu.sprite_pipelines[0][0]);
  assert(g_mock.vertex_storage_binds == 5);
  assert(g_mock.sampler_bind_counts[0] == 1);
  assert(g_mock.sampler_bind_counts[1] == 7);
  assert(g_mock.sampler_bind_counts[g_mock.sampler_bind_count - 1] == 1);
  // VS slot 0 is pushed once with full cam->vs_uniform; sprite draws only touch VS slot 1 (16 bytes).
  assert(g_mock.vert_uniform_count == 5);
  assert(g_mock.vert_uniform_slots[0] == 0 && g_mock.vert_uniform_lengths[0] == sizeof(g_gpu.cameras[0].vs_uniform));
  assert(g_mock.vert_uniform_slots[1] == 1 && g_mock.vert_uniform_first4[1][0] == 0.25f && g_mock.vert_uniform_first4[1][1] == 0.25f);
  assert(g_mock.vert_uniform_slots[2] == 1 && g_mock.vert_uniform_first4[2][0] == 0.25f && g_mock.vert_uniform_first4[2][1] == 0.25f);
  assert(g_mock.vert_uniform_slots[3] == 1 && g_mock.vert_uniform_first4[3][0] == 0.125f && g_mock.vert_uniform_first4[3][1] == 0.25f);
  assert(g_mock.vert_uniform_slots[4] == 1 && g_mock.vert_uniform_first4[4][0] == 0.5f && g_mock.vert_uniform_first4[4][1] == 0.5f);

  // 4. Skinned draw with sprite flags stays on PBR and must not merge with an unskinned sprite.
  float influences[24] = { 0 };
  for (int i = 0; i < 3; i++) influences[i * 8 + 4] = 1;
  influences[0] = 1;
  assert(parts_and_patterns_gpu_upload_skinned(11, verts, 24, indices, 3, influences));
  float pose[32] = { 0 };
  assert(parts_and_patterns_gpu_begin_frame_lights(0, 0, 0, 1, id, id, cam4, lights, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS));
  parts_and_patterns_gpu_draw_mesh_ex(11, id, spr_mat, 24, 20, false, spr_flags);
  assert(parts_and_patterns_gpu_draw_skinned(11, id, spr_mat, 24, 20, false, spr_flags, pose, 32));
  reset_frame_counters();
  assert(parts_and_patterns_gpu_end_frame());
  assert(g_mock.bound_pipeline_count == 2);
  assert(g_mock.bound_pipelines[0] == g_gpu.sprite_pipelines[0][0]);
  assert(g_mock.bound_pipelines[1] == g_gpu.pbr_blend_double);
  assert(g_mock.draw_indexed_calls == 2 && g_mock.instances == 2 && g_mock.vertex_storage_binds == 1);

  parts_and_patterns_gpu_shutdown();
  assert(g_mock.live_pipelines == 0 && g_mock.live_shaders == 0 && g_mock.live_textures == 0 && g_mock.live_buffers == 0);
}

int main(void) {
  SDL_Window win = { .id = 1 };
  supported = SDL_GPU_SHADERFORMAT_MSL;
  no_d32 = true;
  assert(parts_and_patterns_gpu_init(&win));
  assert(g_gpu.depth_format == SDL_GPU_TEXTUREFORMAT_D24_UNORM && samplers == 4);
  assert(g_gpu.repeat_sampler->enable_anisotropy && g_gpu.shadow_sampler->enable_compare);
  parts_and_patterns_gpu_shutdown();
  supported = SDL_GPU_SHADERFORMAT_DXIL;
  assert(parts_and_patterns_gpu_init(&win));
  parts_and_patterns_gpu_shutdown();
  no_depth = true;
  assert(!parts_and_patterns_gpu_init(&win));
  no_d32 = no_depth = false;
  supported = 0;
  assert(!parts_and_patterns_gpu_init(&win));
  supported = SDL_GPU_SHADERFORMAT_SPIRV;
  assert(samplers == 0);
  test_staged_uploads(&win);
  test_render_targets(&win);
  test_checked_arithmetic();
  test_white_texture_protection_and_texture_faults(&win);
  test_mesh_upload_faults_and_atomic_replacement(&win);
  test_gizmo_append_ui_stride_and_pass_faults(&win);
  test_delete_multicam_pipelines_and_post_fx(&win);
  test_sprite_pipeline_routing(&win);
  test_reconstruction_plugin_hook(&win);
  printf("ALL GPU RENDERER SAFETY TESTS PASSED\n");
  return 0;
}
