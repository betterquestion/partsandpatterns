#include "parts_and_patterns_gpu.h"
#include "parts_and_patterns_plugin_loader.h"
#include "shaders_embed.h"
#include "gpu_profile.h"
#include "gpu_capture.h"
#include "gpu_programs.h"
#ifdef PP_VULKAN_TIMESTAMPS
#include "vulkan_timestamps.h"
#endif

#ifdef PP_VULKAN_FP16
#include <vulkan/vulkan_core.h>
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_GPU_MESHES 1024
#define MAX_GPU_TEXTURES 512
typedef struct Instance { float model[16], tint[4], rect[4], skin[4]; } Instance;
#define MAX_FRAME_CAMERAS 16
#define MAX_UI_BATCHES 256
#define SHADOW_MAP_SIZE 2048

// Offsets in the packed LightUniforms shared by gpu.ts and pbr.wgsl.
enum {
  ENVIRONMENT_ID = 208, ENVIRONMENT_INTENSITY = 209, CAMERA_MSAA = 211,
  SHADOW_COUNT = 228, SHADOW_GRID = 229, POINT_SHADOW = 230, SPOT_SHADOW = 231,
  CASCADE_ENDS = 232, FRAME_TIME = 239, SHADOW_MATRICES = 240
};

#include "gpu_uploads.h"

typedef struct PendingMeshDraw {
  PPDraw *custom;
  uint32_t joint_start, joint_count;
  uint32_t mesh_id;
  uint32_t base_tex_id;
  bool cast_shadows;
  uint32_t flags;
  GpuMeshSlot *mesh_slot;
  GpuTexSlot *tex_slot;
  GpuTexSlot *maps[4];
  float model[16];
  float material[PARTS_AND_PATTERNS_GPU_MATERIAL_FLOATS];
} PendingMeshDraw;

typedef struct MotionDraw {
  uint32_t index;
  float previous[16];
} MotionDraw;

typedef struct PendingCameraPass {
  enum { VIEW_SCENE, VIEW_DEPTH, VIEW_MOTION, VIEW_REACTIVE } view;
  float stable_matrices[32];
  float reproject[16];
  float jitter_ndc[2];
  bool taa, reuse;
  uint32_t camera_id;
  float history_weight, sharpness;
  GpuTexSlot *target;
  bool clear_color_target;
  bool has_shadow_casters, msaa;
  float clear_color[4];
  float frame[12]; // camera position.xyz, time, viewport.xy, inverse viewport.xy, jitter.xy (px), jitter_ndc.xy
  float vs_uniform[36]; // view_proj (16) + light_view_proj (16) + camera_pos (4)
  float fs_lights[PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS];
  // [0]=bloom_intensity, [1]=bloom_threshold, [2]=exposure, [3]=saturation, [4]=tonemap_mode
  float post_fx[5];
  bool fxaa;
  float render_scale;
  bool fsr1;
  uint32_t draw_start;
  uint32_t draw_count;
} PendingCameraPass;

typedef struct PendingUiBatch {
  uint32_t tex_id;
  uint32_t vertex_offset;
  uint32_t vertex_count;
} PendingUiBatch;

typedef struct DepthTarget {
  SDL_GPUTexture *texture;
  uint32_t width, height;
} DepthTarget;

typedef struct TaaHistory {
  uint32_t camera_id;
  uint32_t target_id;
  SDL_GPUTexture *color[2];
  uint32_t w[2], h[2];
  bool used;
} TaaHistory;

typedef struct GpuState {
  SDL_Window *window;
  SDL_GPUDevice *device;
  FrameCapture capture;
  bool batching;
  // Swapchain-targeting PBR pipelines
  SDL_GPUGraphicsPipeline *pbr_pipeline;          // opaque, cull back
  SDL_GPUGraphicsPipeline *pbr_opaque_double;     // opaque, cull none
  SDL_GPUGraphicsPipeline *pbr_blend_cull;        // blend, depth_write=false, cull back
  SDL_GPUGraphicsPipeline *pbr_blend_double;      // blend, depth_write=false, cull none
  // HDR offscreen-targeting PBR pipelines (used when bloom is active)
  SDL_GPUGraphicsPipeline *pbr_hdr_opaque_cull;
  SDL_GPUGraphicsPipeline *pbr_hdr_opaque_double;
  SDL_GPUGraphicsPipeline *pbr_hdr_blend_cull;
  SDL_GPUGraphicsPipeline *pbr_hdr_blend_double;
  SDL_GPUGraphicsPipeline *additive[3][2]; // swapchain, HDR or MSAA, then culling mode
  SDL_GPUGraphicsPipeline *sprite_pipelines[3][2]; // swapchain, HDR or MSAA, then alpha/additive
  // Shadow, Gizmo, UI, Post-FX pipelines
  SDL_GPUGraphicsPipeline *gizmo_pipeline;
  SDL_GPUGraphicsPipeline *shadow_pipeline;
  SDL_GPUGraphicsPipeline *shadow_pipeline_double;
  SDL_GPUGraphicsPipeline *ui_pipeline;
  SDL_GPUGraphicsPipeline *easu, *rcas, *rcas_overlay;
  SDL_GPUGraphicsPipeline *post_hdr_pipeline;
  SDL_GPUGraphicsPipeline *post_sdr_pipeline;
  SDL_GPUGraphicsPipeline *post_composite_pipeline;
  SDL_GPUGraphicsPipeline *post_composite_overlay_pipeline;

  DepthTarget window_depth, scaled_depth, temporal_depth;
  MotionDraw *motion_draws;
  uint32_t motion_count, motion_capacity;
  SDL_GPUGraphicsPipeline *taa_pipeline, *taa_composite_pipeline, *taa_target_pipeline;
  SDL_GPUGraphicsPipeline *taau_pipeline, *taau_composite_pipeline;
  TaaHistory history[MAX_FRAME_CAMERAS];
  const PartsAndPatternsReconstructionVtable *recon_plugin;
  bool recon_initialized;
  bool recon_failed;
  SDL_GPUTexture *recon_output;
  uint32_t recon_w, recon_h;
  SDL_GPUTexture *reactive;
  uint32_t reactive_w, reactive_h;
  SDL_GPUTextureFormat reactive_format;
  SDL_GPUTexture *velocity;
  uint32_t velocity_w, velocity_h;
  SDL_GPUTextureFormat velocity_format;
  SDL_GPUGraphicsPipeline *motion_pipeline, *motion_pipeline_rg16, *inspect_pipeline, *reactive_opaque, *reactive_pbr[6];
  SDL_GPUTexture *white_texture;
  SDL_GPUSampler *repeat_sampler;
  SDL_GPUSampler *clamp_sampler;
  SDL_GPUSampler *nearest_sampler;
  SDL_GPUSampler *shadow_sampler;
  SDL_GPUShaderFormat shader_format;
  SDL_GPUTexture *shadow_depth_tex;
  SDL_GPUTexture *hdr_color_tex;
  bool fp16;
  SDL_GPUTexture *fsr_input, *fsr_output;
  uint32_t fsr_w, fsr_h, fsr_out_w, fsr_out_h;
  SDL_GPUTexture *ms_color, *ms_depth;
  uint32_t ms_width, ms_height;
  SDL_GPUGraphicsPipeline *ms_pbr[4], *ms_gizmo, *hdr_gizmo;
  bool supports_msaa;
  SDL_GPUTexture *bloom_tex_a;
  SDL_GPUTexture *bloom_tex_b;
  SDL_GPUTextureFormat depth_format;
  SDL_GPUTextureFormat hdr_format;
  uint32_t post_w;
  uint32_t post_h;

  GpuMeshSlot meshes[MAX_GPU_MESHES];
  int mesh_high_water;
  GpuTexSlot textures[MAX_GPU_TEXTURES];
  int tex_high_water;

  // Dynamic gizmo buffer + persistent transfer buffer
  SDL_GPUBuffer *gizmo_buf;
  uint32_t gizmo_buf_cap;
  SDL_GPUTransferBuffer *gizmo_transfer_buf;
  uint32_t gizmo_transfer_cap;
  float *pending_gizmo_verts;
  size_t pending_gizmo_floats;
  size_t pending_gizmo_cap;

  // Dynamic UI quad buffer + persistent transfer buffer (8 floats per vertex: x, y, u, v, r, g, b, a)
  SDL_GPUBuffer *ui_buf;
  uint32_t ui_buf_cap;
  SDL_GPUTransferBuffer *ui_transfer_buf;
  uint32_t ui_transfer_cap;
  float *pending_ui_verts;
  size_t pending_ui_floats;
  size_t pending_ui_cap;
  PendingUiBatch ui_batches[MAX_UI_BATCHES];
  uint32_t ui_batch_count;

  // Frame state
  bool frame_active;
  PendingCameraPass cameras[MAX_FRAME_CAMERAS];
  uint32_t camera_count;
  PendingMeshDraw *draws;
  uint32_t draw_capacity, saved_draws;
  float *joint_data;
  uint32_t joint_bytes, history_bytes, joint_capacity, palette_capacity;
  SDL_GPUBuffer *palette;
  SDL_GPUBuffer *instances;
  SDL_GPUTransferBuffer *instance_upload;
  uint32_t instance_cap, instance_upload_cap;
  uint32_t draw_count;
} GpuState;

static GpuState g_gpu;

static bool checked_mul_size_to_u32(size_t count, size_t elem_size, uint32_t *out) {
  if (elem_size == 0) {
    *out = 0;
    return true;
  }
  if (count > (size_t)UINT32_MAX / elem_size) {
    return false;
  }
  *out = (uint32_t)(count * elem_size);
  return true;
}

static bool checked_add_u32(uint32_t a, uint32_t b, uint32_t *out) {
  if (a > UINT32_MAX - b) {
    return false;
  }
  *out = a + b;
  return true;
}

static bool checked_rgba_byte_size(uint32_t width, uint32_t height, uint32_t *out) {
  if (width == 0 || height == 0) {
    return false;
  }
  uint64_t pixels = (uint64_t)width * (uint64_t)height;
  if (pixels > (uint64_t)UINT32_MAX / 4u) {
    return false;
  }
  *out = (uint32_t)(pixels * 4u);
  return true;
}

static bool checked_add_size(size_t a, size_t b, size_t *out) {
  if (a > SIZE_MAX - b) {
    return false;
  }
  *out = a + b;
  return true;
}

static bool checked_grow_u32(uint32_t current_cap, uint32_t min_cap, uint32_t needed, uint32_t *out) {
  if (needed == 0) {
    return false;
  }
  uint32_t cap = current_cap == 0 ? min_cap : current_cap;
  while (cap < needed) {
    if (cap > UINT32_MAX / 2u) {
      cap = needed;
      break;
    }
    cap *= 2u;
  }
  *out = cap;
  return true;
}

static bool checked_grow_float_cap(size_t current_cap, size_t min_cap, size_t needed, size_t *out) {
  const size_t max_floats = (size_t)UINT32_MAX / sizeof(float);
  if (needed == 0 || needed > max_floats) {
    return false;
  }
  size_t cap = current_cap == 0 ? min_cap : current_cap;
  if (cap > max_floats) {
    cap = max_floats;
  }
  while (cap < needed) {
    if (cap > max_floats / 2u) {
      cap = needed;
      break;
    }
    cap *= 2u;
  }
  *out = cap;
  return true;
}

static GpuMeshSlot *find_mesh_slot(uint32_t mesh_id, bool create) {
  GpuMeshSlot *free_slot = NULL;
  int limit = g_gpu.mesh_high_water;
  for (int i = 0; i < limit; i++) {
    if (g_gpu.meshes[i].in_use) {
      if (g_gpu.meshes[i].mesh_id == mesh_id) return &g_gpu.meshes[i];
    } else if (!free_slot) {
      free_slot = &g_gpu.meshes[i];
    }
  }
  if (!create) return NULL;
  if (!free_slot && g_gpu.mesh_high_water < MAX_GPU_MESHES) {
    free_slot = &g_gpu.meshes[g_gpu.mesh_high_water++];
  }
  if (free_slot) {
    memset(free_slot, 0, sizeof(*free_slot));
    free_slot->in_use = true;
    free_slot->mesh_id = mesh_id;
    return free_slot;
  }
  return NULL;
}

static GpuTexSlot *find_tex_slot(uint32_t tex_id, bool create) {
  GpuTexSlot *free_slot = NULL;
  int limit = g_gpu.tex_high_water;
  for (int i = 0; i < limit; i++) {
    if (g_gpu.textures[i].in_use) {
      if (g_gpu.textures[i].tex_id == tex_id) return &g_gpu.textures[i];
    } else if (!free_slot) {
      free_slot = &g_gpu.textures[i];
    }
  }
  if (!create) return NULL;
  if (!free_slot && g_gpu.tex_high_water < MAX_GPU_TEXTURES) {
    free_slot = &g_gpu.textures[g_gpu.tex_high_water++];
  }
  if (free_slot) {
    memset(free_slot, 0, sizeof(*free_slot));
    free_slot->in_use = true;
    free_slot->tex_id = tex_id;
    return free_slot;
  }
  return NULL;
}

static SDL_GPUShader *create_shader(
  SDL_GPUShaderStage stage,
  const ShaderVariants *variants,
  uint32_t num_uniform_buffers,
  uint32_t num_samplers
) {
  SDL_GPUShaderCreateInfo info;
  memset(&info, 0, sizeof(info));
  info.format = g_gpu.shader_format;
  info.entrypoint = variants->entry;
  if (info.format == SDL_GPU_SHADERFORMAT_SPIRV) {
    info.code = variants->spv;
    info.code_size = variants->spv_len;
  } else if (info.format == SDL_GPU_SHADERFORMAT_MSL) {
    info.code = variants->msl;
    info.code_size = variants->msl_len;
  } else {
    info.entrypoint = "main";
    info.code = variants->dxil;
    info.code_size = variants->dxil_len;
  }
  info.stage = stage;
  info.num_uniform_buffers = num_uniform_buffers;
  info.num_samplers = num_samplers;
  if (variants == &PP_PBR_VS || variants == &PP_SHADOW_VS || variants == &PP_MOTION_VS) info.num_storage_buffers = 2;
  return SDL_CreateGPUShader(g_gpu.device, &info);
}

static void instance_layout(SDL_GPUVertexBufferDescription *buffers, SDL_GPUVertexAttribute *attrs) {
  buffers[0] = (SDL_GPUVertexBufferDescription){ .pitch = 8 * sizeof(float), .input_rate = SDL_GPU_VERTEXINPUTRATE_VERTEX };
  buffers[1] = (SDL_GPUVertexBufferDescription){ .slot = 1, .pitch = sizeof(Instance), .input_rate = SDL_GPU_VERTEXINPUTRATE_INSTANCE };
  for (unsigned i = 0; i < 10; ++i) {
    attrs[i] = (SDL_GPUVertexAttribute){
      .location = i, .buffer_slot = i >= 3,
      .format = i < 2 ? SDL_GPU_VERTEXELEMENTFORMAT_FLOAT3 : i == 2 ? SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2 : SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4,
      .offset = i < 3 ? i * 12 : (i - 3) * 16
    };
  }
}

static SDL_GPUGraphicsPipeline *mesh_pipeline(
  SDL_GPUShader *pbr_vs,
  SDL_GPUShader *pbr_fs,
  SDL_GPUTextureFormat color_fmt,
  bool alpha_blend,
  bool double_sided,
  uint32_t state, bool msaa, bool equal_depth
) {
  SDL_GPUVertexBufferDescription pbr_vb_desc[2];
  SDL_GPUVertexAttribute pbr_attrs[10];
  instance_layout(pbr_vb_desc, pbr_attrs);

  SDL_GPUColorTargetDescription color_target;
  memset(&color_target, 0, sizeof(color_target));
  color_target.format = color_fmt;
  color_target.blend_state.enable_blend = alpha_blend;
  if (alpha_blend) {
    color_target.blend_state.src_color_blendfactor = SDL_GPU_BLENDFACTOR_SRC_ALPHA;
    color_target.blend_state.dst_color_blendfactor = (state & 32u)
      ? SDL_GPU_BLENDFACTOR_ONE : SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    color_target.blend_state.color_blend_op = SDL_GPU_BLENDOP_ADD;
    color_target.blend_state.src_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
    color_target.blend_state.dst_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    color_target.blend_state.alpha_blend_op = SDL_GPU_BLENDOP_ADD;
  }

  SDL_GPUGraphicsPipelineCreateInfo info;
  memset(&info, 0, sizeof(info));
  if (msaa) info.multisample_state.sample_count = SDL_GPU_SAMPLECOUNT_4;
  info.vertex_shader = pbr_vs;
  info.fragment_shader = pbr_fs;
  info.vertex_input_state.vertex_buffer_descriptions = pbr_vb_desc;
  info.vertex_input_state.num_vertex_buffers = 2;
  info.vertex_input_state.vertex_attributes = pbr_attrs;
  info.vertex_input_state.num_vertex_attributes = 10;
  info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
  info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
  info.rasterizer_state.cull_mode = double_sided ? SDL_GPU_CULLMODE_NONE : SDL_GPU_CULLMODE_BACK;
  info.rasterizer_state.front_face = SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
  if (state & 4u) info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_FRONT;
  info.depth_stencil_state.enable_depth_test = !(state & 8u) || (state & 16u);
  info.depth_stencil_state.enable_depth_write = (state & 16u) != 0;
  info.depth_stencil_state.compare_op = (state & 8u) ? SDL_GPU_COMPAREOP_ALWAYS : SDL_GPU_COMPAREOP_LESS;
  if (equal_depth) info.depth_stencil_state.compare_op = SDL_GPU_COMPAREOP_EQUAL;
  info.target_info.color_target_descriptions = &color_target;
  info.target_info.num_color_targets = 1;
  info.target_info.depth_stencil_format = g_gpu.depth_format;
  info.target_info.has_depth_stencil_target = true;

  return SDL_CreateGPUGraphicsPipeline(g_gpu.device, &info);
}

static SDL_GPUGraphicsPipeline *create_pbr_pipeline_variant(
  SDL_GPUShader *vs, SDL_GPUShader *fs, SDL_GPUTextureFormat fmt, bool blend, bool two_sided
) {
  return mesh_pipeline(vs, fs, fmt, blend, two_sided, blend ? 0u : 16u, false, false);
}

static SDL_GPUGraphicsPipeline *sprite_pipeline(
  SDL_GPUShader *vs, SDL_GPUShader *fs, SDL_GPUTextureFormat color_fmt, bool additive, bool msaa
) {
  SDL_GPUVertexBufferDescription vb_desc[2] = {
    { .slot = 0, .pitch = 8 * sizeof(float), .input_rate = SDL_GPU_VERTEXINPUTRATE_VERTEX },
    { .slot = 1, .pitch = sizeof(Instance), .input_rate = SDL_GPU_VERTEXINPUTRATE_INSTANCE },
  };
  SDL_GPUVertexAttribute attrs[8] = {
    { .location = 0, .buffer_slot = 0, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT3, .offset = 0 },
    { .location = 2, .buffer_slot = 0, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2, .offset = 24 },
    { .location = 3, .buffer_slot = 1, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .offset = 0 },
    { .location = 4, .buffer_slot = 1, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .offset = 16 },
    { .location = 5, .buffer_slot = 1, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .offset = 32 },
    { .location = 6, .buffer_slot = 1, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .offset = 48 },
    { .location = 7, .buffer_slot = 1, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .offset = 64 },
    { .location = 8, .buffer_slot = 1, .format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4, .offset = 80 },
  };

  SDL_GPUColorTargetDescription color_target;
  memset(&color_target, 0, sizeof(color_target));
  color_target.format = color_fmt;
  color_target.blend_state.enable_blend = true;
  color_target.blend_state.src_color_blendfactor = SDL_GPU_BLENDFACTOR_SRC_ALPHA;
  color_target.blend_state.dst_color_blendfactor = additive
    ? SDL_GPU_BLENDFACTOR_ONE : SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
  color_target.blend_state.color_blend_op = SDL_GPU_BLENDOP_ADD;
  color_target.blend_state.src_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
  color_target.blend_state.dst_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
  color_target.blend_state.alpha_blend_op = SDL_GPU_BLENDOP_ADD;

  SDL_GPUGraphicsPipelineCreateInfo info;
  memset(&info, 0, sizeof(info));
  if (msaa) info.multisample_state.sample_count = SDL_GPU_SAMPLECOUNT_4;
  info.vertex_shader = vs;
  info.fragment_shader = fs;
  info.vertex_input_state.vertex_buffer_descriptions = vb_desc;
  info.vertex_input_state.num_vertex_buffers = 2;
  info.vertex_input_state.vertex_attributes = attrs;
  info.vertex_input_state.num_vertex_attributes = 8;
  info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
  info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
  info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_NONE;
  info.rasterizer_state.front_face = SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
  info.depth_stencil_state.enable_depth_test = true;
  info.depth_stencil_state.enable_depth_write = false;
  info.depth_stencil_state.compare_op = SDL_GPU_COMPAREOP_LESS;
  info.target_info.color_target_descriptions = &color_target;
  info.target_info.num_color_targets = 1;
  info.target_info.depth_stencil_format = g_gpu.depth_format;
  info.target_info.has_depth_stencil_target = true;

  return SDL_CreateGPUGraphicsPipeline(g_gpu.device, &info);
}

SDL_GPUDevice *pp_gpu_device(void) { return g_gpu.device; }
SDL_GPUShaderFormat pp_gpu_format(void) { return g_gpu.shader_format; }

SDL_GPUGraphicsPipeline *pp_gpu_pipeline(SDL_GPUShader *vs, SDL_GPUShader *fs, bool hdr, uint32_t flags, bool msaa, bool equal) {
  SDL_GPUTextureFormat fmt = hdr ? g_gpu.hdr_format : SDL_GetGPUSwapchainTextureFormat(g_gpu.device, g_gpu.window);
  return mesh_pipeline(vs, fs, fmt, flags & 1u, flags & 2u, flags, msaa, equal);
}

SDL_GPUTextureSamplerBinding pp_gpu_sampler(uint32_t id, bool nearest, bool clamp) {
  GpuTexSlot *slot = find_tex_slot(id, false);
  return (SDL_GPUTextureSamplerBinding) {
    slot ? slot->texture : NULL, nearest ? g_gpu.nearest_sampler : clamp ? g_gpu.clamp_sampler : g_gpu.repeat_sampler
  };
}

static bool reserve_draw(void) {
  if (g_gpu.draw_count < g_gpu.draw_capacity) return true;
  uint32_t cap, bytes;
  if (g_gpu.draw_count == UINT32_MAX ||
      !checked_grow_u32(g_gpu.draw_capacity, 256, g_gpu.draw_count + 1, &cap) ||
      !checked_mul_size_to_u32(cap, sizeof(PendingMeshDraw), &bytes)) return false;
  PendingMeshDraw *next = realloc(g_gpu.draws, bytes);
  if (!next) return false;
  g_gpu.draws = next;
  g_gpu.draw_capacity = cap;
  return true;
}

static void queue_motion(uint32_t index, const float *previous);

bool pp_queue_draw(PPDraw *draw, const float *model, const float *previous) {
  if (!g_gpu.frame_active || !g_gpu.camera_count) return false;
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count-1];
  if (draw->slots[1] > 4) return false;
  for (unsigned i = 0; cam->target && i < draw->slots[1]; i++) {
    if (cam->target->tex_id == draw->slots[9+i]) return false;
  }
  if (draw->slots[7] & PP_CUSTOM_MOTION) {
    if (cam->view != VIEW_MOTION || !cam->draw_count || (draw->slots[7] & ~(PP_CUSTOM_MOTION | 2u | 4u))) return false;
    PPDraw *scene = g_gpu.draws[g_gpu.draw_count - 1].custom;
    if (!scene || scene->motion || !(scene->slots[7] & 16u) || (scene->slots[7] & 9u) ||
        scene->slots[6] != draw->slots[6] || scene->slots[8] != draw->slots[8]) return false;
    scene->motion = draw;
    return true;
  }
  GpuMeshSlot *mesh = find_mesh_slot(draw->slots[6], false);
  if (!mesh || !reserve_draw()) return false;
  PendingMeshDraw *d = &g_gpu.draws[g_gpu.draw_count++];
  memset(d, 0, sizeof(*d));
  d->custom = draw;
  d->mesh_slot = mesh;
  d->mesh_id = draw->slots[6];
  if (previous && cam->view == VIEW_MOTION && draw->slots[8] == 1 && (draw->slots[7] & (1u | 8u | 16u)) == 16u) {
    queue_motion(g_gpu.draw_count - 1, previous);
  }
  memcpy(d->model, model, sizeof(d->model));
  cam->draw_count++;
  return true;
}

static void clear_custom_draws(void) {
  for (unsigned i = 0; i < g_gpu.draw_count; i++) {
    if (g_gpu.draws[i].custom) free(g_gpu.draws[i].custom->motion);
    free(g_gpu.draws[i].custom);
    g_gpu.draws[i].custom = NULL;
  }
}

static SDL_GPUGraphicsPipeline *create_post_pipeline_variant(
  SDL_GPUShader *post_vs,
  SDL_GPUShader *post_fs,
  SDL_GPUTextureFormat color_fmt,
  bool alpha_blend
) {
  SDL_GPUColorTargetDescription target;
  memset(&target, 0, sizeof(target));
  target.format = color_fmt;
  target.blend_state.enable_blend = alpha_blend;
  if (alpha_blend) {
    target.blend_state.src_color_blendfactor = SDL_GPU_BLENDFACTOR_SRC_ALPHA;
    target.blend_state.dst_color_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    target.blend_state.color_blend_op = SDL_GPU_BLENDOP_ADD;
    target.blend_state.src_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
    target.blend_state.dst_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    target.blend_state.alpha_blend_op = SDL_GPU_BLENDOP_ADD;
  }

  SDL_GPUGraphicsPipelineCreateInfo info;
  memset(&info, 0, sizeof(info));
  info.vertex_shader = post_vs;
  info.fragment_shader = post_fs;
  info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
  info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
  info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_NONE;
  info.rasterizer_state.front_face = SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
  info.depth_stencil_state.enable_depth_test = false;
  info.depth_stencil_state.enable_depth_write = false;
  info.target_info.color_target_descriptions = &target;
  info.target_info.num_color_targets = 1;
  info.target_info.has_depth_stencil_target = false;

  return SDL_CreateGPUGraphicsPipeline(g_gpu.device, &info);
}

// Resolve linear scene color before post-processing. Preserve a working pair on allocation failure.
static bool attach_msaa(uint32_t width, uint32_t height, SDL_GPUColorTargetInfo *color, SDL_GPUDepthStencilTargetInfo *depth) {
  if (!g_gpu.supports_msaa || color->load_op != SDL_GPU_LOADOP_CLEAR) return false;
  if (!g_gpu.ms_color || g_gpu.ms_width != width || g_gpu.ms_height != height) {
    SDL_GPUTextureCreateInfo info = {
      .type = SDL_GPU_TEXTURETYPE_2D, .format = g_gpu.hdr_format,
      .usage = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET, .width = width, .height = height,
      .layer_count_or_depth = 1, .num_levels = 1, .sample_count = SDL_GPU_SAMPLECOUNT_4
    };
    SDL_GPUTexture *c = SDL_CreateGPUTexture(g_gpu.device, &info);
    if (!c) return false;
    info.format = g_gpu.depth_format;
    info.usage = SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET;
    SDL_GPUTexture *d = SDL_CreateGPUTexture(g_gpu.device, &info);
    if (!d) {
      SDL_ReleaseGPUTexture(g_gpu.device, c);
      return false;
    }
    if (g_gpu.ms_color) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.ms_color);
    if (g_gpu.ms_depth) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.ms_depth);
    g_gpu.ms_color = c;
    g_gpu.ms_depth = d;
    g_gpu.ms_width = width;
    g_gpu.ms_height = height;
  }
  color->resolve_texture = color->texture;
  color->texture = g_gpu.ms_color;
  color->store_op = SDL_GPU_STOREOP_RESOLVE;
  depth->texture = g_gpu.ms_depth;
  depth->store_op = SDL_GPU_STOREOP_DONT_CARE;
  return true;
}

static bool ensure_depth_texture(DepthTarget *depth, uint32_t w, uint32_t h) {
  if (w == 0 || h == 0) return false;
  if (depth->texture && depth->width == w && depth->height == h) {
    return true;
  }
  SDL_GPUTextureCreateInfo info;
  memset(&info, 0, sizeof(info));
  info.type = SDL_GPU_TEXTURETYPE_2D;
  info.format = g_gpu.depth_format;
  info.usage = SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET;
  if (depth == &g_gpu.temporal_depth) info.usage |= SDL_GPU_TEXTUREUSAGE_SAMPLER;
  info.width = w;
  info.height = h;
  info.layer_count_or_depth = 1;
  info.num_levels = 1;
  SDL_GPUTexture *new_depth = SDL_CreateGPUTexture(g_gpu.device, &info);
  if (!new_depth) return false;
  if (depth->texture) {
    SDL_ReleaseGPUTexture(g_gpu.device, depth->texture);
  }
  depth->texture = new_depth;
  depth->width = w;
  depth->height = h;
  return true;
}

static bool ensure_sampled_color(SDL_GPUTexture **texture, uint32_t *w, uint32_t *h,
                               uint32_t width, uint32_t height, SDL_GPUTextureFormat format) {
  if (*texture && *w == width && *h == height) return true;
  SDL_GPUTextureCreateInfo info = {
    .type = SDL_GPU_TEXTURETYPE_2D, .format = format,
    .usage = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER,
    .width = width, .height = height, .layer_count_or_depth = 1, .num_levels = 1
  };
  SDL_GPUTexture *next = SDL_CreateGPUTexture(g_gpu.device, &info);
  if (!next) return false;
  if (*texture) SDL_ReleaseGPUTexture(g_gpu.device, *texture);
  *texture = next;
  *w = width;
  *h = height;
  return true;
}

static bool ensure_post_targets(uint32_t w, uint32_t h, bool bloom) {
  if (w == 0 || h == 0) return false;
  if (g_gpu.hdr_color_tex && (!bloom || (g_gpu.bloom_tex_a && g_gpu.bloom_tex_b)) && g_gpu.post_w == w && g_gpu.post_h == h) {
    return true;
  }
  uint32_t bw = w > 1u ? w / 2u : 1u;
  uint32_t bh = h > 1u ? h / 2u : 1u;

  SDL_GPUTextureCreateInfo hdr_info;
  memset(&hdr_info, 0, sizeof(hdr_info));
  hdr_info.type = SDL_GPU_TEXTURETYPE_2D;
  hdr_info.format = g_gpu.hdr_format;
  hdr_info.usage = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER;
  hdr_info.width = w;
  hdr_info.height = h;
  hdr_info.layer_count_or_depth = 1;
  hdr_info.num_levels = 1;

  SDL_GPUTexture *new_hdr = SDL_CreateGPUTexture(g_gpu.device, &hdr_info);
  if (!new_hdr) return false;

  SDL_GPUTextureCreateInfo bloom_info = hdr_info;
  bloom_info.width = bw;
  bloom_info.height = bh;

  SDL_GPUTexture *new_ba = bloom ? SDL_CreateGPUTexture(g_gpu.device, &bloom_info) : NULL;
  if (bloom && !new_ba) {
    SDL_ReleaseGPUTexture(g_gpu.device, new_hdr);
    return false;
  }

  SDL_GPUTexture *new_bb = bloom ? SDL_CreateGPUTexture(g_gpu.device, &bloom_info) : NULL;
  if (bloom && !new_bb) {
    SDL_ReleaseGPUTexture(g_gpu.device, new_ba);
    SDL_ReleaseGPUTexture(g_gpu.device, new_hdr);
    return false;
  }

  if (g_gpu.hdr_color_tex) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.hdr_color_tex);
  if (g_gpu.bloom_tex_a) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.bloom_tex_a);
  if (g_gpu.bloom_tex_b) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.bloom_tex_b);

  g_gpu.hdr_color_tex = new_hdr;
  g_gpu.bloom_tex_a = new_ba;
  g_gpu.bloom_tex_b = new_bb;
  g_gpu.post_w = w;
  g_gpu.post_h = h;
  return true;
}

static bool ensure_gpu_vertex_buffer(
  SDL_GPUBuffer **buf,
  uint32_t *cap,
  uint32_t min_cap,
  uint32_t needed_bytes
) {
  if (*buf != NULL && needed_bytes <= *cap) {
    return true;
  }
  uint32_t next_cap = 0;
  if (!checked_grow_u32(*cap, min_cap, needed_bytes, &next_cap)) {
    return false;
  }
  SDL_GPUBufferCreateInfo binfo = { .usage = SDL_GPU_BUFFERUSAGE_VERTEX, .size = next_cap };
  SDL_GPUBuffer *new_buf = SDL_CreateGPUBuffer(g_gpu.device, &binfo);
  if (!new_buf) {
    return false;
  }
  if (*buf) {
    SDL_ReleaseGPUBuffer(g_gpu.device, *buf);
  }
  *buf = new_buf;
  *cap = next_cap;
  return true;
}

static bool ensure_gpu_transfer_buffer(
  SDL_GPUTransferBuffer **tb,
  uint32_t *cap,
  uint32_t min_cap,
  uint32_t needed_bytes
) {
  if (*tb != NULL && needed_bytes <= *cap) {
    return true;
  }
  uint32_t next_cap = 0;
  if (!checked_grow_u32(*cap, min_cap, needed_bytes, &next_cap)) {
    return false;
  }
  SDL_GPUTransferBufferCreateInfo tb_info = {
    .usage = SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD,
    .size = next_cap
  };
  SDL_GPUTransferBuffer *new_tb = SDL_CreateGPUTransferBuffer(g_gpu.device, &tb_info);
  if (!new_tb) {
    return false;
  }
  if (*tb) {
    SDL_ReleaseGPUTransferBuffer(g_gpu.device, *tb);
  }
  *tb = new_tb;
  *cap = next_cap;
  return true;
}

static void unpack_lights_uniform(
  const float *lights,
  size_t lights_float_count,
  const float *camera_pos_4,
  float *out_lights
) {
  memset(out_lights, 0, PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS * sizeof(float));
  if (lights_float_count >= 208) {
    size_t count = lights_float_count >= PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS ? PARTS_AND_PATTERNS_GPU_LIGHTS_FLOATS
      : lights_float_count >= 400 ? 400 : 208;
    memcpy(out_lights, lights, count * sizeof(float));
    // Ensure camera_pos matches camera_pos_4
    memcpy(out_lights, camera_pos_4, 4 * sizeof(float));
    return;
  }
  // Legacy 16-float light layout:
  // [0..3]: dirLightDir.xyz, dirIlluminance
  // [4..7]: dirLightColor.rgb, ambientBrightness
  // [8..11]: ambientColor.rgb, pointIntensity
  // [12..15]: pointLightPos.xyz, pointRange
  memcpy(out_lights, camera_pos_4, 4 * sizeof(float));
  // ambient_and_bright [4..7]
  out_lights[4] = lights[8];
  out_lights[5] = lights[9];
  out_lights[6] = lights[10];
  out_lights[7] = lights[7];
  // counts_and_shadow [8..11]: 1 dir, optional 1 point, 0 spot, shadowDirIndex=0
  out_lights[8] = 1.0f;
  out_lights[9] = lights[11] > 0.0f ? 1.0f : 0.0f;
  out_lights[10] = 0.0f;
  out_lights[11] = 0.0f;
  // post_grading [12..15]: exposure=1, saturation=1, tonemap=ACES(2), hdr_output=0
  out_lights[12] = 1.0f;
  out_lights[13] = 1.0f;
  out_lights[14] = (float)PARTS_AND_PATTERNS_TONEMAP_ACES;
  out_lights[15] = 0.0f;
  // dir_dir[0] [16..19]
  out_lights[16] = lights[0];
  out_lights[17] = lights[1];
  out_lights[18] = lights[2];
  out_lights[19] = lights[3];
  // dir_color[0] [32..35]
  out_lights[32] = lights[4];
  out_lights[33] = lights[5];
  out_lights[34] = lights[6];
  out_lights[35] = 0.0f;
  // point_pos[0] [48..51], point_color[0] [80..83]
  if (lights[11] > 0.0f) {
    out_lights[48] = lights[12];
    out_lights[49] = lights[13];
    out_lights[50] = lights[14];
    out_lights[51] = lights[15];
    out_lights[80] = 1.0f;
    out_lights[81] = 1.0f;
    out_lights[82] = 1.0f;
    out_lights[83] = lights[11];
  }
}

static SDL_GPUGraphicsPipeline *create_easu_pipeline(SDL_GPUShader *vs, const ShaderVariants *variant) {
  SDL_GPUShader *fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, variant, 0, 1);
  if (!fs) return NULL;
  SDL_GPUGraphicsPipeline *pipeline = create_post_pipeline_variant(vs, fs, SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM, false);
  SDL_ReleaseGPUShader(g_gpu.device, fs);
  return pipeline;
}

#ifdef PP_VULKAN_FP16
static SDL_GPUDevice *try_fp16_device(bool debug_mode) {
  const char *driver = SDL_GetHint(SDL_HINT_GPU_DRIVER);
  if ((driver && *driver && SDL_strcasecmp(driver, "vulkan") != 0) ||
      !SDL_GetHintBoolean("PP_GPU_FP16", true)) return NULL;

  VkPhysicalDeviceVulkan12Features features = {
    .sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES, .shaderFloat16 = VK_TRUE
  };
  SDL_GPUVulkanOptions options = { .vulkan_api_version = VK_API_VERSION_1_2, .feature_list = &features };
  SDL_PropertiesID props = SDL_CreateProperties();
  SDL_GPUDevice *device = NULL;
  if (props && SDL_SetStringProperty(props, SDL_PROP_GPU_DEVICE_CREATE_NAME_STRING, "vulkan") &&
      SDL_SetBooleanProperty(props, SDL_PROP_GPU_DEVICE_CREATE_DEBUGMODE_BOOLEAN, debug_mode) &&
      SDL_SetBooleanProperty(props, SDL_PROP_GPU_DEVICE_CREATE_SHADERS_SPIRV_BOOLEAN, true) &&
      SDL_SetPointerProperty(props, SDL_PROP_GPU_DEVICE_CREATE_VULKAN_OPTIONS_POINTER, &options)) {
    device = SDL_CreateGPUDeviceWithProperties(props);
  }
  SDL_DestroyProperties(props);
  return device;
}
#endif

bool parts_and_patterns_gpu_init(SDL_Window *window) {
  memset(&g_gpu, 0, sizeof(g_gpu));
  if (!window) return false;

#ifdef NDEBUG
  bool debug_mode = false;
#else
  bool debug_mode = true;
#endif
  SDL_GPUDevice *device = NULL;
#ifdef PP_VULKAN_FP16
  device = try_fp16_device(debug_mode);
  if (device && !SDL_ClaimWindowForGPUDevice(device, window)) {
    SDL_DestroyGPUDevice(device);
    device = NULL;
  }
#endif
  const bool fp16 = device != NULL;
  if (!device) {
    device = SDL_CreateGPUDevice(SDL_GPU_SHADERFORMAT_SPIRV | SDL_GPU_SHADERFORMAT_DXIL | SDL_GPU_SHADERFORMAT_MSL, debug_mode, NULL);
    if (!device) return false;
    if (!SDL_ClaimWindowForGPUDevice(device, window)) {
      SDL_DestroyGPUDevice(device);
      return false;
    }
  }

  g_gpu.window = window;
  g_gpu.device = device;

  SDL_GPUShaderFormat formats = SDL_GetGPUShaderFormats(device);
  if (formats & SDL_GPU_SHADERFORMAT_SPIRV) g_gpu.shader_format = SDL_GPU_SHADERFORMAT_SPIRV;
  else if (formats & SDL_GPU_SHADERFORMAT_MSL) g_gpu.shader_format = SDL_GPU_SHADERFORMAT_MSL;
  else if (formats & SDL_GPU_SHADERFORMAT_DXIL) g_gpu.shader_format = SDL_GPU_SHADERFORMAT_DXIL;
  else goto unsupported;

  SDL_GPUTextureUsageFlags depth = SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER;
  SDL_GPUTextureUsageFlags color = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER;
  if (SDL_GPUTextureSupportsFormat(device, SDL_GPU_TEXTUREFORMAT_D32_FLOAT, SDL_GPU_TEXTURETYPE_2D, depth)) {
    g_gpu.depth_format = SDL_GPU_TEXTUREFORMAT_D32_FLOAT;
  } else if (SDL_GPUTextureSupportsFormat(device, SDL_GPU_TEXTUREFORMAT_D24_UNORM, SDL_GPU_TEXTURETYPE_2D, depth)) {
    g_gpu.depth_format = SDL_GPU_TEXTUREFORMAT_D24_UNORM;
  } else goto unsupported;
  if (!SDL_GPUTextureSupportsFormat(device, SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM, SDL_GPU_TEXTURETYPE_2D, color)) goto unsupported;
  SDL_GPUTextureFormat swap_fmt = SDL_GetGPUSwapchainTextureFormat(device, window);
  g_gpu.hdr_format = SDL_GPU_TEXTUREFORMAT_R16G16B16A16_FLOAT;
  if (!SDL_GPUTextureSupportsFormat(device, g_gpu.hdr_format, SDL_GPU_TEXTURETYPE_2D, color)) {
    g_gpu.hdr_format = SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM;
  }

  SDL_GPUSamplerCreateInfo sampler = {0};
  sampler.min_filter = sampler.mag_filter = SDL_GPU_FILTER_LINEAR;
  sampler.mipmap_mode = SDL_GPU_SAMPLERMIPMAPMODE_LINEAR;
  sampler.address_mode_u = sampler.address_mode_v = sampler.address_mode_w = SDL_GPU_SAMPLERADDRESSMODE_REPEAT;
  sampler.max_lod = 32.0f;
  sampler.enable_anisotropy = true;
  sampler.max_anisotropy = 4.0f;
  g_gpu.repeat_sampler = SDL_CreateGPUSampler(device, &sampler);
  sampler.enable_anisotropy = false;
  sampler.address_mode_u = sampler.address_mode_v = sampler.address_mode_w = SDL_GPU_SAMPLERADDRESSMODE_CLAMP_TO_EDGE;
  sampler.max_lod = 0.0f;
  g_gpu.clamp_sampler = SDL_CreateGPUSampler(device, &sampler);
  sampler.min_filter = sampler.mag_filter = SDL_GPU_FILTER_NEAREST;
  sampler.mipmap_mode = SDL_GPU_SAMPLERMIPMAPMODE_NEAREST;
  g_gpu.nearest_sampler = SDL_CreateGPUSampler(device, &sampler);
  sampler.enable_compare = true;
  sampler.compare_op = SDL_GPU_COMPAREOP_LESS_OR_EQUAL;
  g_gpu.shadow_sampler = SDL_CreateGPUSampler(device, &sampler);
  if (!g_gpu.repeat_sampler || !g_gpu.clamp_sampler || !g_gpu.nearest_sampler || !g_gpu.shadow_sampler) goto unsupported;

  // --- PBR Pipelines (4 swapchain variants + 4 HDR variants sharing the same shaders) ---
  SDL_GPUShader *pbr_vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_PBR_VS, 1, 0);
  SDL_GPUShader *pbr_fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_PBR_FS, 2, 7);
  if (!pbr_vs || !pbr_fs) {
    fprintf(stderr, "Failed to create PBR shaders: %s\n", SDL_GetError());
    if (pbr_vs) SDL_ReleaseGPUShader(device, pbr_vs);
    if (pbr_fs) SDL_ReleaseGPUShader(device, pbr_fs);
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  g_gpu.pbr_pipeline = create_pbr_pipeline_variant(pbr_vs, pbr_fs, swap_fmt, false, false);
  g_gpu.pbr_opaque_double = create_pbr_pipeline_variant(pbr_vs, pbr_fs, swap_fmt, false, true);
  g_gpu.pbr_blend_cull = create_pbr_pipeline_variant(pbr_vs, pbr_fs, swap_fmt, true, false);
  g_gpu.pbr_blend_double = create_pbr_pipeline_variant(pbr_vs, pbr_fs, swap_fmt, true, true);

  g_gpu.pbr_hdr_opaque_cull = create_pbr_pipeline_variant(pbr_vs, pbr_fs, g_gpu.hdr_format, false, false);
  g_gpu.pbr_hdr_opaque_double = create_pbr_pipeline_variant(pbr_vs, pbr_fs, g_gpu.hdr_format, false, true);
  g_gpu.pbr_hdr_blend_cull = create_pbr_pipeline_variant(pbr_vs, pbr_fs, g_gpu.hdr_format, true, false);
  g_gpu.pbr_hdr_blend_double = create_pbr_pipeline_variant(pbr_vs, pbr_fs, g_gpu.hdr_format, true, true);

  g_gpu.supports_msaa = SDL_GPUTextureSupportsSampleCount(device, g_gpu.hdr_format, SDL_GPU_SAMPLECOUNT_4)
    && SDL_GPUTextureSupportsSampleCount(device, g_gpu.depth_format, SDL_GPU_SAMPLECOUNT_4);
  for (unsigned i = 0; g_gpu.supports_msaa && i < 4; i++) {
    bool blend = i & 2u;
    g_gpu.ms_pbr[i] = mesh_pipeline(pbr_vs, pbr_fs, g_gpu.hdr_format, blend, i & 1u, blend ? 0u : 16u, true, false);
    if (!g_gpu.ms_pbr[i]) g_gpu.supports_msaa = false;
  }
  for (unsigned target = 0; target < 3; target++) {
    if (target == 2 && !g_gpu.supports_msaa) break;
    for (unsigned side = 0; side < 2; side++) {
      g_gpu.additive[target][side] = mesh_pipeline(pbr_vs, pbr_fs, target ? g_gpu.hdr_format : swap_fmt,
        true, side != 0, 32u, target == 2, false);
      if (target == 2 && !g_gpu.additive[target][side]) g_gpu.supports_msaa = false;
    }
  }
  SDL_ReleaseGPUShader(device, pbr_vs);
  SDL_ReleaseGPUShader(device, pbr_fs);
  if (!g_gpu.pbr_pipeline || !g_gpu.pbr_opaque_double || !g_gpu.pbr_blend_cull || !g_gpu.pbr_blend_double ||
      !g_gpu.additive[0][0] || !g_gpu.additive[0][1]) {
    fprintf(stderr, "Failed to create PBR graphics pipelines: %s\n", SDL_GetError());
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  // --- Dedicated unlit Sprite Pipelines (swapchain, HDR, MSAA x alpha/additive) ---
  SDL_GPUShader *spr_vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_SPRITE_VS, 2, 0);
  SDL_GPUShader *spr_fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_SPRITE_FS, 0, 1);
  SDL_GPUShader *spr_hdr_vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_SPRITE_HDR_VS, 2, 0);
  SDL_GPUShader *spr_hdr_fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_SPRITE_HDR_FS, 0, 1);
  if (spr_vs && spr_fs && spr_hdr_vs && spr_hdr_fs) {
    for (unsigned target = 0; target < 3; target++) {
      if (target == 2 && !g_gpu.supports_msaa) break;
      SDL_GPUShader *svs = target ? spr_hdr_vs : spr_vs;
      SDL_GPUShader *sfs = target ? spr_hdr_fs : spr_fs;
      SDL_GPUTextureFormat sfmt = target ? g_gpu.hdr_format : swap_fmt;
      for (unsigned add = 0; add < 2; add++) {
        g_gpu.sprite_pipelines[target][add] = sprite_pipeline(svs, sfs, sfmt, add != 0, target == 2);
        if (target == 2 && !g_gpu.sprite_pipelines[target][add]) g_gpu.supports_msaa = false;
      }
    }
  }
  if (spr_vs) SDL_ReleaseGPUShader(device, spr_vs);
  if (spr_fs) SDL_ReleaseGPUShader(device, spr_fs);
  if (spr_hdr_vs) SDL_ReleaseGPUShader(device, spr_hdr_vs);
  if (spr_hdr_fs) SDL_ReleaseGPUShader(device, spr_hdr_fs);
  if (!g_gpu.sprite_pipelines[0][0] || !g_gpu.sprite_pipelines[0][1]) {
    fprintf(stderr, "Failed to create Sprite graphics pipelines: %s\n", SDL_GetError());
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  // --- Post-FX Pipelines (Bloom extract/blur + Composite) ---
  SDL_GPUShader *post_vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_POST_VS, 0, 0);
  SDL_GPUShader *post_fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_POST_FS, 1, 2);
  if (post_vs && post_fs) {
    g_gpu.fp16 = fp16;
    if (fp16) {
      ShaderVariants variant = PP_EASU_FS;
      variant.spv = PP_EASU_FP16_SPV;
      variant.spv_len = sizeof(PP_EASU_FP16_SPV);
      g_gpu.easu = create_easu_pipeline(post_vs, &variant);
    }
    const bool half_filter = g_gpu.easu != NULL;
    if (!half_filter) g_gpu.easu = create_easu_pipeline(post_vs, &PP_EASU_FS);
    if (getenv("PP_GPU_DIAGNOSTICS")) {
      fprintf(stderr, "EASU precision: %s\n", half_filter ? "FP16" : g_gpu.easu ? "FP32" : "unavailable");
    }
    ShaderVariants rcas_var = PP_RCAS_FS;
    if (fp16) {
      rcas_var.spv = PP_RCAS_FP16_SPV;
      rcas_var.spv_len = sizeof(PP_RCAS_FP16_SPV);
    }
    SDL_GPUShader *rcas = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &rcas_var, 0, 1);
    if (!rcas && fp16) rcas = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_RCAS_FS, 0, 1);
    if (rcas) {
      g_gpu.rcas = create_post_pipeline_variant(post_vs, rcas, swap_fmt, false);
      g_gpu.rcas_overlay = create_post_pipeline_variant(post_vs, rcas, swap_fmt, true);
      SDL_ReleaseGPUShader(device, rcas);
    }
    g_gpu.post_hdr_pipeline = create_post_pipeline_variant(post_vs, post_fs, g_gpu.hdr_format, false);
    g_gpu.post_sdr_pipeline = create_post_pipeline_variant(post_vs, post_fs, SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM, false);
    g_gpu.post_composite_pipeline = create_post_pipeline_variant(post_vs, post_fs, swap_fmt, false);
    g_gpu.post_composite_overlay_pipeline = create_post_pipeline_variant(post_vs, post_fs, swap_fmt, true);
  }
  if (post_vs) SDL_ReleaseGPUShader(device, post_vs);
  if (post_fs) SDL_ReleaseGPUShader(device, post_fs);

  // --- Gizmo Line Pipeline ---
  SDL_GPUShader *giz_vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_GIZMO_VS, 1, 0);
  SDL_GPUShader *giz_fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_GIZMO_FS, 0, 0);
  if (!giz_vs || !giz_fs) {
    fprintf(stderr, "Failed to create Gizmo shaders: %s\n", SDL_GetError());
    if (giz_vs) SDL_ReleaseGPUShader(device, giz_vs);
    if (giz_fs) SDL_ReleaseGPUShader(device, giz_fs);
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  SDL_GPUColorTargetDescription blend_color_target;
  memset(&blend_color_target, 0, sizeof(blend_color_target));
  blend_color_target.format = swap_fmt;
  blend_color_target.blend_state.enable_blend = true;
  blend_color_target.blend_state.src_color_blendfactor = SDL_GPU_BLENDFACTOR_SRC_ALPHA;
  blend_color_target.blend_state.dst_color_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
  blend_color_target.blend_state.color_blend_op = SDL_GPU_BLENDOP_ADD;
  blend_color_target.blend_state.src_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
  blend_color_target.blend_state.dst_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
  blend_color_target.blend_state.alpha_blend_op = SDL_GPU_BLENDOP_ADD;

  SDL_GPUVertexBufferDescription giz_vb_desc;
  memset(&giz_vb_desc, 0, sizeof(giz_vb_desc));
  giz_vb_desc.slot = 0;
  giz_vb_desc.pitch = 7 * sizeof(float);
  giz_vb_desc.input_rate = SDL_GPU_VERTEXINPUTRATE_VERTEX;

  SDL_GPUVertexAttribute giz_attrs[2];
  memset(giz_attrs, 0, sizeof(giz_attrs));
  giz_attrs[0].location = 0; giz_attrs[0].buffer_slot = 0; giz_attrs[0].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT3; giz_attrs[0].offset = 0;
  giz_attrs[1].location = 1; giz_attrs[1].buffer_slot = 0; giz_attrs[1].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4; giz_attrs[1].offset = 12;

  SDL_GPUGraphicsPipelineCreateInfo giz_pipe_info;
  memset(&giz_pipe_info, 0, sizeof(giz_pipe_info));
  giz_pipe_info.vertex_shader = giz_vs;
  giz_pipe_info.fragment_shader = giz_fs;
  giz_pipe_info.vertex_input_state.vertex_buffer_descriptions = &giz_vb_desc;
  giz_pipe_info.vertex_input_state.num_vertex_buffers = 1;
  giz_pipe_info.vertex_input_state.vertex_attributes = giz_attrs;
  giz_pipe_info.vertex_input_state.num_vertex_attributes = 2;
  giz_pipe_info.primitive_type = SDL_GPU_PRIMITIVETYPE_LINELIST;
  giz_pipe_info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
  giz_pipe_info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_NONE;
  giz_pipe_info.depth_stencil_state.enable_depth_test = true;
  giz_pipe_info.depth_stencil_state.enable_depth_write = false;
  giz_pipe_info.depth_stencil_state.compare_op = SDL_GPU_COMPAREOP_LESS_OR_EQUAL;
  giz_pipe_info.target_info.color_target_descriptions = &blend_color_target;
  giz_pipe_info.target_info.num_color_targets = 1;
  giz_pipe_info.target_info.depth_stencil_format = g_gpu.depth_format;
  giz_pipe_info.target_info.has_depth_stencil_target = true;

  g_gpu.gizmo_pipeline = SDL_CreateGPUGraphicsPipeline(device, &giz_pipe_info);
  SDL_GPUColorTargetDescription giz_hdr = blend_color_target;
  giz_hdr.format = g_gpu.hdr_format;
  giz_pipe_info.target_info.color_target_descriptions = &giz_hdr;
  g_gpu.hdr_gizmo = SDL_CreateGPUGraphicsPipeline(device, &giz_pipe_info);
  if (g_gpu.supports_msaa) {
    giz_pipe_info.multisample_state.sample_count = SDL_GPU_SAMPLECOUNT_4;
    g_gpu.ms_gizmo = SDL_CreateGPUGraphicsPipeline(device, &giz_pipe_info);
  }
  SDL_ReleaseGPUShader(device, giz_vs);
  SDL_ReleaseGPUShader(device, giz_fs);
  if (!g_gpu.gizmo_pipeline) {
    fprintf(stderr, "Failed to create Gizmo pipeline: %s\n", SDL_GetError());
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  // Create default 1x1 white fallback texture for untextured materials (owned separately from user slots; tex_id 0 is reserved)
  const uint8_t white_px[4] = { 255, 255, 255, 255 };
  GpuTexSlot white = {0};
  if (uploads_stage_texture(device, &white, 1, 1, white_px) && uploads_finish(device, true)) {
    g_gpu.white_texture = white.texture;
  }
  if (!g_gpu.white_texture) {
    fprintf(stderr, "Failed to create default white texture: %s\n", SDL_GetError());
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  // Sample the stored hardware depth directly.
  SDL_GPUTextureCreateInfo sd_info;
  memset(&sd_info, 0, sizeof(sd_info));
  sd_info.type = SDL_GPU_TEXTURETYPE_2D;
  sd_info.format = g_gpu.depth_format;
  sd_info.usage = depth;
  sd_info.width = SHADOW_MAP_SIZE;
  sd_info.height = SHADOW_MAP_SIZE;
  sd_info.layer_count_or_depth = 1;
  sd_info.num_levels = 1;
  g_gpu.shadow_depth_tex = SDL_CreateGPUTexture(device, &sd_info);

  SDL_GPUVertexBufferDescription pbr_vb_desc[2];
  SDL_GPUVertexAttribute pbr_attrs[10];
  instance_layout(pbr_vb_desc, pbr_attrs);

  SDL_GPUShader *sh_vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_SHADOW_VS, 1, 0);
  SDL_GPUShader *sh_fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_SHADOW_FS, 1, 1);
  if (sh_vs && sh_fs && g_gpu.shadow_depth_tex) {
    SDL_GPUGraphicsPipelineCreateInfo sh_pipe_info;
    memset(&sh_pipe_info, 0, sizeof(sh_pipe_info));
    sh_pipe_info.vertex_shader = sh_vs;
    sh_pipe_info.fragment_shader = sh_fs;
    sh_pipe_info.vertex_input_state.vertex_buffer_descriptions = pbr_vb_desc;
    sh_pipe_info.vertex_input_state.num_vertex_buffers = 2;
    sh_pipe_info.vertex_input_state.vertex_attributes = pbr_attrs;
    pbr_attrs[7] = pbr_attrs[9]; // shadows skip tint and atlas attributes
    sh_pipe_info.vertex_input_state.num_vertex_attributes = 8;
    sh_pipe_info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
    sh_pipe_info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
    sh_pipe_info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_BACK;
    sh_pipe_info.rasterizer_state.front_face = SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
    sh_pipe_info.depth_stencil_state.enable_depth_test = true;
    sh_pipe_info.depth_stencil_state.enable_depth_write = true;
    sh_pipe_info.depth_stencil_state.compare_op = SDL_GPU_COMPAREOP_LESS;

    sh_pipe_info.target_info.depth_stencil_format = g_gpu.depth_format;
    sh_pipe_info.target_info.has_depth_stencil_target = true;

    g_gpu.shadow_pipeline = SDL_CreateGPUGraphicsPipeline(device, &sh_pipe_info);
    sh_pipe_info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_NONE;
    g_gpu.shadow_pipeline_double = SDL_CreateGPUGraphicsPipeline(device, &sh_pipe_info);
  }
  if (sh_vs) SDL_ReleaseGPUShader(device, sh_vs);
  if (sh_fs) SDL_ReleaseGPUShader(device, sh_fs);

  // --- UI Overlay Pipeline (alpha-blended screen-space quads, no depth test) ---
  SDL_GPUShader *ui_vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_UI_VS, 1, 0);
  SDL_GPUShader *ui_fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_UI_FS, 0, 1);
  if (ui_vs && ui_fs) {
    SDL_GPUVertexBufferDescription ui_vb_desc;
    memset(&ui_vb_desc, 0, sizeof(ui_vb_desc));
    ui_vb_desc.slot = 0;
    ui_vb_desc.pitch = 8 * sizeof(float);
    ui_vb_desc.input_rate = SDL_GPU_VERTEXINPUTRATE_VERTEX;

    SDL_GPUVertexAttribute ui_attrs[3];
    memset(ui_attrs, 0, sizeof(ui_attrs));
    ui_attrs[0].location = 0; ui_attrs[0].buffer_slot = 0; ui_attrs[0].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2; ui_attrs[0].offset = 0;
    ui_attrs[1].location = 1; ui_attrs[1].buffer_slot = 0; ui_attrs[1].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2; ui_attrs[1].offset = 8;
    ui_attrs[2].location = 2; ui_attrs[2].buffer_slot = 0; ui_attrs[2].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4; ui_attrs[2].offset = 16;

    SDL_GPUGraphicsPipelineCreateInfo ui_pipe_info;
    memset(&ui_pipe_info, 0, sizeof(ui_pipe_info));
    ui_pipe_info.vertex_shader = ui_vs;
    ui_pipe_info.fragment_shader = ui_fs;
    ui_pipe_info.vertex_input_state.vertex_buffer_descriptions = &ui_vb_desc;
    ui_pipe_info.vertex_input_state.num_vertex_buffers = 1;
    ui_pipe_info.vertex_input_state.vertex_attributes = ui_attrs;
    ui_pipe_info.vertex_input_state.num_vertex_attributes = 3;
    ui_pipe_info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
    ui_pipe_info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
    ui_pipe_info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_NONE;
    ui_pipe_info.depth_stencil_state.enable_depth_test = false;
    ui_pipe_info.depth_stencil_state.enable_depth_write = false;
    ui_pipe_info.target_info.color_target_descriptions = &blend_color_target;
    ui_pipe_info.target_info.num_color_targets = 1;
    ui_pipe_info.target_info.depth_stencil_format = g_gpu.depth_format;
    ui_pipe_info.target_info.has_depth_stencil_target = true;

    g_gpu.ui_pipeline = SDL_CreateGPUGraphicsPipeline(device, &ui_pipe_info);
  }
  if (ui_vs) SDL_ReleaseGPUShader(device, ui_vs);
  if (ui_fs) SDL_ReleaseGPUShader(device, ui_fs);

  if (!g_gpu.shadow_pipeline || !g_gpu.shadow_pipeline_double || !g_gpu.ui_pipeline) goto unsupported;
  {
    SDL_PropertiesID dev_props = SDL_GetGPUDeviceProperties(device);
    const char *dev_name = dev_props ? SDL_GetStringProperty(dev_props, SDL_PROP_GPU_DEVICE_NAME_STRING, NULL) : NULL;
    const char *drv_info = dev_props ? SDL_GetStringProperty(dev_props, SDL_PROP_GPU_DEVICE_DRIVER_INFO_STRING, NULL) : NULL;
    if (!drv_info && dev_props) {
      drv_info = SDL_GetStringProperty(dev_props, SDL_PROP_GPU_DEVICE_DRIVER_VERSION_STRING, NULL);
    }
    parts_and_patterns_plugins_set_gpu_runtime(
      SDL_GetGPUDeviceDriver(device), dev_name, drv_info, (uint32_t)g_gpu.shader_format, g_gpu.fp16);
  }
  return true;
unsupported:
  parts_and_patterns_gpu_shutdown();
  return false;
}

void parts_and_patterns_gpu_set_vsync(bool enabled) {
  if (!g_gpu.device || !g_gpu.window) return;
  SDL_GPUPresentMode mode = SDL_GPU_PRESENTMODE_VSYNC;
  if (!enabled) {
    if (SDL_WindowSupportsGPUPresentMode(g_gpu.device, g_gpu.window, SDL_GPU_PRESENTMODE_IMMEDIATE)) {
      mode = SDL_GPU_PRESENTMODE_IMMEDIATE;
    } else if (SDL_WindowSupportsGPUPresentMode(g_gpu.device, g_gpu.window, SDL_GPU_PRESENTMODE_MAILBOX)) {
      mode = SDL_GPU_PRESENTMODE_MAILBOX;
    }
  }
  SDL_SetGPUSwapchainParameters(g_gpu.device, g_gpu.window, SDL_GPU_SWAPCHAINCOMPOSITION_SDR, mode);
}

void parts_and_patterns_gpu_enable_capture(void) { g_gpu.capture.enabled = true; }

SDL_Surface *parts_and_patterns_gpu_read_capture(void) {
  return pp_read_capture(&g_gpu.capture, g_gpu.device);
}

static void release_temporal_targets(bool keep_depth, bool keep_motion, bool keep_reactive) {
  if (!keep_reactive && g_gpu.reactive) {
    SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.reactive);
    g_gpu.reactive = NULL;
  }
  if (!keep_depth && g_gpu.temporal_depth.texture) {
    SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.temporal_depth.texture);
    g_gpu.temporal_depth = (DepthTarget){0};
  }
  if (!keep_motion) {
    if (g_gpu.velocity) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.velocity);
    g_gpu.velocity = NULL;
    free(g_gpu.motion_draws);
    g_gpu.motion_draws = NULL;
    g_gpu.motion_count = g_gpu.motion_capacity = 0;
  }
}

static void release_history_slot(TaaHistory *slot) {
  if (g_gpu.recon_plugin && g_gpu.recon_initialized && g_gpu.recon_plugin->reset_camera && slot->camera_id) {
    g_gpu.recon_plugin->reset_camera(g_gpu.recon_plugin->user_data, slot->camera_id, slot->target_id);
  }
  for (int i = 0; i < 2; i++) {
    if (slot->color[i]) SDL_ReleaseGPUTexture(g_gpu.device, slot->color[i]);
    slot->color[i] = NULL;
    slot->w[i] = slot->h[i] = 0;
  }
  slot->camera_id = slot->target_id = 0;
  slot->used = false;
}

static void release_unused_history(bool keep_used) {
  for (uint32_t i = 0; i < MAX_FRAME_CAMERAS; i++) {
    if (!keep_used || !g_gpu.history[i].used) release_history_slot(&g_gpu.history[i]);
  }
}

static void shutdown_reconstruction_plugin(void) {
  if (g_gpu.recon_output) {
    SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.recon_output);
    g_gpu.recon_output = NULL;
  }
  g_gpu.recon_w = g_gpu.recon_h = 0;
  if (g_gpu.recon_plugin && g_gpu.recon_initialized && g_gpu.recon_plugin->shutdown) {
    g_gpu.recon_plugin->shutdown(g_gpu.recon_plugin->user_data);
  }
  g_gpu.recon_plugin = NULL;
  g_gpu.recon_initialized = false;
  g_gpu.recon_failed = false;
}

void parts_and_patterns_gpu_shutdown(void) {
  release_unused_history(false);
  shutdown_reconstruction_plugin();
  if (g_gpu.taa_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.taa_pipeline);
  g_gpu.taa_pipeline = NULL;
  if (g_gpu.taa_composite_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.taa_composite_pipeline);
  g_gpu.taa_composite_pipeline = NULL;
  if (g_gpu.taa_target_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.taa_target_pipeline);
  g_gpu.taa_target_pipeline = NULL;
  if (g_gpu.taau_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.taau_pipeline);
  g_gpu.taau_pipeline = NULL;
  if (g_gpu.taau_composite_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.taau_composite_pipeline);
  g_gpu.taau_composite_pipeline = NULL;
  release_temporal_targets(false, false, false);
  if (g_gpu.motion_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.motion_pipeline);
  g_gpu.motion_pipeline = NULL;
  if (g_gpu.motion_pipeline_rg16) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.motion_pipeline_rg16);
  g_gpu.motion_pipeline_rg16 = NULL;
  if (g_gpu.inspect_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.inspect_pipeline);
  g_gpu.inspect_pipeline = NULL;
  if (g_gpu.reactive_opaque) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.reactive_opaque);
  g_gpu.reactive_opaque = NULL;
  for (unsigned i = 0; i < 6; i++) {
    if (g_gpu.reactive_pbr[i]) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.reactive_pbr[i]);
    g_gpu.reactive_pbr[i] = NULL;
  }
  if (g_gpu.capture.texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.capture.texture);
  clear_custom_draws();
  free(g_gpu.joint_data);
  g_gpu.joint_data = NULL;
  free(g_gpu.draws);
  g_gpu.draws = NULL;
  g_gpu.draw_count = g_gpu.draw_capacity = 0;
  pp_release_programs();
  pp_profile_shutdown();
  uploads_finish(g_gpu.device, false);
  if (g_gpu.pending_gizmo_verts) {
    free(g_gpu.pending_gizmo_verts);
    g_gpu.pending_gizmo_verts = NULL;
  }
  if (g_gpu.pending_ui_verts) {
    free(g_gpu.pending_ui_verts);
    g_gpu.pending_ui_verts = NULL;
  }
  if (!g_gpu.device) return;

  for (int i = 0; i < MAX_GPU_MESHES; i++) {
    if (g_gpu.meshes[i].in_use) {
      if (g_gpu.meshes[i].skin) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.meshes[i].skin);
      if (g_gpu.meshes[i].vertex_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.meshes[i].vertex_buf);
      if (g_gpu.meshes[i].index_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.meshes[i].index_buf);
      g_gpu.meshes[i].in_use = false;
    }
  }
  for (int i = 0; i < MAX_GPU_TEXTURES; i++) {
    if (g_gpu.textures[i].in_use) {
      if (g_gpu.textures[i].texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.textures[i].texture);
      if (g_gpu.textures[i].depth) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.textures[i].depth);
      g_gpu.textures[i].in_use = false;
    }
  }
  if (g_gpu.palette) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.palette);
  if (g_gpu.instances) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.instances);
  if (g_gpu.instance_upload) SDL_ReleaseGPUTransferBuffer(g_gpu.device, g_gpu.instance_upload);
  if (g_gpu.gizmo_transfer_buf) SDL_ReleaseGPUTransferBuffer(g_gpu.device, g_gpu.gizmo_transfer_buf);
  if (g_gpu.ui_transfer_buf) SDL_ReleaseGPUTransferBuffer(g_gpu.device, g_gpu.ui_transfer_buf);
  if (g_gpu.gizmo_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.gizmo_buf);
  if (g_gpu.ui_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.ui_buf);
  if (g_gpu.white_texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.white_texture);
  if (g_gpu.fsr_input) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.fsr_input);
  if (g_gpu.fsr_output) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.fsr_output);
  if (g_gpu.scaled_depth.texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.scaled_depth.texture);
  if (g_gpu.window_depth.texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.window_depth.texture);
  if (g_gpu.repeat_sampler) SDL_ReleaseGPUSampler(g_gpu.device, g_gpu.repeat_sampler);
  if (g_gpu.clamp_sampler) SDL_ReleaseGPUSampler(g_gpu.device, g_gpu.clamp_sampler);
  if (g_gpu.nearest_sampler) SDL_ReleaseGPUSampler(g_gpu.device, g_gpu.nearest_sampler);
  if (g_gpu.shadow_sampler) SDL_ReleaseGPUSampler(g_gpu.device, g_gpu.shadow_sampler);
  if (g_gpu.shadow_depth_tex) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.shadow_depth_tex);
  if (g_gpu.hdr_color_tex) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.hdr_color_tex);
  if (g_gpu.bloom_tex_a) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.bloom_tex_a);
  if (g_gpu.bloom_tex_b) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.bloom_tex_b);
  if (g_gpu.shadow_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.shadow_pipeline);
  if (g_gpu.shadow_pipeline_double) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.shadow_pipeline_double);
  for (unsigned target = 0; target < 3; target++) {
    for (unsigned side = 0; side < 2; side++) {
      if (g_gpu.additive[target][side]) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.additive[target][side]);
      if (g_gpu.sprite_pipelines[target][side]) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.sprite_pipelines[target][side]);
    }
  }
  if (g_gpu.pbr_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_pipeline);
  if (g_gpu.pbr_opaque_double) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_opaque_double);
  if (g_gpu.pbr_blend_cull) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_blend_cull);
  if (g_gpu.pbr_blend_double) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_blend_double);
  if (g_gpu.pbr_hdr_opaque_cull) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_hdr_opaque_cull);
  if (g_gpu.pbr_hdr_opaque_double) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_hdr_opaque_double);
  if (g_gpu.pbr_hdr_blend_cull) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_hdr_blend_cull);
  if (g_gpu.pbr_hdr_blend_double) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_hdr_blend_double);
  if (g_gpu.easu) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.easu);
  if (g_gpu.rcas) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.rcas);
  if (g_gpu.rcas_overlay) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.rcas_overlay);
  if (g_gpu.post_hdr_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.post_hdr_pipeline);
  if (g_gpu.post_sdr_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.post_sdr_pipeline);
  if (g_gpu.post_composite_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.post_composite_pipeline);
  if (g_gpu.post_composite_overlay_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.post_composite_overlay_pipeline);
  if (g_gpu.ms_color) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.ms_color);
  if (g_gpu.ms_depth) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.ms_depth);
  for (unsigned i = 0; i < 4; i++) {
    if (g_gpu.ms_pbr[i]) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.ms_pbr[i]);
  }
  if (g_gpu.hdr_gizmo) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.hdr_gizmo);
  if (g_gpu.ms_gizmo) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.ms_gizmo);
  if (g_gpu.gizmo_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.gizmo_pipeline);
  if (g_gpu.ui_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.ui_pipeline);
  if (g_gpu.window) SDL_ReleaseWindowFromGPUDevice(g_gpu.device, g_gpu.window);
  SDL_DestroyGPUDevice(g_gpu.device);
  memset(&g_gpu, 0, sizeof(g_gpu));
}

bool parts_and_patterns_gpu_is_available(void) {
  return g_gpu.device != NULL && g_gpu.pbr_pipeline != NULL;
}

bool parts_and_patterns_gpu_begin_uploads(void) {
  if (!parts_and_patterns_gpu_is_available() || g_gpu.batching || g_gpu.frame_active) return false;
  g_gpu.batching = true;
  return true;
}

bool parts_and_patterns_gpu_end_uploads(bool commit) {
  if (!g_gpu.batching) return false;
  g_gpu.batching = false;
  return uploads_finish(g_gpu.device, commit);
}

bool parts_and_patterns_gpu_upload_mesh(uint32_t id, const float *v, size_t n, const uint32_t *indices, size_t count) {
  return parts_and_patterns_gpu_upload_skinned(id, v, n, indices, count, NULL);
}

bool parts_and_patterns_gpu_upload_skinned(
  uint32_t mesh_id,
  const float *vertices,
  size_t vertex_float_count,
  const uint32_t *indices,
  size_t index_count,
  const float *skin
) {
  if (!parts_and_patterns_gpu_is_available() || !vertices || !indices || vertex_float_count == 0 || index_count == 0) {
    return false;
  }

  uint32_t vb_size = 0;
  uint32_t ib_size = 0;
  uint32_t total_size = 0;
  if (!checked_mul_size_to_u32(vertex_float_count, sizeof(float), &vb_size) ||
      !checked_mul_size_to_u32(index_count, sizeof(uint32_t), &ib_size) ||
      !checked_add_u32(vb_size, ib_size, &total_size)) {
    return false;
  }

  if (skin) {
    if (vertex_float_count % 8) return false;
    for (size_t i = 0; i < index_count; i++) if (indices[i] >= vertex_float_count / 8) return false;
  }
  GpuMeshSlot *slot = find_mesh_slot(mesh_id, true);
  if (!slot || slot->pending) return false;
  if (!uploads_stage_mesh(g_gpu.device, slot, vertices, vb_size, indices, ib_size, skin)) {
    if (!slot->vertex_buf) slot->in_use = false;
    return false;
  }
  return g_gpu.batching || uploads_finish(g_gpu.device, true);
}

bool parts_and_patterns_gpu_upload_texture(
  uint32_t tex_id,
  uint32_t width,
  uint32_t height,
  const uint8_t *rgba_pixels
) {
  if (!parts_and_patterns_gpu_is_available() || tex_id == 0 || !rgba_pixels || width == 0 || height == 0) {
    return false;
  }
  uint32_t byte_size = 0;
  if (!checked_rgba_byte_size(width, height, &byte_size)) {
    return false;
  }
  GpuTexSlot *slot = find_tex_slot(tex_id, true);
  if (!slot || slot->pending || (slot->depth && g_gpu.frame_active)) return false;
  if (!uploads_stage_texture(g_gpu.device, slot, width, height, rgba_pixels)) {
    if (!slot->texture) slot->in_use = false;
    return false;
  }
  return g_gpu.batching || uploads_finish(g_gpu.device, true);
}

bool parts_and_patterns_gpu_create_render_texture(uint32_t id, uint32_t width, uint32_t height) {
  if (!id || !width || !height || width > 8192 || height > 8192 || g_gpu.frame_active ||
      !g_gpu.pbr_hdr_opaque_cull || !g_gpu.pbr_hdr_opaque_double || !g_gpu.pbr_hdr_blend_cull || !g_gpu.pbr_hdr_blend_double ||
      !g_gpu.additive[1][0] || !g_gpu.additive[1][1]) return false;
  GpuTexSlot *slot = find_tex_slot(id, true);
  if (!slot || slot->pending) return false;
  if (!uploads_stage_target(g_gpu.device, slot, width, height, g_gpu.hdr_format, g_gpu.depth_format)) {
    if (!slot->texture) slot->in_use = false;
    return false;
  }
  return g_gpu.batching || uploads_finish(g_gpu.device, true);
}

bool parts_and_patterns_gpu_set_camera_target(uint32_t id) {
  if (!g_gpu.frame_active || !g_gpu.camera_count) return false;
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  if (cam->draw_count) return false;
  GpuTexSlot *slot = find_tex_slot(id, false);
  if (!slot || !slot->depth || slot->pending) {
    // Never let an unavailable target redirect its pass to the window.
    g_gpu.camera_count--;
    return false;
  }
  cam->target = slot;
  cam->clear_color_target = true;
  for (uint32_t i = 0; i + 1 < g_gpu.camera_count; i++) {
    if (g_gpu.cameras[i].target == slot) cam->clear_color_target = false;
  }
  return true;
}

bool parts_and_patterns_gpu_delete_mesh(uint32_t mesh_id) {
  if (!g_gpu.device) return false;
  GpuMeshSlot *slot = find_mesh_slot(mesh_id, false);
  if (!slot || slot->pending) return false;
  if (g_gpu.frame_active) {
    for (uint32_t i = 0; i < g_gpu.draw_count; i++) {
      if (g_gpu.draws[i].mesh_slot == slot) {
        g_gpu.draws[i].mesh_slot = NULL;
      }
    }
  }
  if (slot->skin) SDL_ReleaseGPUBuffer(g_gpu.device, slot->skin);
  if (slot->vertex_buf) SDL_ReleaseGPUBuffer(g_gpu.device, slot->vertex_buf);
  if (slot->index_buf) SDL_ReleaseGPUBuffer(g_gpu.device, slot->index_buf);
  memset(slot, 0, sizeof(*slot));
  return true;
}

bool parts_and_patterns_gpu_delete_texture(uint32_t tex_id) {
  if (!g_gpu.device || tex_id == 0) return false;
  GpuTexSlot *slot = find_tex_slot(tex_id, false);
  if (!slot || slot->pending) return false;
  if (slot->depth) {
    for (uint32_t i = 0; i < g_gpu.camera_count; i++) {
      if (g_gpu.cameras[i].target == slot) return false;
    }
  }
  if (g_gpu.frame_active) {
    for (uint32_t i = 0; i < g_gpu.draw_count; i++) {
      for (unsigned j = 0; j < 4; j++) {
        if (g_gpu.draws[i].maps[j] == slot) g_gpu.draws[i].maps[j] = NULL;
      }
      if (g_gpu.draws[i].tex_slot == slot) {
        g_gpu.draws[i].tex_slot = NULL;
      }
    }
  }
  if (slot->depth) {
    SDL_ReleaseGPUTexture(g_gpu.device, slot->depth);
  }
  if (slot->texture) SDL_ReleaseGPUTexture(g_gpu.device, slot->texture);
  memset(slot, 0, sizeof(*slot));
  return true;
}

static bool push_camera_pass(
  bool clear_color_target,
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights,
  size_t lights_float_count
) {
  if (!g_gpu.frame_active || !view_proj_16 || !light_view_proj_16 || !camera_pos_4 || !lights || lights_float_count < 16) {
    return false;
  }
  if (g_gpu.camera_count >= MAX_FRAME_CAMERAS) {
    return false;
  }
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count++];
  memset(cam, 0, sizeof(*cam));
  cam->clear_color_target = clear_color_target;
  cam->has_shadow_casters = false;
  cam->clear_color[0] = clear_r;
  cam->clear_color[1] = clear_g;
  cam->clear_color[2] = clear_b;
  cam->clear_color[3] = clear_a;

  memcpy(cam->vs_uniform, view_proj_16, 16 * sizeof(float));
  memcpy(cam->vs_uniform + 16, light_view_proj_16, 16 * sizeof(float));
  memcpy(cam->vs_uniform + 32, camera_pos_4, 4 * sizeof(float));

  unpack_lights_uniform(lights, lights_float_count, camera_pos_4, cam->fs_lights);

  // Older callers supply only the primary light projection.
  float *lighting = cam->fs_lights;
  if (!(lighting[SHADOW_COUNT] >= 1 && lighting[SHADOW_COUNT] <= 10)) {
    lighting[SHADOW_COUNT] = lighting[11] >= 0 ? 1 : 0;
    lighting[POINT_SHADOW] = lighting[SPOT_SHADOW] = -1;
    lighting[CASCADE_ENDS] = lighting[CASCADE_ENDS + 1] = lighting[CASCADE_ENDS + 2] = 1e10f;
    memcpy(lighting + SHADOW_MATRICES, light_view_proj_16, 16 * sizeof(float));
  }
  unsigned tiles = (unsigned)lighting[SHADOW_COUNT];
  lighting[SHADOW_GRID] = tiles <= 1 ? 1 : tiles <= 4 ? 2 : tiles <= 9 ? 3 : 4;
  cam->render_scale = 1.0f;
  cam->post_fx[0] = 0.0f;
  cam->post_fx[1] = 1.0f;
  cam->post_fx[2] = cam->fs_lights[12];
  cam->post_fx[3] = cam->fs_lights[13];
  cam->post_fx[4] = cam->fs_lights[14];
  cam->draw_start = g_gpu.draw_count;
  cam->draw_count = 0;
  return true;
}

bool parts_and_patterns_gpu_begin_frame_lights(
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights,
  size_t lights_float_count
) {
  if (g_gpu.batching || !parts_and_patterns_gpu_is_available() || !view_proj_16 || !light_view_proj_16 || !camera_pos_4 || !lights || lights_float_count < 16) {
    return false;
  }
  clear_custom_draws();
  g_gpu.frame_active = true;
  g_gpu.camera_count = 0;
  g_gpu.draw_count = 0;
  g_gpu.motion_count = 0;
  g_gpu.joint_bytes = g_gpu.history_bytes = 0;
  g_gpu.pending_gizmo_floats = 0;
  g_gpu.pending_ui_floats = 0;
  g_gpu.ui_batch_count = 0;

  if (!push_camera_pass(true, clear_r, clear_g, clear_b, clear_a, view_proj_16, light_view_proj_16, camera_pos_4, lights, lights_float_count)) {
    g_gpu.frame_active = false;
    return false;
  }
  return true;
}

bool parts_and_patterns_gpu_begin_frame(
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights_16
) {
  return parts_and_patterns_gpu_begin_frame_lights(
    clear_r,
    clear_g,
    clear_b,
    clear_a,
    view_proj_16,
    light_view_proj_16,
    camera_pos_4,
    lights_16,
    16
  );
}

bool parts_and_patterns_gpu_begin_camera(
  bool clear_color_target,
  float clear_r,
  float clear_g,
  float clear_b,
  float clear_a,
  const float *view_proj_16,
  const float *light_view_proj_16,
  const float *camera_pos_4,
  const float *lights,
  size_t lights_float_count
) {
  return push_camera_pass(
    clear_color_target,
    clear_r,
    clear_g,
    clear_b,
    clear_a,
    view_proj_16,
    light_view_proj_16,
    camera_pos_4,
    lights,
    lights_float_count
  );
}

void parts_and_patterns_gpu_set_reactive_view(void) {
  if (!g_gpu.frame_active || !g_gpu.camera_count) return;
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  cam->view = VIEW_REACTIVE;
}

void parts_and_patterns_gpu_set_temporal_view(bool motion, const float *matrices) {
  if (!g_gpu.frame_active || !g_gpu.camera_count || !matrices) return;
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  cam->view = motion ? VIEW_MOTION : VIEW_DEPTH;
  memcpy(cam->stable_matrices, matrices, sizeof(cam->stable_matrices));
}

void parts_and_patterns_gpu_set_taa(const float *data) {
  if (!g_gpu.frame_active || !g_gpu.camera_count || !data) return;
  parts_and_patterns_gpu_set_temporal_view(true, data);
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  cam->taa = true;
  memcpy(&cam->camera_id, data + 32, sizeof(uint32_t));
  cam->reuse = data[33] > 0;
  cam->history_weight = data[34] >= 0 && data[34] < 1 ? data[34] : 0.875f;
  cam->sharpness = data[35] >= 0 && data[35] <= 1 ? data[35] : 0;
  memcpy(cam->reproject, data + 36, sizeof(cam->reproject));
  cam->jitter_ndc[0] = data[52];
  cam->jitter_ndc[1] = data[53];
}

// Keep previous transforms out of the normal instance stream. Use draw indices
// because the pending draw array can move while queuing subsequent meshes.
void parts_and_patterns_gpu_draw_motion_mesh(uint32_t id, const float *model, const float *material,
  size_t floats, uint32_t tex, bool cast, uint32_t flags, const float *previous) {
  uint32_t index = g_gpu.draw_count;
  parts_and_patterns_gpu_draw_mesh_ex(id, model, material, floats, tex, cast, flags);
  if (index == g_gpu.draw_count || !previous || g_gpu.cameras[g_gpu.camera_count-1].view != VIEW_MOTION ||
      (flags & (PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND | PARTS_AND_PATTERNS_DRAW_FLAG_SHADOW_ONLY))) return;
  queue_motion(index, previous);
}

static void queue_motion(uint32_t index, const float *previous) {
  if (g_gpu.motion_count == g_gpu.motion_capacity) {
    uint32_t cap, bytes;
    if (!checked_grow_u32(g_gpu.motion_capacity, 64, g_gpu.motion_count + 1, &cap) ||
        !checked_mul_size_to_u32(cap, sizeof(MotionDraw), &bytes)) return;
    MotionDraw *next = realloc(g_gpu.motion_draws, bytes);
    if (!next) return;
    g_gpu.motion_draws = next;
    g_gpu.motion_capacity = cap;
  }
  MotionDraw *draw = &g_gpu.motion_draws[g_gpu.motion_count++];
  draw->index = index;
  memcpy(draw->previous, previous, sizeof(draw->previous));
}

void parts_and_patterns_gpu_set_render_scale(float scale, bool fsr1) {
  if (!g_gpu.frame_active || !g_gpu.camera_count) return;
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  cam->fsr1 = fsr1;
  cam->render_scale = scale > 0 && scale <= 1 ? scale : 1.0f;
}

static uint32_t scene_extent(uint32_t output, float scale) {
  uint32_t pixels = (uint32_t)(output * (double)scale + 0.5);
  return pixels ? pixels : 1;
}

void parts_and_patterns_gpu_set_camera_post_fx(
  float bloom_intensity,
  float bloom_threshold,
  float exposure,
  float saturation,
  uint32_t tonemap_mode,
  bool fxaa
) {
  if (!g_gpu.frame_active || g_gpu.camera_count == 0) return;
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  cam->post_fx[0] = bloom_intensity;
  cam->post_fx[1] = bloom_threshold;
  cam->post_fx[2] = exposure;
  cam->post_fx[3] = saturation;
  cam->fxaa = fxaa;
  cam->post_fx[4] = (float)(tonemap_mode <= PARTS_AND_PATTERNS_TONEMAP_AGX ? tonemap_mode : PARTS_AND_PATTERNS_TONEMAP_ACES);
  cam->fs_lights[12] = exposure;
  cam->fs_lights[13] = saturation;
  cam->fs_lights[14] = cam->post_fx[4];
}

void parts_and_patterns_gpu_draw_mesh_ex(
  uint32_t mesh_id,
  const float *model_16,
  const float *material,
  size_t material_float_count,
  uint32_t base_tex_id,
  bool cast_shadows,
  uint32_t draw_flags
) {
  if (!g_gpu.frame_active || g_gpu.camera_count == 0 || !model_16 || !material || material_float_count < 12 || !reserve_draw()) {
    return;
  }
  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  PendingMeshDraw *d = &g_gpu.draws[g_gpu.draw_count++];
  d->custom = NULL;
  d->joint_start = d->joint_count = 0;
  d->mesh_id = mesh_id;
  d->base_tex_id = base_tex_id;
  d->cast_shadows = cast_shadows;
  d->flags = draw_flags;
  d->mesh_slot = find_mesh_slot(mesh_id, false);
  d->tex_slot = base_tex_id != 0 ? find_tex_slot(base_tex_id, false) : NULL;
  memcpy(d->model, model_16, 16 * sizeof(float));
  memset(d->maps, 0, sizeof(d->maps));
  memset(d->material, 0, sizeof(d->material));
  d->material[14] = d->material[15] = 1.0f;
  d->material[18] = (draw_flags & PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND) ? -2.0f : -1.0f;
  size_t floats = material_float_count >= 20 ? 20 : material_float_count >= 16 ? 16 : 12;
  memcpy(d->material, material, floats * sizeof(float));
  if (material_float_count >= 24) {
    // Generational handles use all 32 bits. Do not convert them through float.
    uint32_t ids[4];
    memcpy(ids, material + 20, sizeof(ids));
    for (unsigned j = 0; j < 4; j++) {
      if (ids[j]) d->maps[j] = find_tex_slot(ids[j], false);
    }
  }
  if (d->tex_slot && d->tex_slot->depth) d->material[11] += 2.0f;
  cam->draw_count++;
  if (cast_shadows) {
    cam->has_shadow_casters = true;
  }
}

void parts_and_patterns_gpu_draw_sprites(
  uint32_t mesh_id,
  uint32_t count,
  const float *packed_floats,
  const uint32_t *packed_meta
) {
  if (!g_gpu.frame_active || g_gpu.camera_count == 0 || count == 0 || !packed_floats || !packed_meta) {
    return;
  }
  GpuMeshSlot *mesh_slot = find_mesh_slot(mesh_id, false);
  if (!mesh_slot) {
    return;
  }
  uint32_t needed_draws = 0;
  if (!checked_add_u32(g_gpu.draw_count, count, &needed_draws)) {
    return;
  }
  if (needed_draws > g_gpu.draw_capacity) {
    uint32_t cap = 0, bytes = 0;
    if (!checked_grow_u32(g_gpu.draw_capacity, 256, needed_draws, &cap) ||
        !checked_mul_size_to_u32(cap, sizeof(PendingMeshDraw), &bytes)) {
      return;
    }
    PendingMeshDraw *next = realloc(g_gpu.draws, bytes);
    if (!next) {
      return;
    }
    g_gpu.draws = next;
    g_gpu.draw_capacity = cap;
  }

  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  PendingMeshDraw *dst = g_gpu.draws + g_gpu.draw_count;
  uint32_t last_tex_id = 0;
  GpuTexSlot *last_tex_slot = NULL;
  for (uint32_t i = 0; i < count; ++i) {
    const float *f = packed_floats + (size_t)i * 24;
    const uint32_t tex_id = packed_meta[(size_t)i * 2];
    const uint32_t flags = packed_meta[(size_t)i * 2 + 1];
    GpuTexSlot *tex_slot = NULL;
    if (tex_id != 0) {
      if (tex_id == last_tex_id) {
        tex_slot = last_tex_slot;
      } else {
        tex_slot = find_tex_slot(tex_id, false);
        last_tex_id = tex_id;
        last_tex_slot = tex_slot;
      }
    }
    PendingMeshDraw *d = &dst[i];
    d->custom = NULL;
    d->joint_start = 0;
    d->joint_count = 0;
    d->mesh_id = mesh_id;
    d->base_tex_id = tex_id;
    d->cast_shadows = false;
    d->flags = flags;
    d->mesh_slot = mesh_slot;
    d->tex_slot = tex_slot;
    memcpy(d->model, f, 16 * sizeof(float));
    memset(d->maps, 0, sizeof(d->maps));
    memset(d->material, 0, sizeof(d->material));
    memcpy(d->material, f + 16, 4 * sizeof(float));
    d->material[8] = 1.0f;
    d->material[9] = 1.0f;
    d->material[11] = (tex_slot && tex_slot->depth) ? 3.0f : 1.0f;
    memcpy(d->material + 12, f + 20, 4 * sizeof(float));
    d->material[18] = -2.0f;
  }
  g_gpu.draw_count = needed_draws;
  cam->draw_count += count;
}

uint32_t parts_and_patterns_gpu_draw_meshes(
  uint32_t count,
  const float *packed_floats,
  const uint32_t *packed_meta,
  uint32_t material_count,
  const float *material_floats,
  const uint32_t *material_meta,
  bool shadows_enabled
) {
  if (!g_gpu.frame_active || g_gpu.camera_count == 0 || count == 0 || material_count == 0 ||
      !packed_floats || !packed_meta || !material_floats || !material_meta) {
    return 0;
  }
  uint32_t needed_draws = 0;
  if (!checked_add_u32(g_gpu.draw_count, count, &needed_draws)) {
    return 0;
  }
  if (needed_draws > g_gpu.draw_capacity) {
    uint32_t cap = 0, bytes = 0;
    if (!checked_grow_u32(g_gpu.draw_capacity, 256, needed_draws, &cap) ||
        !checked_mul_size_to_u32(cap, sizeof(PendingMeshDraw), &bytes)) {
      return 0;
    }
    PendingMeshDraw *next = realloc(g_gpu.draws, bytes);
    if (!next) {
      return 0;
    }
    g_gpu.draws = next;
    g_gpu.draw_capacity = cap;
  }

  PendingCameraPass *cam = &g_gpu.cameras[g_gpu.camera_count - 1];
  PendingMeshDraw *dst = g_gpu.draws + g_gpu.draw_count;

  bool has_last_mesh = false;
  uint32_t last_mesh_id = 0;
  GpuMeshSlot *last_mesh_slot = NULL;

  uint32_t last_mat_idx = UINT32_MAX;
  uint32_t last_base_tex_id = 0;
  GpuTexSlot *last_base_tex_slot = NULL;
  GpuTexSlot *last_map_slots[4] = { NULL, NULL, NULL, NULL };

  uint32_t written = 0;
  uint32_t total_tris = 0;

  for (uint32_t i = 0; i < count; ++i) {
    const uint32_t mesh_id = packed_meta[(size_t)i * 3];
    const uint32_t mat_idx = packed_meta[(size_t)i * 3 + 1];
    const uint32_t raw_flags = packed_meta[(size_t)i * 3 + 2];
    if (mat_idx >= material_count) continue;

    GpuMeshSlot *mesh_slot;
    if (has_last_mesh && mesh_id == last_mesh_id) {
      mesh_slot = last_mesh_slot;
    } else {
      mesh_slot = find_mesh_slot(mesh_id, false);
      has_last_mesh = true;
      last_mesh_id = mesh_id;
      last_mesh_slot = mesh_slot;
    }

    const float *mat_f = material_floats + (size_t)mat_idx * 24;
    if (mat_idx != last_mat_idx) {
      last_mat_idx = mat_idx;
      last_base_tex_id = material_meta[(size_t)mat_idx * 2];
      last_base_tex_slot = last_base_tex_id != 0 ? find_tex_slot(last_base_tex_id, false) : NULL;
      uint32_t ids[4];
      memcpy(ids, mat_f + 20, sizeof(ids));
      for (unsigned j = 0; j < 4; ++j) {
        last_map_slots[j] = ids[j] ? find_tex_slot(ids[j], false) : NULL;
      }
    }

    const float *pf = packed_floats + (size_t)i * 20;
    const float *tint = pf + 16;

    PendingMeshDraw *d = &dst[written++];
    d->custom = NULL;
    d->joint_start = 0;
    d->joint_count = 0;
    d->mesh_id = mesh_id;
    d->base_tex_id = last_base_tex_id;
    d->cast_shadows = false;
    d->flags = (raw_flags & 1u) ? PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED : 0u;
    d->mesh_slot = mesh_slot;
    d->tex_slot = last_base_tex_slot;
    memcpy(d->model, pf, 16 * sizeof(float));
    memcpy(d->maps, last_map_slots, sizeof(d->maps));
    memcpy(d->material, mat_f, 20 * sizeof(float));
    d->material[0] *= tint[0];
    d->material[1] *= tint[1];
    d->material[2] *= tint[2];
    d->material[3] *= tint[3];
    d->material[10] = (shadows_enabled && (raw_flags & 2u)) ? 1.0f : 0.0f;
    if (last_base_tex_slot && last_base_tex_slot->depth) d->material[11] += 2.0f;
    if (mesh_slot) {
      total_tris += mesh_slot->index_count / 3u;
    }
  }

  g_gpu.draw_count += written;
  cam->draw_count += written;
  return total_tris;
}

// Prior poses immediately follow their current pose. Budget them separately
// so a motion pass cannot consume the 64 MiB reserved for current animation.
bool parts_and_patterns_gpu_draw_skinned_motion(uint32_t id, const float *model, const float *material,
    size_t floats, uint32_t tex, bool cast, uint32_t flags, const float *pose, size_t length,
    const float *previous, const float *previous_pose, size_t previous_length) {
  uint32_t bytes, total;
  if (!g_gpu.frame_active || !g_gpu.camera_count || !pose || !length || length % 16 ||
      !checked_mul_size_to_u32(length, sizeof(float), &bytes) ||
      !checked_add_u32(g_gpu.joint_bytes, bytes, &total) ||
      total - g_gpu.history_bytes > 64u * 1024 * 1024) return false;
  bool motion = previous && previous_pose && previous_length == length &&
      g_gpu.cameras[g_gpu.camera_count - 1].view == VIEW_MOTION &&
      !(flags & (PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND | PARTS_AND_PATTERNS_DRAW_FLAG_SHADOW_ONLY));
  if (motion) total += bytes; // At most one matching history per current pose.
  GpuMeshSlot *slot = find_mesh_slot(id, false);
  if (!slot || !slot->skin || length / 16 < slot->required_joints) return false;
  if (total > g_gpu.joint_capacity) {
    uint32_t capacity;
    if (!checked_grow_u32(g_gpu.joint_capacity, 4096, total, &capacity)) return false;
    float *data = realloc(g_gpu.joint_data, capacity);
    if (!data) return false;
    g_gpu.joint_data = data;
    g_gpu.joint_capacity = capacity;
  }
  uint32_t index = g_gpu.draw_count;
  if (motion) parts_and_patterns_gpu_draw_motion_mesh(id, model, material, floats, tex, cast, flags, previous);
  else parts_and_patterns_gpu_draw_mesh_ex(id, model, material, floats, tex, cast, flags);
  if (index == g_gpu.draw_count) return false;
  PendingMeshDraw *d = &g_gpu.draws[index];
  d->joint_start = g_gpu.joint_bytes / 64;
  d->joint_count = bytes / 64;
  float *dest = g_gpu.joint_data + g_gpu.joint_bytes / sizeof(float);
  memcpy(dest, pose, bytes);
  if (motion) {
    memcpy(dest + length, previous_pose, bytes);
    g_gpu.history_bytes += bytes;
  }
  g_gpu.joint_bytes = total;
  return true;
}

bool parts_and_patterns_gpu_draw_skinned(uint32_t id, const float *model, const float *material,
    size_t floats, uint32_t tex, bool cast, uint32_t flags, const float *pose, size_t length) {
  return parts_and_patterns_gpu_draw_skinned_motion(id, model, material, floats, tex, cast, flags,
      pose, length, NULL, NULL, 0);
}

void parts_and_patterns_gpu_draw_mesh(
  uint32_t mesh_id,
  const float *model_16,
  const float *material_12,
  uint32_t base_tex_id,
  bool cast_shadows
) {
  parts_and_patterns_gpu_draw_mesh_ex(mesh_id, model_16, material_12, 12, base_tex_id, cast_shadows, 0u);
}

void parts_and_patterns_gpu_draw_gizmo_lines(const float *vertices, size_t float_count) {
  if (!g_gpu.frame_active || !vertices || float_count < 14 || (float_count % 14) != 0) return;
  size_t needed = 0;
  if (!checked_add_size(g_gpu.pending_gizmo_floats, float_count, &needed)) return;
  if (needed > (size_t)UINT32_MAX / sizeof(float)) return;
  if (needed > g_gpu.pending_gizmo_cap) {
    size_t next_cap = 0;
    if (!checked_grow_float_cap(g_gpu.pending_gizmo_cap, 1024, needed, &next_cap)) return;
    float *grown = (float *)realloc(g_gpu.pending_gizmo_verts, next_cap * sizeof(float));
    if (!grown) return;
    g_gpu.pending_gizmo_verts = grown;
    g_gpu.pending_gizmo_cap = next_cap;
  }
  memcpy(g_gpu.pending_gizmo_verts + g_gpu.pending_gizmo_floats, vertices, float_count * sizeof(float));
  g_gpu.pending_gizmo_floats = needed;
}

void parts_and_patterns_gpu_draw_ui_quads(const float *vertices, size_t float_count, uint32_t tex_id) {
  if (!g_gpu.frame_active || !vertices || float_count < 24 || (float_count % 8) != 0 || g_gpu.ui_batch_count >= MAX_UI_BATCHES) return;
  size_t needed = 0;
  if (!checked_add_size(g_gpu.pending_ui_floats, float_count, &needed)) return;
  if (needed > (size_t)UINT32_MAX / sizeof(float)) return;
  if (needed > g_gpu.pending_ui_cap) {
    size_t next_cap = 0;
    if (!checked_grow_float_cap(g_gpu.pending_ui_cap, 4096, needed, &next_cap)) return;
    float *grown = (float *)realloc(g_gpu.pending_ui_verts, next_cap * sizeof(float));
    if (!grown) return;
    g_gpu.pending_ui_verts = grown;
    g_gpu.pending_ui_cap = next_cap;
  }
  uint32_t vert_offset = (uint32_t)(g_gpu.pending_ui_floats / 8);
  uint32_t vert_count = (uint32_t)(float_count / 8);
  memcpy(g_gpu.pending_ui_verts + g_gpu.pending_ui_floats, vertices, float_count * sizeof(float));
  g_gpu.pending_ui_floats = needed;

  PendingUiBatch *b = &g_gpu.ui_batches[g_gpu.ui_batch_count++];
  b->tex_id = tex_id;
  b->vertex_offset = vert_offset;
  b->vertex_count = vert_count;
}

// Keep submission order for transparency. Only merge adjacent compatible draws.
static uint32_t instance_run(uint32_t first, uint32_t end, bool shadow) {
  const PendingMeshDraw *a = &g_gpu.draws[first];
  uint32_t i = first + 1;
  for (; i < end; i++) {
    const PendingMeshDraw *b = &g_gpu.draws[i];
    if (b->custom || a->mesh_slot != b->mesh_slot || a->tex_slot != b->tex_slot ||
        a->flags != b->flags || a->cast_shadows != b->cast_shadows ||
        memcmp(a->maps, b->maps, sizeof(a->maps)) ||
        memcmp(a->material + 4, b->material + 4, 8 * sizeof(float)) ||
        memcmp(a->material + 16, b->material + 16, 3 * sizeof(float)) ||
        (shadow && a->material[3] != b->material[3])) break;
  }
  return i - first;
}

static bool upload_instances(SDL_GPUCommandBuffer *cmd) {
  if (!g_gpu.draw_count) return true;
  uint32_t bytes, total;
  uint32_t palette_bytes = g_gpu.joint_bytes ? g_gpu.joint_bytes : 64;
  if (palette_bytes > g_gpu.palette_capacity) {
    uint32_t cap;
    if (!checked_grow_u32(g_gpu.palette_capacity, 64, palette_bytes, &cap)) return false;
    SDL_GPUBufferCreateInfo info = { .usage = SDL_GPU_BUFFERUSAGE_GRAPHICS_STORAGE_READ, .size = cap };
    SDL_GPUBuffer *buffer = SDL_CreateGPUBuffer(g_gpu.device, &info);
    if (!buffer) return false;
    if (g_gpu.palette) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.palette);
    g_gpu.palette = buffer;
    g_gpu.palette_capacity = cap;
  }
  if (!checked_mul_size_to_u32(g_gpu.draw_count, sizeof(Instance), &bytes) ||
      !checked_add_u32(bytes, palette_bytes, &total) ||
      !ensure_gpu_vertex_buffer(&g_gpu.instances, &g_gpu.instance_cap, 4096, bytes) ||
      !ensure_gpu_transfer_buffer(&g_gpu.instance_upload, &g_gpu.instance_upload_cap, 4096, total)) return false;
  Instance *out = SDL_MapGPUTransferBuffer(g_gpu.device, g_gpu.instance_upload, true);
  if (!out) return false;
  for (uint32_t i = 0; i < g_gpu.draw_count; i++) {
    const PendingMeshDraw *d = &g_gpu.draws[i];
    out[i].skin[0] = (float)d->joint_start;
    out[i].skin[1] = (float)d->joint_count;
    out[i].skin[2] = out[i].skin[3] = 0;
    memcpy(out[i].model, d->model, sizeof(out[i].model));
    memcpy(out[i].tint, d->material, sizeof(out[i].tint));
    memcpy(out[i].rect, d->material + 12, sizeof(out[i].rect));
  }
  if (g_gpu.joint_bytes) memcpy((uint8_t *)out + bytes, g_gpu.joint_data, palette_bytes);
  else memset((uint8_t *)out + bytes, 0, palette_bytes);
  SDL_UnmapGPUTransferBuffer(g_gpu.device, g_gpu.instance_upload);
  SDL_GPUCopyPass *copy = SDL_BeginGPUCopyPass(cmd);
  if (!copy) return false;
  SDL_GPUTransferBufferLocation src = { .transfer_buffer = g_gpu.instance_upload };
  SDL_GPUBufferRegion dst = { .buffer = g_gpu.instances, .size = bytes };
  SDL_UploadToGPUBuffer(copy, &src, &dst, true);
  src.offset = bytes;
  dst.buffer = g_gpu.palette;
  dst.size = palette_bytes;
  SDL_UploadToGPUBuffer(copy, &src, &dst, true);
  SDL_EndGPUCopyPass(copy);
  return true;
}

static void draw_instances(SDL_GPURenderPass *pass, uint32_t first, uint32_t count, uint32_t indices, bool bind_skin) {
  if (bind_skin) {
    SDL_GPUBuffer *skin = g_gpu.draws[first].mesh_slot->skin;
    SDL_GPUBuffer *storage[] = { g_gpu.palette, skin ? skin : g_gpu.palette };
    SDL_BindGPUVertexStorageBuffers(pass, 0, storage, 2);
  }
  SDL_GPUBufferBinding instances = { .buffer = g_gpu.instances, .offset = (uint32_t)(first * sizeof(Instance)) };
  SDL_BindGPUVertexBuffers(pass, 1, &instances, 1);
  SDL_DrawGPUIndexedPrimitives(pass, indices, count, 0, 0, 0);
}

static bool is_sprite_fast_path(const PendingMeshDraw *d) {
  return !d->custom &&
         d->joint_count == 0 &&
         (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND) != 0 &&
         (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED) != 0 &&
         d->material[9] > 0.5f &&
         d->material[11] == 1.0f &&
         d->material[18] < -1.5f &&
         d->material[4] == 0.0f &&
         d->material[5] == 0.0f &&
         d->material[6] == 0.0f &&
         !d->maps[0] && !d->maps[1] && !d->maps[2] && !d->maps[3];
}

static uint32_t sprite_instance_run(uint32_t first, uint32_t end) {
  uint32_t count = instance_run(first, end, false);
  for (uint32_t j = 1; j < count; j++) {
    if (g_gpu.draws[first + j].joint_count != 0) return j;
  }
  return count;
}

static SDL_GPUGraphicsPipeline *select_pbr_pipeline(uint32_t flags, bool hdr_target, bool msaa) {
  bool blend = (flags & PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND) != 0;
  bool dbl = (flags & PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED) != 0;
  if (flags & PARTS_AND_PATTERNS_DRAW_FLAG_ADDITIVE) return g_gpu.additive[msaa ? 2 : hdr_target][dbl];
  if (msaa) return g_gpu.ms_pbr[(blend ? 2 : 0) + (dbl ? 1 : 0)];
  if (hdr_target) {
    if (blend) return dbl ? g_gpu.pbr_hdr_blend_double : g_gpu.pbr_hdr_blend_cull;
    return dbl ? g_gpu.pbr_hdr_opaque_double : g_gpu.pbr_hdr_opaque_cull;
  }
  if (blend) return dbl ? g_gpu.pbr_blend_double : g_gpu.pbr_blend_cull;
  return dbl ? g_gpu.pbr_opaque_double : g_gpu.pbr_pipeline;
}

static bool reactive_draw(const PendingMeshDraw *d) {
  if (d->custom) return (d->custom->slots[7] & (1u | PP_CUSTOM_REACTIVE)) != 0;
  return (d->flags & (PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND | PARTS_AND_PATTERNS_DRAW_FLAG_REACTIVE)) != 0;
}

static bool render_custom(SDL_GPUCommandBuffer *cmd, SDL_GPURenderPass *pass, const PendingCameraPass *cam,
                          const PendingMeshDraw *d, const PPDraw *program, bool hdr, bool replay) {
  if (!pp_bind_draw(cmd, pass, program, hdr, cam->msaa, replay, cam->vs_uniform, d->model, cam->frame)) return false;
  SDL_GPUBufferBinding vb = { .buffer = d->mesh_slot->vertex_buf }, ib = { .buffer = d->mesh_slot->index_buf };
  SDL_BindGPUVertexBuffers(pass, 0, &vb, 1);
  SDL_BindGPUIndexBuffer(pass, &ib, SDL_GPU_INDEXELEMENTSIZE_32BIT);
  uint32_t instances = program->slots[8];
  SDL_DrawGPUIndexedPrimitives(pass, d->mesh_slot->index_count, instances ? instances : 1, 0, 0, 0);
  return true;
}

static void render_camera_meshes(
  SDL_GPUCommandBuffer *cmd,
  SDL_GPURenderPass *pass,
  PendingCameraPass *cam,
  bool hdr_target, bool reactive_only
) {
  if (cam->draw_count == 0) return;

  uint32_t environment;
  memcpy(&environment, cam->fs_lights + ENVIRONMENT_ID, sizeof(environment));
  GpuTexSlot *env = environment ? find_tex_slot(environment, false) : NULL;
  if (!env || !env->texture || env->depth || env->width * 7 != env->height * 6) {
    env = NULL;
    cam->fs_lights[ENVIRONMENT_INTENSITY] = 0;
  }
  cam->fs_lights[15] = hdr_target ? 1.0f : 0.0f;
  SDL_PushGPUVertexUniformData(cmd, 0, cam->vs_uniform, sizeof(cam->vs_uniform));
  SDL_PushGPUFragmentUniformData(cmd, 0, cam->fs_lights, sizeof(cam->fs_lights));

  SDL_GPUTexture *bound_shadow = g_gpu.shadow_depth_tex;
  SDL_GPUGraphicsPipeline *last_pipe = NULL;
  GpuMeshSlot *last_mesh = NULL;
  SDL_GPUTexture *last_tex = NULL;
  bool last_atlas = false;
  GpuTexSlot *last_maps[4] = {0};

  uint32_t end_idx = cam->draw_start + cam->draw_count;
  for (uint32_t i = cam->draw_start; i < end_idx; i++) {
    PendingMeshDraw *d = &g_gpu.draws[i];
    if (reactive_only && !reactive_draw(d)) continue;
    if (cam->target && cam->target == d->tex_slot) continue; // Avoid read/write feedback.
    if ((d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_SHADOW_ONLY) != 0) continue;
    GpuMeshSlot *slot = d->mesh_slot;
    if (!slot || !slot->vertex_buf || !slot->index_buf) continue;

    if (!env && d->material[9] < 0) continue;
    if (d->custom) {
      if (!render_custom(cmd, pass, cam, d, d->custom, hdr_target, reactive_only)) continue;
      last_pipe = NULL;
      SDL_PushGPUVertexUniformData(cmd, 0, cam->vs_uniform, sizeof(cam->vs_uniform));
      SDL_PushGPUFragmentUniformData(cmd, 0, cam->fs_lights, sizeof(cam->fs_lights));
      continue;
    }

    bool sprite = !reactive_only && is_sprite_fast_path(d);
    SDL_GPUGraphicsPipeline *pipe = NULL;
    if (sprite) {
      pipe = g_gpu.sprite_pipelines[cam->msaa ? 2 : hdr_target][(d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_ADDITIVE) != 0];
      if (!pipe) sprite = false;
    }
    if (!pipe) {
      pipe = reactive_only && (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_REACTIVE)
        ? g_gpu.reactive_opaque : select_pbr_pipeline(d->flags, hdr_target, cam->msaa);
    }
    if (!pipe) continue;
    if (pipe != last_pipe) {
      SDL_BindGPUGraphicsPipeline(pass, pipe);
      last_pipe = pipe;
      last_tex = NULL;
      last_mesh = NULL;
    }

    if (sprite) {
      SDL_GPUTexture *bound_tex = (d->tex_slot && d->tex_slot->texture) ? d->tex_slot->texture : g_gpu.white_texture;
      if (bound_tex && bound_tex != last_tex) {
        SDL_GPUTextureSamplerBinding base = { bound_tex, g_gpu.clamp_sampler };
        SDL_BindGPUFragmentSamplers(pass, 0, &base, 1);
        uint32_t tex_w = (d->tex_slot && d->tex_slot->texture && d->tex_slot->width > 0) ? d->tex_slot->width : 1u;
        uint32_t tex_h = (d->tex_slot && d->tex_slot->texture && d->tex_slot->height > 0) ? d->tex_slot->height : 1u;
        float half_texel[4] = { 0.5f / (float)tex_w, 0.5f / (float)tex_h, 0.0f, 0.0f };
        SDL_PushGPUVertexUniformData(cmd, 1, half_texel, sizeof(half_texel));
        last_tex = bound_tex;
      }
      if (slot != last_mesh) {
        SDL_GPUBufferBinding vb_bind = { .buffer = slot->vertex_buf, .offset = 0 };
        SDL_GPUBufferBinding ib_bind = { .buffer = slot->index_buf, .offset = 0 };
        SDL_BindGPUVertexBuffers(pass, 0, &vb_bind, 1);
        SDL_BindGPUIndexBuffer(pass, &ib_bind, SDL_GPU_INDEXELEMENTSIZE_32BIT);
        last_mesh = slot;
      }
      uint32_t count = sprite_instance_run(i, end_idx);
      draw_instances(pass, i, count, slot->index_count, false);
      g_gpu.saved_draws += count - 1;
      i += count - 1;
      continue;
    }

    uint32_t mask = 0;
    for (unsigned j = 0; j < 4; j++) {
      if (d->maps[j] && d->maps[j] != cam->target) mask |= 1u << j;
    }
    d->material[19] = (float)mask;
    SDL_PushGPUFragmentUniformData(cmd, 1, d->material, sizeof(d->material));

    SDL_GPUTexture *bound_tex = (d->tex_slot && d->tex_slot->texture) ? d->tex_slot->texture : g_gpu.white_texture;
    bool atlas = d->material[11] > 0.5f;
    if (bound_tex && bound_shadow && (bound_tex != last_tex || atlas != last_atlas || memcmp(last_maps, d->maps, sizeof(last_maps)))) {
      last_atlas = atlas;
      SDL_GPUTextureSamplerBinding bindings[7] = {
        { bound_tex, atlas ? g_gpu.clamp_sampler : g_gpu.repeat_sampler },
        { bound_shadow, g_gpu.shadow_sampler }
      };
      for (unsigned j = 0; j < 4; j++) {
        bindings[2+j].texture = mask & (1u << j) ? d->maps[j]->texture : g_gpu.white_texture;
        bindings[2+j].sampler = g_gpu.repeat_sampler;
      }
      memcpy(last_maps, d->maps, sizeof(last_maps));
      bindings[6] = (SDL_GPUTextureSamplerBinding){ env ? env->texture : g_gpu.white_texture, g_gpu.clamp_sampler };
      SDL_BindGPUFragmentSamplers(pass, 0, bindings, 7);
      last_tex = bound_tex;
    }

    if (slot != last_mesh) {
      SDL_GPUBufferBinding vb_bind = { .buffer = slot->vertex_buf, .offset = 0 };
      SDL_GPUBufferBinding ib_bind = { .buffer = slot->index_buf, .offset = 0 };
      SDL_BindGPUVertexBuffers(pass, 0, &vb_bind, 1);
      SDL_BindGPUIndexBuffer(pass, &ib_bind, SDL_GPU_INDEXELEMENTSIZE_32BIT);
      last_mesh = slot;
    }
    uint32_t count = instance_run(i, end_idx, false);
    draw_instances(pass, i, count, slot->index_count, true);
    if (!reactive_only) g_gpu.saved_draws += count - 1;
    i += count - 1;
  }
}

// Replay visible translucent/reactive fragments over transparent black. Standard
// PBR draws use a lightweight alpha-only shader into R8G8B8A8_UNORM (skipping
// lighting, shadows and IBL); custom reactive draws fall back to RGBA16F.
static bool ensure_reactive_pbr_pipelines(void) {
  if (g_gpu.reactive_pbr[0]) return true;
  SDL_GPUShader *vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_PBR_VS, 1, 0);
  SDL_GPUShader *fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_REACTIVE_FS, 1, 1);
  bool ok = vs && fs;
  for (unsigned i = 0; ok && i < 6; i++) {
    bool additive = i >= 4;
    bool blend = i >= 2;
    bool dbl = (i & 1u) != 0;
    g_gpu.reactive_pbr[i] = mesh_pipeline(vs, fs, SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM,
      blend, dbl, additive ? 32u : 0u, false, !blend);
    if (!g_gpu.reactive_pbr[i]) ok = false;
  }
  if (vs) SDL_ReleaseGPUShader(g_gpu.device, vs);
  if (fs) SDL_ReleaseGPUShader(g_gpu.device, fs);
  if (!ok) {
    for (unsigned i = 0; i < 6; i++) {
      if (g_gpu.reactive_pbr[i]) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.reactive_pbr[i]);
      g_gpu.reactive_pbr[i] = NULL;
    }
  }
  return ok;
}

static bool render_reactive(SDL_GPUCommandBuffer *cmd, PendingCameraPass *cam, uint32_t w, uint32_t h) {
  bool has_custom_reactive = false;
  for (uint32_t i = cam->draw_start; i < cam->draw_start + cam->draw_count; i++) {
    if (g_gpu.draws[i].custom && reactive_draw(&g_gpu.draws[i])) {
      has_custom_reactive = true;
      break;
    }
  }
  bool fast_pbr = !has_custom_reactive && ensure_reactive_pbr_pipelines();
  SDL_GPUTextureFormat fmt = fast_pbr ? SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM : g_gpu.hdr_format;
  if (!fast_pbr) {
    for (uint32_t i = cam->draw_start; !g_gpu.reactive_opaque && i < cam->draw_start + cam->draw_count; i++) {
      if (!(g_gpu.draws[i].flags & PARTS_AND_PATTERNS_DRAW_FLAG_REACTIVE)) continue;
      SDL_GPUShader *vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_PBR_VS, 1, 0);
      SDL_GPUShader *fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_PBR_FS, 2, 7);
      if (vs && fs) g_gpu.reactive_opaque = mesh_pipeline(vs, fs, g_gpu.hdr_format, false, true, 0, false, true);
      if (vs) SDL_ReleaseGPUShader(g_gpu.device, vs);
      if (fs) SDL_ReleaseGPUShader(g_gpu.device, fs);
      if (!g_gpu.reactive_opaque) return false;
    }
  }
  if (g_gpu.reactive && g_gpu.reactive_format != fmt) {
    SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.reactive);
    g_gpu.reactive = NULL;
  }
  if (!ensure_sampled_color(&g_gpu.reactive, &g_gpu.reactive_w, &g_gpu.reactive_h, w, h, fmt)) return false;
  g_gpu.reactive_format = fmt;
  SDL_GPUColorTargetInfo color = {
    .texture = g_gpu.reactive, .load_op = SDL_GPU_LOADOP_CLEAR, .store_op = SDL_GPU_STOREOP_STORE
  };
  SDL_GPUDepthStencilTargetInfo depth = {
    .texture = g_gpu.temporal_depth.texture, .load_op = SDL_GPU_LOADOP_LOAD, .store_op = SDL_GPU_STOREOP_STORE
  };
  SDL_GPURenderPass *pass = SDL_BeginGPURenderPass(cmd, &color, 1, &depth);
  if (!pass) return false;
  pp_profile_start_pass(cmd, "Reactive");
  if (fast_pbr) {
    SDL_PushGPUVertexUniformData(cmd, 0, cam->vs_uniform, sizeof(cam->vs_uniform));
    SDL_GPUGraphicsPipeline *last_pipe = NULL;
    GpuMeshSlot *last_mesh = NULL;
    SDL_GPUTexture *last_tex = NULL;
    bool last_atlas = false;
    uint32_t end_idx = cam->draw_start + cam->draw_count;
    for (uint32_t i = cam->draw_start; i < end_idx; i++) {
      PendingMeshDraw *d = &g_gpu.draws[i];
      if (!reactive_draw(d) || (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_SHADOW_ONLY) != 0) continue;
      if (cam->target && cam->target == d->tex_slot) continue;
      GpuMeshSlot *slot = d->mesh_slot;
      if (!slot || !slot->vertex_buf || !slot->index_buf) continue;
      bool dbl = (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED) != 0;
      bool additive = (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_ADDITIVE) != 0;
      bool blend = (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_ALPHA_BLEND) != 0;
      SDL_GPUGraphicsPipeline *pipe = (d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_REACTIVE)
        ? g_gpu.reactive_pbr[1]
        : g_gpu.reactive_pbr[(additive ? 4 : blend ? 2 : 0) + (dbl ? 1 : 0)];
      if (pipe != last_pipe) {
        SDL_BindGPUGraphicsPipeline(pass, pipe);
        last_pipe = pipe;
        last_tex = NULL;
        last_mesh = NULL;
      }
      SDL_PushGPUFragmentUniformData(cmd, 0, d->material, sizeof(d->material));
      SDL_GPUTexture *bound_tex = (d->tex_slot && d->tex_slot->texture) ? d->tex_slot->texture : g_gpu.white_texture;
      bool atlas = ((uint32_t)d->material[11] & 1u) != 0;
      if (bound_tex != last_tex || atlas != last_atlas) {
        SDL_GPUTextureSamplerBinding base = { bound_tex, atlas ? g_gpu.clamp_sampler : g_gpu.repeat_sampler };
        SDL_BindGPUFragmentSamplers(pass, 0, &base, 1);
        last_tex = bound_tex;
        last_atlas = atlas;
      }
      if (slot != last_mesh) {
        SDL_GPUBufferBinding vb = { .buffer = slot->vertex_buf };
        SDL_GPUBufferBinding ib = { .buffer = slot->index_buf };
        SDL_BindGPUVertexBuffers(pass, 0, &vb, 1);
        SDL_BindGPUIndexBuffer(pass, &ib, SDL_GPU_INDEXELEMENTSIZE_32BIT);
        last_mesh = slot;
      }
      uint32_t count = instance_run(i, end_idx, false);
      draw_instances(pass, i, count, slot->index_count, true);
      i += count - 1;
    }
  } else {
    render_camera_meshes(cmd, pass, cam, true, true);
  }
  SDL_EndGPURenderPass(pass);
  pp_profile_end_pass(cmd);
  return true;
}

static bool ensure_inspect_pipeline(void) {
  if (g_gpu.inspect_pipeline) return true;
  SDL_GPUShader *vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_POST_VS, 0, 0);
  SDL_GPUShader *fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_INSPECT_FS, 1, 2);
  if (vs && fs) g_gpu.inspect_pipeline = create_post_pipeline_variant(vs, fs,
    SDL_GetGPUSwapchainTextureFormat(g_gpu.device, g_gpu.window), false);
  if (vs) SDL_ReleaseGPUShader(g_gpu.device, vs);
  if (fs) SDL_ReleaseGPUShader(g_gpu.device, fs);
  return g_gpu.inspect_pipeline != NULL;
}

static bool render_motion(SDL_GPUCommandBuffer *cmd, const PendingCameraPass *cam, uint32_t w, uint32_t h, bool rg16) {
  if (g_gpu.hdr_format != SDL_GPU_TEXTUREFORMAT_R16G16B16A16_FLOAT) return false;
  SDL_GPUTextureFormat fmt = rg16 ? SDL_GPU_TEXTUREFORMAT_R16G16_FLOAT : g_gpu.hdr_format;
  SDL_GPUGraphicsPipeline **slot = rg16 ? &g_gpu.motion_pipeline_rg16 : &g_gpu.motion_pipeline;
  if (!*slot) {
    SDL_GPUShader *vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_MOTION_VS, 1, 0);
    SDL_GPUShader *fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &PP_MOTION_FS, 0, 0);
    if (vs && fs) *slot = mesh_pipeline(vs, fs, fmt, false, true, 0, false, true);
    if (vs) SDL_ReleaseGPUShader(g_gpu.device, vs);
    if (fs) SDL_ReleaseGPUShader(g_gpu.device, fs);
    if (!*slot) return false;
  }
  if (g_gpu.velocity && g_gpu.velocity_format != fmt) {
    SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.velocity);
    g_gpu.velocity = NULL;
  }
  if (!ensure_sampled_color(&g_gpu.velocity, &g_gpu.velocity_w, &g_gpu.velocity_h, w, h, fmt)) return false;
  g_gpu.velocity_format = fmt;
  SDL_GPUColorTargetInfo color = {
    .texture = g_gpu.velocity,
    .clear_color = rg16 ? (SDL_FColor){ 1024.0f, 1024.0f, 0.0f, 0.0f } : (SDL_FColor){ 0.0f, 0.0f, 0.0f, 0.0f },
    .load_op = SDL_GPU_LOADOP_CLEAR, .store_op = SDL_GPU_STOREOP_STORE
  };
  SDL_GPUDepthStencilTargetInfo depth = {
    .texture = g_gpu.temporal_depth.texture, .load_op = SDL_GPU_LOADOP_LOAD, .store_op = SDL_GPU_STOREOP_STORE
  };
  SDL_GPURenderPass *pass = SDL_BeginGPURenderPass(cmd, &color, 1, &depth);
  if (!pass) return false;
  pp_profile_start_pass(cmd, "Motion");
  SDL_BindGPUGraphicsPipeline(pass, *slot);
  float matrices[64];
  memcpy(matrices, cam->vs_uniform, 16 * sizeof(float));
  memcpy(matrices + 16, cam->stable_matrices, sizeof(cam->stable_matrices));
  for (uint32_t i = 0; i < g_gpu.motion_count; i++) {
    const MotionDraw *draw = &g_gpu.motion_draws[i];
    if (draw->index < cam->draw_start) continue;
    if (draw->index >= cam->draw_start + cam->draw_count) break;
    GpuMeshSlot *mesh = g_gpu.draws[draw->index].mesh_slot;
    if (!mesh || !mesh->vertex_buf || !mesh->index_buf) continue;
    memcpy(matrices + 48, draw->previous, sizeof(draw->previous));
    SDL_PushGPUVertexUniformData(cmd, 0, matrices, sizeof(matrices));
    SDL_GPUBufferBinding vb = { .buffer = mesh->vertex_buf };
    SDL_GPUBufferBinding ib = { .buffer = mesh->index_buf };
    SDL_BindGPUVertexBuffers(pass, 0, &vb, 1);
    SDL_BindGPUIndexBuffer(pass, &ib, SDL_GPU_INDEXELEMENTSIZE_32BIT);
    draw_instances(pass, draw->index, 1, mesh->index_count, true);
  }
  if (!rg16) {
    for (uint32_t i = cam->draw_start; i < cam->draw_start + cam->draw_count; i++) {
      PendingMeshDraw *d = &g_gpu.draws[i];
      if (d->custom && d->custom->motion && d->mesh_slot && d->mesh_slot->vertex_buf && d->mesh_slot->index_buf) {
        render_custom(cmd, pass, cam, d, d->custom->motion, true, true);
      }
    }
  }
  SDL_EndGPURenderPass(pass);
  pp_profile_end_pass(cmd);
  return true;
}

static SDL_GPUGraphicsPipeline *create_taa_composite_pipeline(bool upscaling, SDL_GPUTextureFormat out_format) {
  SDL_GPUShader *vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_POST_VS, 0, 0);
  const ShaderVariants *base = upscaling ? &PP_TAAU_COMPOSITE_FS : &PP_TAA_COMPOSITE_FS;
  ShaderVariants fs_var = *base;
  if (g_gpu.fp16) {
    fs_var.spv = upscaling ? PP_TAAU_COMPOSITE_FP16_SPV : PP_TAA_COMPOSITE_FP16_SPV;
    fs_var.spv_len = upscaling ? sizeof(PP_TAAU_COMPOSITE_FP16_SPV) : sizeof(PP_TAA_COMPOSITE_FP16_SPV);
  }
  SDL_GPUShader *fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &fs_var, 1, 5);
  if (!fs && g_gpu.fp16) fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, base, 1, 5);
  SDL_GPUGraphicsPipeline *pipe = NULL;
  if (vs && fs) {
    SDL_GPUColorTargetDescription targets[2];
    memset(targets, 0, sizeof(targets));
    targets[0].format = g_gpu.hdr_format;
    targets[1].format = out_format;
    SDL_GPUGraphicsPipelineCreateInfo info;
    memset(&info, 0, sizeof(info));
    info.vertex_shader = vs;
    info.fragment_shader = fs;
    info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
    info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
    info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_NONE;
    info.rasterizer_state.front_face = SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
    info.target_info.color_target_descriptions = targets;
    info.target_info.num_color_targets = 2;
    pipe = SDL_CreateGPUGraphicsPipeline(g_gpu.device, &info);
  }
  if (vs) SDL_ReleaseGPUShader(g_gpu.device, vs);
  if (fs) SDL_ReleaseGPUShader(g_gpu.device, fs);
  return pipe;
}

static TaaHistory *acquire_history_slot(uint32_t camera_id, uint32_t target_id) {
  TaaHistory *empty = NULL;
  TaaHistory *reusable = NULL;
  for (uint32_t i = 0; i < MAX_FRAME_CAMERAS; i++) {
    TaaHistory *slot = &g_gpu.history[i];
    if (slot->color[0] && slot->camera_id == camera_id && slot->target_id == target_id) return slot;
    if (!empty && !slot->color[0] && !slot->color[1]) empty = slot;
    if (!reusable && !slot->used) reusable = slot;
  }
  if (empty) return empty;
  if (reusable) {
    release_history_slot(reusable);
    return reusable;
  }
  return NULL;
}

static SDL_GPUTexture *resolve_taa(SDL_GPUCommandBuffer *cmd, const PendingCameraPass *cam,
                                    uint32_t w, uint32_t h, bool mask, float vel_mode, bool upscaling,
                                    SDL_GPUTexture *out_tex, bool linear_out, bool *composited) {
  *composited = false;
  bool fuse = out_tex != NULL;
  SDL_GPUGraphicsPipeline **fused_slot = linear_out ? &g_gpu.taa_target_pipeline
    : upscaling ? &g_gpu.taau_composite_pipeline : &g_gpu.taa_composite_pipeline;
  SDL_GPUGraphicsPipeline **plain_slot = upscaling ? &g_gpu.taau_pipeline : &g_gpu.taa_pipeline;
  if (fuse && !*fused_slot) {
    SDL_GPUTextureFormat fmt = linear_out ? g_gpu.hdr_format : SDL_GetGPUSwapchainTextureFormat(g_gpu.device, g_gpu.window);
    *fused_slot = create_taa_composite_pipeline(upscaling, fmt);
    if (!*fused_slot) fuse = false;
  }
  if (!fuse && !*plain_slot) {
    SDL_GPUShader *vs = create_shader(SDL_GPU_SHADERSTAGE_VERTEX, &PP_POST_VS, 0, 0);
    const ShaderVariants *base = upscaling ? &PP_TAAU_FS : &PP_TAA_FS;
    ShaderVariants fs_var = *base;
    if (g_gpu.fp16) {
      fs_var.spv = upscaling ? PP_TAAU_FP16_SPV : PP_TAA_FP16_SPV;
      fs_var.spv_len = upscaling ? sizeof(PP_TAAU_FP16_SPV) : sizeof(PP_TAA_FP16_SPV);
    }
    SDL_GPUShader *fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, &fs_var, 1, 5);
    if (!fs && g_gpu.fp16) fs = create_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, base, 1, 5);
    if (vs && fs) *plain_slot = create_post_pipeline_variant(vs, fs, g_gpu.hdr_format, false);
    if (vs) SDL_ReleaseGPUShader(g_gpu.device, vs);
    if (fs) SDL_ReleaseGPUShader(g_gpu.device, fs);
    if (!*plain_slot) return NULL;
  }
  uint32_t target_id = cam->target ? cam->target->tex_id : 0;
  TaaHistory *slot = acquire_history_slot(cam->camera_id, target_id);
  if (!slot) return NULL;
  bool reuse = cam->reuse && slot->color[0] && slot->camera_id == cam->camera_id &&
               slot->target_id == target_id && slot->w[0] == w && slot->h[0] == h;
  for (int i = 0; i < 2; i++) {
    if (!ensure_sampled_color(&slot->color[i], &slot->w[i], &slot->h[i], w, h, g_gpu.hdr_format)) return NULL;
  }
  SDL_GPUColorTargetInfo targets[2] = {
    { .texture = slot->color[1], .load_op = SDL_GPU_LOADOP_DONT_CARE, .store_op = SDL_GPU_STOREOP_STORE },
    { .texture = out_tex, .load_op = SDL_GPU_LOADOP_DONT_CARE, .store_op = SDL_GPU_STOREOP_STORE }
  };
  SDL_GPURenderPass *pass = SDL_BeginGPURenderPass(cmd, targets, fuse ? 2 : 1, NULL);
  if (!pass) return NULL;
  pp_profile_start_pass(cmd, "TAA");
  SDL_BindGPUGraphicsPipeline(pass, fuse ? *fused_slot : *plain_slot);
  float uniforms[28];
  memcpy(uniforms, cam->reproject, 16 * sizeof(float));
  uniforms[16] = reuse ? cam->history_weight : 0.0f;
  uniforms[17] = cam->sharpness;
  uniforms[18] = mask ? 1.0f : 0.0f;
  uniforms[19] = !memcmp(cam->stable_matrices, cam->stable_matrices + 16, 64) ? 1.0f : 0.0f;
  uniforms[20] = vel_mode;
  uniforms[21] = cam->jitter_ndc[0];
  uniforms[22] = cam->jitter_ndc[1];
  uniforms[23] = 0.0f;
  uniforms[24] = cam->post_fx[2];
  uniforms[25] = cam->post_fx[3];
  uniforms[26] = linear_out ? -1.0f : cam->post_fx[4];
  uniforms[27] = 0.0f;
  SDL_PushGPUFragmentUniformData(cmd, 0, uniforms, sizeof(uniforms));
  SDL_GPUTextureSamplerBinding textures[5] = {
    { g_gpu.hdr_color_tex, upscaling ? g_gpu.clamp_sampler : g_gpu.nearest_sampler },
    { reuse ? slot->color[0] : g_gpu.white_texture, g_gpu.clamp_sampler },
    { vel_mode > 0.5f && g_gpu.velocity ? g_gpu.velocity : g_gpu.white_texture, g_gpu.nearest_sampler },
    { g_gpu.temporal_depth.texture, g_gpu.nearest_sampler },
    { mask ? g_gpu.reactive : g_gpu.white_texture, g_gpu.nearest_sampler }
  };
  SDL_BindGPUFragmentSamplers(pass, 0, textures, 5);
  SDL_DrawGPUPrimitives(pass, 3, 1, 0, 0);
  SDL_EndGPURenderPass(pass);
  pp_profile_end_pass(cmd);
  SDL_GPUTexture *old = slot->color[0];
  slot->color[0] = slot->color[1];
  slot->color[1] = old;
  slot->camera_id = cam->camera_id;
  slot->target_id = target_id;
  slot->used = true;
  *composited = fuse;
  return slot->color[0];
}

static PartsAndPatternsGpuBackend current_gpu_backend(void) {
  const char *driver = g_gpu.device ? SDL_GetGPUDeviceDriver(g_gpu.device) : NULL;
  if (!driver) return PARTS_AND_PATTERNS_GPU_BACKEND_UNKNOWN;
  if (strcmp(driver, "vulkan") == 0) return PARTS_AND_PATTERNS_GPU_BACKEND_VULKAN;
  if (strcmp(driver, "direct3d12") == 0) return PARTS_AND_PATTERNS_GPU_BACKEND_D3D12;
  if (strcmp(driver, "metal") == 0) return PARTS_AND_PATTERNS_GPU_BACKEND_METAL;
  return PARTS_AND_PATTERNS_GPU_BACKEND_UNKNOWN;
}

static void fill_gpu_device_info(PartsAndPatternsGpuDeviceInfo *info) {
  memset(info, 0, sizeof(*info));
  info->struct_size = sizeof(*info);
  info->backend = current_gpu_backend();
  info->driver_name = g_gpu.device ? SDL_GetGPUDeviceDriver(g_gpu.device) : NULL;
  info->shader_formats = (uint32_t)g_gpu.shader_format;
  info->sdl_device = g_gpu.device;
  SDL_PropertiesID props = g_gpu.device ? SDL_GetGPUDeviceProperties(g_gpu.device) : 0;
  if (props) {
    info->device_name = SDL_GetStringProperty(props, SDL_PROP_GPU_DEVICE_NAME_STRING, NULL);
    info->driver_info = SDL_GetStringProperty(props, SDL_PROP_GPU_DEVICE_DRIVER_INFO_STRING, NULL);
    if (!info->driver_info) {
      info->driver_info = SDL_GetStringProperty(props, SDL_PROP_GPU_DEVICE_DRIVER_VERSION_STRING, NULL);
    }
  }
#ifdef PP_VULKAN_TIMESTAMPS
  if (info->backend == PARTS_AND_PATTERNS_GPU_BACKEND_VULKAN) {
    pp_vulkan_interop_device(g_gpu.device, info);
  }
#endif
}

static void fill_texture_handle(SDL_GPUTexture *tex, uint32_t w, uint32_t h,
                                SDL_GPUTextureFormat fmt, PartsAndPatternsGpuTextureHandle *out) {
  memset(out, 0, sizeof(*out));
  if (!tex) return;
  out->sdl_texture = tex;
  out->width = w;
  out->height = h;
  out->sdl_format = (uint32_t)fmt;
#ifdef PP_VULKAN_TIMESTAMPS
  if (current_gpu_backend() == PARTS_AND_PATTERNS_GPU_BACKEND_VULKAN) {
    pp_vulkan_interop_texture(tex, out);
  }
#endif
}

static const PartsAndPatternsReconstructionVtable *get_reconstruction_plugin(void) {
  const PartsAndPatternsReconstructionVtable *vtable =
    (const PartsAndPatternsReconstructionVtable *)parts_and_patterns_plugins_get_capability(
      PARTS_AND_PATTERNS_CAP_RECONSTRUCTION);
  if (!vtable || vtable->struct_size < sizeof(*vtable) ||
      vtable->abi_version != PARTS_AND_PATTERNS_RECONSTRUCTION_ABI_VERSION ||
      !vtable->reconstruct) {
    return NULL;
  }
  if (vtable != g_gpu.recon_plugin) {
    if (g_gpu.recon_plugin && g_gpu.recon_initialized && g_gpu.recon_plugin->shutdown) {
      g_gpu.recon_plugin->shutdown(g_gpu.recon_plugin->user_data);
    }
    g_gpu.recon_plugin = vtable;
    g_gpu.recon_initialized = false;
    g_gpu.recon_failed = false;
  }
  if (g_gpu.recon_failed) return NULL;
  if (!g_gpu.recon_initialized) {
    if (vtable->init) {
      PartsAndPatternsGpuDeviceInfo info;
      fill_gpu_device_info(&info);
      if (vtable->init(vtable->user_data, &info) != 0) {
        g_gpu.recon_failed = true;
        return NULL;
      }
    }
    g_gpu.recon_initialized = true;
  }
  return vtable;
}

static bool ensure_recon_output(uint32_t w, uint32_t h) {
  if (g_gpu.recon_output && g_gpu.recon_w == w && g_gpu.recon_h == h) return true;
  if (g_gpu.recon_output) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.recon_output);
  g_gpu.recon_output = NULL;
  g_gpu.recon_w = g_gpu.recon_h = 0;
  SDL_GPUTextureUsageFlags usage = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER;
  if (SDL_GPUTextureSupportsFormat(g_gpu.device, g_gpu.hdr_format, SDL_GPU_TEXTURETYPE_2D,
        usage | SDL_GPU_TEXTUREUSAGE_COMPUTE_STORAGE_WRITE)) {
    usage |= SDL_GPU_TEXTUREUSAGE_COMPUTE_STORAGE_WRITE;
  }
  SDL_GPUTextureCreateInfo info;
  memset(&info, 0, sizeof(info));
  info.type = SDL_GPU_TEXTURETYPE_2D;
  info.format = g_gpu.hdr_format;
  info.usage = usage;
  info.width = w;
  info.height = h;
  info.layer_count_or_depth = 1;
  info.num_levels = 1;
  g_gpu.recon_output = SDL_CreateGPUTexture(g_gpu.device, &info);
  if (!g_gpu.recon_output) return false;
  g_gpu.recon_w = w;
  g_gpu.recon_h = h;
  return true;
}

static SDL_GPUTexture *run_plugin_reconstruction(
  SDL_GPUCommandBuffer *cmd,
  const PendingCameraPass *cam,
  uint32_t scene_w,
  uint32_t scene_h,
  uint32_t out_w,
  uint32_t out_h,
  bool has_motion,
  bool has_reactive,
  SDL_GPUTexture *direct_output
) {
  const PartsAndPatternsReconstructionVtable *vtable = get_reconstruction_plugin();
  if (!vtable) return NULL;
  SDL_GPUTexture *dst = direct_output;
  if (!dst) {
    if (!ensure_recon_output(out_w, out_h)) return NULL;
    dst = g_gpu.recon_output;
  }
  PartsAndPatternsReconstructionFrame frame;
  memset(&frame, 0, sizeof(frame));
  frame.struct_size = sizeof(frame);
  frame.camera_id = cam->camera_id;
  frame.target_id = cam->target ? cam->target->tex_id : 0;
  frame.render_width = scene_w;
  frame.render_height = scene_h;
  frame.output_width = out_w;
  frame.output_height = out_h;
  if (!cam->reuse) frame.flags |= PARTS_AND_PATTERNS_RECON_FLAG_RESET;
  if (has_motion && g_gpu.velocity) frame.flags |= PARTS_AND_PATTERNS_RECON_FLAG_HAS_MOTION;
  if (has_reactive && g_gpu.reactive) frame.flags |= PARTS_AND_PATTERNS_RECON_FLAG_HAS_REACTIVE;
  if (!cam->clear_color_target) frame.flags |= PARTS_AND_PATTERNS_RECON_FLAG_IS_OVERLAY;
  frame.flags |= PARTS_AND_PATTERNS_RECON_FLAG_LINEAR_OUTPUT;
  if (!memcmp(cam->stable_matrices, cam->stable_matrices + 16, 64)) {
    frame.flags |= PARTS_AND_PATTERNS_RECON_FLAG_CAMERA_STATIC;
  }
  frame.jitter_px[0] = cam->frame[8];
  frame.jitter_px[1] = cam->frame[9];
  frame.jitter_ndc[0] = cam->jitter_ndc[0];
  frame.jitter_ndc[1] = cam->jitter_ndc[1];
  frame.exposure = cam->post_fx[2];
  frame.sharpness = cam->sharpness;
  frame.history_weight = cam->history_weight;
  frame.elapsed_time = cam->frame[3];
  memcpy(frame.view_proj, cam->stable_matrices, 16 * sizeof(float));
  memcpy(frame.prev_view_proj, cam->stable_matrices + 16, 16 * sizeof(float));
  memcpy(frame.reproject, cam->reproject, 16 * sizeof(float));
  frame.sdl_command_buffer = cmd;
#ifdef PP_VULKAN_TIMESTAMPS
  if (current_gpu_backend() == PARTS_AND_PATTERNS_GPU_BACKEND_VULKAN) {
    frame.native_command_buffer = pp_vulkan_interop_cmd(cmd);
  }
#endif
  fill_texture_handle(g_gpu.hdr_color_tex, scene_w, scene_h, g_gpu.hdr_format, &frame.color);
  fill_texture_handle(g_gpu.temporal_depth.texture, scene_w, scene_h, g_gpu.depth_format, &frame.depth);
  if (has_motion && g_gpu.velocity) {
    fill_texture_handle(g_gpu.velocity, scene_w, scene_h, g_gpu.velocity_format, &frame.motion);
  }
  if (has_reactive && g_gpu.reactive) {
    fill_texture_handle(g_gpu.reactive, scene_w, scene_h, g_gpu.reactive_format, &frame.reactive);
  }
  fill_texture_handle(dst, out_w, out_h, g_gpu.hdr_format, &frame.output);
  if (vtable->reconstruct(vtable->user_data, &frame) != 0) return NULL;
  return dst;
}

static bool run_post_fullscreen_pass(
  SDL_GPUCommandBuffer *cmd,
  SDL_GPUTexture *target_tex,
  SDL_GPULoadOp load_op,
  const float clear_rgba[4],
  SDL_GPUGraphicsPipeline *pipeline,
  SDL_GPUTexture *tex0,
  SDL_GPUTexture *tex1,
  const float post_uniform_12[12]
) {
  SDL_GPUColorTargetInfo cinfo;
  memset(&cinfo, 0, sizeof(cinfo));
  cinfo.texture = target_tex;
  if (clear_rgba) {
    cinfo.clear_color.r = clear_rgba[0];
    cinfo.clear_color.g = clear_rgba[1];
    cinfo.clear_color.b = clear_rgba[2];
    cinfo.clear_color.a = clear_rgba[3];
  }
  cinfo.load_op = load_op;
  cinfo.store_op = SDL_GPU_STOREOP_STORE;

  SDL_GPURenderPass *pass = SDL_BeginGPURenderPass(cmd, &cinfo, 1, NULL);
  if (!pass) return false;
  // Dedicated FSR shaders use one texture and no post uniforms.
  bool inspect = pipeline == g_gpu.inspect_pipeline;
  pp_profile_start_pass(cmd, inspect ? "Inspect" : !post_uniform_12 ? (pipeline == g_gpu.easu ? "EASU" : "RCAS") :
    post_uniform_12[0] == 0 ? "Bloom extract" : post_uniform_12[0] == 1 ? "Blur X" :
    post_uniform_12[0] == 2 ? "Blur Y" : "Composite");
  SDL_BindGPUGraphicsPipeline(pass, pipeline);
  if (post_uniform_12) SDL_PushGPUFragmentUniformData(cmd, 0, post_uniform_12, 12 * sizeof(float));
  SDL_GPUTextureSamplerBinding bindings[2] = {
    { tex0 ? tex0 : g_gpu.white_texture, inspect ? g_gpu.nearest_sampler : g_gpu.clamp_sampler },
    { tex1 ? tex1 : g_gpu.white_texture, inspect ? g_gpu.nearest_sampler : g_gpu.clamp_sampler }
  };
  SDL_BindGPUFragmentSamplers(pass, 0, bindings, post_uniform_12 ? 2 : 1);
  SDL_DrawGPUPrimitives(pass, 3, 1, 0, 0);
  SDL_EndGPURenderPass(pass);
  pp_profile_end_pass(cmd);
  return true;
}

static void render_gizmos_in_pass(
  SDL_GPUCommandBuffer *cmd,
  SDL_GPURenderPass *pass,
  const float *view_proj_16,
  uint32_t gizmo_vert_count, SDL_GPUGraphicsPipeline *pipeline
) {
  SDL_BindGPUGraphicsPipeline(pass, pipeline);
  SDL_PushGPUVertexUniformData(cmd, 0, view_proj_16, 16 * sizeof(float));
  SDL_GPUBufferBinding vb_bind = { .buffer = g_gpu.gizmo_buf, .offset = 0 };
  SDL_BindGPUVertexBuffers(pass, 0, &vb_bind, 1);
  SDL_DrawGPUPrimitives(pass, gizmo_vert_count, 1, 0, 0);
}

static void render_ui_in_pass(
  SDL_GPUCommandBuffer *cmd,
  SDL_GPURenderPass *pass,
  uint32_t swap_w,
  uint32_t swap_h
) {
  SDL_BindGPUGraphicsPipeline(pass, g_gpu.ui_pipeline);
  float screen_uniform[4] = { (float)swap_w, (float)swap_h, 0.0f, 0.0f };
  SDL_PushGPUVertexUniformData(cmd, 0, screen_uniform, sizeof(screen_uniform));
  SDL_GPUBufferBinding vb_bind = { .buffer = g_gpu.ui_buf, .offset = 0 };
  SDL_BindGPUVertexBuffers(pass, 0, &vb_bind, 1);

  for (uint32_t i = 0; i < g_gpu.ui_batch_count; i++) {
    PendingUiBatch *b = &g_gpu.ui_batches[i];
    GpuTexSlot *tex_slot = b->tex_id != 0 ? find_tex_slot(b->tex_id, false) : NULL;
    SDL_GPUTexture *bound_tex = (tex_slot && tex_slot->texture) ? tex_slot->texture : g_gpu.white_texture;
    if (bound_tex) {
      // Use nearest filtering for the legacy 5x7 bitmap fallback (0xfffffffd) and linear filtering for TTF text/images.
      SDL_GPUSampler *ui_sampler = b->tex_id == 0xfffffffdu ? g_gpu.nearest_sampler : g_gpu.clamp_sampler;
      SDL_GPUTextureSamplerBinding binding = { bound_tex, ui_sampler };
      SDL_BindGPUFragmentSamplers(pass, 0, &binding, 1);
    }
    SDL_DrawGPUPrimitives(pass, b->vertex_count, 1, b->vertex_offset, 0);
  }
}

uint32_t parts_and_patterns_gpu_saved_draws(void) { return g_gpu.saved_draws; }

bool parts_and_patterns_gpu_end_frame(void) {
  g_gpu.saved_draws = 0;
  if (!g_gpu.frame_active) return false;
  bool submitted = false, used_depth = false, used_motion = false, used_reactive = false, used_recon = false;
  for (uint32_t i = 0; i < MAX_FRAME_CAMERAS; i++) g_gpu.history[i].used = false;
  g_gpu.frame_active = false;

  if (g_gpu.camera_count == 0) goto reset_frame;

  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(g_gpu.device);
  if (!cmd) goto reset_frame;

  SDL_GPUTexture *swap_tex = NULL;
  uint32_t swap_w = 0, swap_h = 0;
  uint32_t first_window = UINT32_MAX, last_window = UINT32_MAX;
  for (uint32_t i = 0; i < g_gpu.camera_count; i++) {
    if (g_gpu.cameras[i].target) continue;
    if (first_window == UINT32_MAX) first_window = i;
    last_window = i;
  }
  if (first_window != UINT32_MAX &&
      (!SDL_WaitAndAcquireGPUSwapchainTexture(cmd, g_gpu.window, &swap_tex, &swap_w, &swap_h) || !swap_tex)) {
    SDL_CancelGPUCommandBuffer(cmd);
    goto reset_frame;
  }

  if (swap_tex && !ensure_depth_texture(&g_gpu.window_depth, swap_w, swap_h)) {
    SDL_CancelGPUCommandBuffer(cmd);
    goto reset_frame;
  }

  if (!upload_instances(cmd)) {
    SDL_CancelGPUCommandBuffer(cmd);
    goto reset_frame;
  }
  SDL_GPUTexture *present = swap_tex;
  if (swap_tex && g_gpu.capture.enabled) {
    swap_tex = pp_capture_target(&g_gpu.capture, g_gpu.device,
      SDL_GetGPUSwapchainTextureFormat(g_gpu.device, g_gpu.window), swap_w, swap_h);
    if (!swap_tex) {
      SDL_SubmitGPUCommandBuffer(cmd);
      goto reset_frame;
    }
  }
  pp_profile_begin(g_gpu.device, cmd);

  // Upload dynamic gizmo + UI overlay vertices BEFORE starting render passes (reusing persistent transfer buffers)
  uint32_t gizmo_vert_count = (uint32_t)(g_gpu.pending_gizmo_floats / 7);
  uint32_t gizmo_byte_size = 0;
  bool upload_gizmo = gizmo_vert_count >= 2 &&
                      g_gpu.pending_gizmo_verts != NULL &&
                      checked_mul_size_to_u32(g_gpu.pending_gizmo_floats, sizeof(float), &gizmo_byte_size);
  uint32_t ui_byte_size = 0;
  bool upload_ui = g_gpu.ui_batch_count > 0 &&
                   g_gpu.pending_ui_floats >= 24 &&
                   g_gpu.pending_ui_verts != NULL &&
                   checked_mul_size_to_u32(g_gpu.pending_ui_floats, sizeof(float), &ui_byte_size);

  if (upload_gizmo) {
    if (ensure_gpu_vertex_buffer(&g_gpu.gizmo_buf, &g_gpu.gizmo_buf_cap, 4096, gizmo_byte_size) &&
        ensure_gpu_transfer_buffer(&g_gpu.gizmo_transfer_buf, &g_gpu.gizmo_transfer_cap, 4096, gizmo_byte_size)) {
      void *mapped = SDL_MapGPUTransferBuffer(g_gpu.device, g_gpu.gizmo_transfer_buf, true);
      if (mapped) {
        memcpy(mapped, g_gpu.pending_gizmo_verts, gizmo_byte_size);
        SDL_UnmapGPUTransferBuffer(g_gpu.device, g_gpu.gizmo_transfer_buf);
      } else {
        upload_gizmo = false;
      }
    } else {
      upload_gizmo = false;
    }
  }

  if (upload_ui) {
    if (ensure_gpu_vertex_buffer(&g_gpu.ui_buf, &g_gpu.ui_buf_cap, 16384, ui_byte_size) &&
        ensure_gpu_transfer_buffer(&g_gpu.ui_transfer_buf, &g_gpu.ui_transfer_cap, 16384, ui_byte_size)) {
      void *mapped = SDL_MapGPUTransferBuffer(g_gpu.device, g_gpu.ui_transfer_buf, true);
      if (mapped) {
        memcpy(mapped, g_gpu.pending_ui_verts, ui_byte_size);
        SDL_UnmapGPUTransferBuffer(g_gpu.device, g_gpu.ui_transfer_buf);
      } else {
        upload_ui = false;
      }
    } else {
      upload_ui = false;
    }
  }

  if (upload_gizmo || upload_ui) {
    SDL_GPUCopyPass *copy = SDL_BeginGPUCopyPass(cmd);
    if (copy) {
      if (upload_gizmo) {
        SDL_GPUTransferBufferLocation src = { .transfer_buffer = g_gpu.gizmo_transfer_buf, .offset = 0 };
        SDL_GPUBufferRegion dst = { .buffer = g_gpu.gizmo_buf, .offset = 0, .size = gizmo_byte_size };
        SDL_UploadToGPUBuffer(copy, &src, &dst, true);
      }
      if (upload_ui) {
        SDL_GPUTransferBufferLocation src = { .transfer_buffer = g_gpu.ui_transfer_buf, .offset = 0 };
        SDL_GPUBufferRegion dst = { .buffer = g_gpu.ui_buf, .offset = 0, .size = ui_byte_size };
        SDL_UploadToGPUBuffer(copy, &src, &dst, true);
      }
      SDL_EndGPUCopyPass(copy);
    } else {
      upload_gizmo = false;
      upload_ui = false;
    }
  }

  for (uint32_t ci = 0; ci < g_gpu.camera_count; ci++) {
    PendingCameraPass *cam = &g_gpu.cameras[ci];
    const float width = (float)(cam->target ? cam->target->width : swap_w);
    const float height = (float)(cam->target ? cam->target->height : swap_h);
    memcpy(cam->frame, cam->vs_uniform + 32, 3 * sizeof(float));
    cam->frame[3] = cam->fs_lights[FRAME_TIME];
    cam->frame[4] = width;
    cam->frame[5] = height;
    cam->frame[6] = 1.0f / width;
    cam->frame[7] = 1.0f / height;
    cam->frame[8] = 0.5f * cam->jitter_ndc[0] * width;
    cam->frame[9] = -0.5f * cam->jitter_ndc[1] * height;
    cam->frame[10] = cam->jitter_ndc[0];
    cam->frame[11] = cam->jitter_ndc[1];
    bool is_first_cam = ci == first_window;
    bool is_last_cam = ci == last_window;
    if (is_first_cam) cam->clear_color_target = true;
    bool draw_gizmos_now = is_first_cam && upload_gizmo && gizmo_vert_count >= 2 && g_gpu.gizmo_buf;
    bool draw_ui_now = is_last_cam && upload_ui && g_gpu.ui_pipeline && g_gpu.ui_batch_count > 0 && g_gpu.ui_buf;

    // --- Shadow Pass for this camera ---
    bool shadow_ready = false;
    if (cam->has_shadow_casters && cam->draw_count && cam->fs_lights[SHADOW_COUNT] >= 1.0f) {
      SDL_GPUDepthStencilTargetInfo sh_depth;
      memset(&sh_depth, 0, sizeof(sh_depth));
      sh_depth.texture = g_gpu.shadow_depth_tex;
      sh_depth.clear_depth = 1.0f;
      sh_depth.load_op = SDL_GPU_LOADOP_CLEAR;
      sh_depth.store_op = SDL_GPU_STOREOP_STORE;

      SDL_GPURenderPass *sh_pass = SDL_BeginGPURenderPass(cmd, NULL, 0, &sh_depth);
      if (sh_pass) {
        shadow_ready = true;
        pp_profile_start_pass(cmd, "Shadow");
        int grid = (int)cam->fs_lights[SHADOW_GRID];
        int side = SHADOW_MAP_SIZE / grid;
        for (int tile = 0; tile < (int)cam->fs_lights[SHADOW_COUNT]; tile++) {
          int x = (tile % grid) * side, y = (tile / grid) * side;
          SDL_GPUViewport viewport = { (float)x, (float)y, (float)side, (float)side, 0, 1 };
          SDL_Rect rect = { x, y, side, side };
          SDL_SetGPUViewport(sh_pass, &viewport);
          SDL_SetGPUScissor(sh_pass, &rect);
          SDL_PushGPUVertexUniformData(cmd, 0, cam->fs_lights + SHADOW_MATRICES + tile * 16, 16 * sizeof(float));
          SDL_GPUGraphicsPipeline *last_sh_pipe = NULL;
          GpuMeshSlot *last_sh_mesh = NULL;
          uint32_t end_idx = cam->draw_start + cam->draw_count;
          for (uint32_t i = cam->draw_start; i < end_idx; i++) {
            PendingMeshDraw *d = &g_gpu.draws[i];
            if (!d->cast_shadows) continue;
            GpuMeshSlot *slot = d->mesh_slot;
            if (!slot || !slot->vertex_buf || !slot->index_buf) continue;

            SDL_GPUGraphicsPipeline *sh_pipe =
              ((d->flags & PARTS_AND_PATTERNS_DRAW_FLAG_DOUBLE_SIDED) != 0 && g_gpu.shadow_pipeline_double)
                ? g_gpu.shadow_pipeline_double
                : g_gpu.shadow_pipeline;
            if (sh_pipe != last_sh_pipe) {
              SDL_BindGPUGraphicsPipeline(sh_pass, sh_pipe);
              last_sh_pipe = sh_pipe;
              last_sh_mesh = NULL;
            }

            float alpha[4] = { d->material[3], d->material[18], 0, 0 };
            SDL_PushGPUFragmentUniformData(cmd, 0, alpha, sizeof(alpha));
            SDL_GPUTextureSamplerBinding base = {
              d->tex_slot ? d->tex_slot->texture : g_gpu.white_texture, g_gpu.repeat_sampler
            };
            SDL_BindGPUFragmentSamplers(sh_pass, 0, &base, 1);
            if (slot != last_sh_mesh) {
              SDL_GPUBufferBinding vb_bind = { .buffer = slot->vertex_buf, .offset = 0 };
              SDL_GPUBufferBinding ib_bind = { .buffer = slot->index_buf, .offset = 0 };
              SDL_BindGPUVertexBuffers(sh_pass, 0, &vb_bind, 1);
              SDL_BindGPUIndexBuffer(sh_pass, &ib_bind, SDL_GPU_INDEXELEMENTSIZE_32BIT);
              last_sh_mesh = slot;
            }
            uint32_t count = instance_run(i, end_idx, true);
            draw_instances(sh_pass, i, count, slot->index_count, true);
            i += count - 1;
          }
        }
        SDL_EndGPURenderPass(sh_pass);
        pp_profile_end_pass(cmd);
      }
    }

    if (!shadow_ready) {
      cam->fs_lights[11] = cam->fs_lights[POINT_SHADOW] = cam->fs_lights[SPOT_SHADOW] = -1.0f;
      cam->fs_lights[SHADOW_COUNT] = 0;
    }

    // Keep scene color linear. Display transforms belong to the consuming camera.
    if (cam->target) {
      bool target_taa = cam->taa && cam->clear_color_target && cam->view != VIEW_SCENE &&
                        g_gpu.pbr_hdr_opaque_cull != NULL &&
                        ensure_depth_texture(&g_gpu.temporal_depth, cam->target->width, cam->target->height) &&
                        ensure_post_targets(cam->target->width, cam->target->height, false);
      if (target_taa) {
        uint32_t tw = cam->target->width, th = cam->target->height;
        SDL_GPUColorTargetInfo hdr_color = {
          .texture = g_gpu.hdr_color_tex,
          .clear_color = { cam->clear_color[0], cam->clear_color[1], cam->clear_color[2], cam->clear_color[3] },
          .load_op = SDL_GPU_LOADOP_CLEAR,
          .store_op = SDL_GPU_STOREOP_STORE
        };
        SDL_GPUDepthStencilTargetInfo depth_info = {
          .texture = g_gpu.temporal_depth.texture, .clear_depth = 1.0f,
          .load_op = SDL_GPU_LOADOP_CLEAR, .store_op = SDL_GPU_STOREOP_STORE
        };
        cam->msaa = false;
        SDL_GPURenderPass *offscreen = SDL_BeginGPURenderPass(cmd, &hdr_color, 1, &depth_info);
        if (offscreen) {
          pp_profile_start_pass(cmd, "RenderTexture");
          render_camera_meshes(cmd, offscreen, cam, true, false);
          SDL_EndGPURenderPass(offscreen);
          pp_profile_end_pass(cmd);
        }
        used_depth = true;
        bool mask = cam->view == VIEW_REACTIVE;
        bool motion = cam->view == VIEW_MOTION;
        bool has_custom_motion = false, has_motion_draws = false;
        for (uint32_t i = cam->draw_start; motion && i < cam->draw_start + cam->draw_count; i++) {
          if (!mask) mask = reactive_draw(&g_gpu.draws[i]);
          if (g_gpu.draws[i].custom && g_gpu.draws[i].custom->motion) has_custom_motion = true;
        }
        if (motion && !has_custom_motion) {
          for (uint32_t i = 0; i < g_gpu.motion_count; i++) {
            uint32_t idx = g_gpu.motion_draws[i].index;
            if (idx >= cam->draw_start && idx < cam->draw_start + cam->draw_count) {
              has_motion_draws = true;
              break;
            }
          }
        }
        bool run_motion = motion && (has_motion_draws || has_custom_motion);
        bool motion_rg16 = run_motion && !has_custom_motion &&
          SDL_GPUTextureSupportsFormat(g_gpu.device, SDL_GPU_TEXTUREFORMAT_R16G16_FLOAT,
            SDL_GPU_TEXTURETYPE_2D, SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER);
        bool ready = (!mask || render_reactive(cmd, cam, tw, th)) &&
                     (!run_motion || render_motion(cmd, cam, tw, th, motion_rg16));
        used_motion |= ready && run_motion;
        used_reactive |= ready && mask;
        bool target_composited = false;
        if (ready) {
          SDL_GPUTexture *plugin_out = run_plugin_reconstruction(cmd, cam, tw, th, tw, th,
            run_motion, mask, cam->target->texture);
          if (plugin_out) {
            target_composited = true;
            used_recon = true;
          } else {
            float vel_mode = !run_motion ? 0.0f : motion_rg16 ? 1.0f : 2.0f;
            resolve_taa(cmd, cam, tw, th, mask, vel_mode, false, cam->target->texture, true, &target_composited);
          }
        }
        if (!target_composited) {
          SDL_GPUCopyPass *copy = SDL_BeginGPUCopyPass(cmd);
          if (copy) {
            SDL_GPUTextureLocation src = { .texture = g_gpu.hdr_color_tex };
            SDL_GPUTextureLocation dst = { .texture = cam->target->texture };
            SDL_CopyGPUTextureToTexture(copy, &src, &dst, tw, th, 1, false);
            SDL_EndGPUCopyPass(copy);
          }
        }
        continue;
      }
      SDL_GPUColorTargetInfo color = {
        .texture = cam->target->texture,
        .clear_color = { cam->clear_color[0], cam->clear_color[1], cam->clear_color[2], cam->clear_color[3] },
        .load_op = cam->clear_color_target ? SDL_GPU_LOADOP_CLEAR : SDL_GPU_LOADOP_LOAD,
        .store_op = SDL_GPU_STOREOP_STORE
      };
      SDL_GPUDepthStencilTargetInfo depth = {
        .texture = cam->target->depth, .clear_depth = 1.0f,
        .load_op = SDL_GPU_LOADOP_CLEAR, .store_op = SDL_GPU_STOREOP_STORE
      };
      cam->msaa = cam->fs_lights[CAMERA_MSAA] > 0 && attach_msaa(cam->target->width, cam->target->height, &color, &depth);
      SDL_GPURenderPass *offscreen = SDL_BeginGPURenderPass(cmd, &color, 1, &depth);
      if (offscreen) {
        pp_profile_start_pass(cmd, "RenderTexture");
        render_camera_meshes(cmd, offscreen, cam, true, false);
        SDL_EndGPURenderPass(offscreen);
        pp_profile_end_pass(cmd);
      }
      continue;
    }

    // --- Main Camera Pass (HDR + Bloom pipeline OR direct swapchain pass) ---
    bool use_bloom = cam->post_fx[0] > 0.0001f;
    uint32_t scene_w = scene_extent(swap_w, cam->render_scale);
    uint32_t scene_h = scene_extent(swap_h, cam->render_scale);
    bool scaled = scene_w != swap_w || scene_h != swap_h;
    bool taa = cam->taa;
    bool diagnostic = cam->view != VIEW_SCENE && (taa || ensure_inspect_pipeline()) &&
                      ensure_depth_texture(&g_gpu.temporal_depth, scene_w, scene_h);
    if (diagnostic && !taa) use_bloom = false;
    bool use_hdr = (diagnostic || scaled || use_bloom || (cam->fs_lights[CAMERA_MSAA] > 0 && g_gpu.supports_msaa) || cam->fxaa || cam->post_fx[4] == PARTS_AND_PATTERNS_TONEMAP_AGX) &&
                     g_gpu.pbr_hdr_opaque_cull != NULL &&
                     g_gpu.post_hdr_pipeline != NULL &&
                     g_gpu.post_composite_pipeline != NULL &&
                     g_gpu.post_composite_overlay_pipeline != NULL &&
                     (diagnostic || !scaled || ((!draw_gizmos_now || g_gpu.hdr_gizmo) &&
                       ensure_depth_texture(&g_gpu.scaled_depth, scene_w, scene_h))) &&
                     ensure_post_targets(scene_w, scene_h, use_bloom);

    if (use_hdr) {
      cam->frame[4] = (float)scene_w;
      cam->frame[5] = (float)scene_h;
      cam->frame[6] = 1.0f / scene_w;
      cam->frame[7] = 1.0f / scene_h;
      cam->frame[8] = 0.5f * cam->jitter_ndc[0] * (float)scene_w;
      cam->frame[9] = -0.5f * cam->jitter_ndc[1] * (float)scene_h;
      cam->frame[10] = cam->jitter_ndc[0];
      cam->frame[11] = cam->jitter_ndc[1];
      // 1. Render camera meshes into linear HDR target
      SDL_GPUColorTargetInfo hdr_color;
      memset(&hdr_color, 0, sizeof(hdr_color));
      hdr_color.texture = g_gpu.hdr_color_tex;
      if (cam->clear_color_target) {
        hdr_color.clear_color.r = cam->clear_color[0];
        hdr_color.clear_color.g = cam->clear_color[1];
        hdr_color.clear_color.b = cam->clear_color[2];
        hdr_color.clear_color.a = 1.0f;
      } else {
        hdr_color.clear_color.r = 0.0f;
        hdr_color.clear_color.g = 0.0f;
        hdr_color.clear_color.b = 0.0f;
        hdr_color.clear_color.a = 0.0f;
      }
      hdr_color.load_op = SDL_GPU_LOADOP_CLEAR;
      hdr_color.store_op = SDL_GPU_STOREOP_STORE;

      SDL_GPUDepthStencilTargetInfo depth_info;
      memset(&depth_info, 0, sizeof(depth_info));
      depth_info.texture = diagnostic ? g_gpu.temporal_depth.texture : scaled ? g_gpu.scaled_depth.texture : g_gpu.window_depth.texture;
      depth_info.clear_depth = 1.0f;
      depth_info.load_op = SDL_GPU_LOADOP_CLEAR;
      depth_info.store_op = diagnostic || draw_gizmos_now ? SDL_GPU_STOREOP_STORE : SDL_GPU_STOREOP_DONT_CARE;

      cam->msaa = !diagnostic && cam->fs_lights[CAMERA_MSAA] > 0 && (!draw_gizmos_now || g_gpu.ms_gizmo)
        && attach_msaa(scene_w, scene_h, &hdr_color, &depth_info);
      pp_profile_start_pass(cmd, "HDR");
      SDL_GPURenderPass *hdr_pass = SDL_BeginGPURenderPass(cmd, &hdr_color, 1, &depth_info);
      if (!hdr_pass) {
        SDL_CancelGPUCommandBuffer(cmd);
        goto reset_frame;
      }
      render_camera_meshes(cmd, hdr_pass, cam, true, false);
      if (diagnostic && !taa) draw_gizmos_now = false;
      if ((scaled || cam->msaa || taa) && draw_gizmos_now && g_gpu.hdr_gizmo) {
        render_gizmos_in_pass(cmd, hdr_pass, cam->vs_uniform, gizmo_vert_count, cam->msaa ? g_gpu.ms_gizmo : g_gpu.hdr_gizmo);
        draw_gizmos_now = false;
      }
      SDL_EndGPURenderPass(hdr_pass);
      pp_profile_end_pass(cmd);

      SDL_GPUTexture *source = g_gpu.hdr_color_tex;
      bool mask = cam->view == VIEW_REACTIVE;
      bool motion = cam->view == VIEW_MOTION;
      bool ready = false;
      bool taa_composited = false;
      bool plugin_reconstructed = false;
      SDL_GPUTexture *bloom_source = g_gpu.hdr_color_tex;
      if (diagnostic) {
        used_depth = true;
        bool has_custom_motion = false;
        bool has_motion_draws = false;
        for (uint32_t i = cam->draw_start; motion && i < cam->draw_start + cam->draw_count; i++) {
          if (!mask) mask = reactive_draw(&g_gpu.draws[i]);
          if (g_gpu.draws[i].custom && g_gpu.draws[i].custom->motion) has_custom_motion = true;
        }
        if (motion && taa && !has_custom_motion) {
          for (uint32_t i = 0; i < g_gpu.motion_count; i++) {
            uint32_t idx = g_gpu.motion_draws[i].index;
            if (idx >= cam->draw_start && idx < cam->draw_start + cam->draw_count) {
              has_motion_draws = true;
              break;
            }
          }
        }
        bool run_motion = motion && (!taa || has_motion_draws || has_custom_motion);
        bool motion_rg16 = run_motion && taa && !has_custom_motion &&
          SDL_GPUTextureSupportsFormat(g_gpu.device, SDL_GPU_TEXTUREFORMAT_R16G16_FLOAT,
            SDL_GPU_TEXTURETYPE_2D, SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_SAMPLER);
        ready = (!mask || render_reactive(cmd, cam, scene_w, scene_h)) &&
                (!run_motion || render_motion(cmd, cam, scene_w, scene_h, motion_rg16));
        used_motion |= ready && run_motion;
        used_reactive |= ready && mask;
        if (taa && ready) {
          bool taau = scaled && !cam->fsr1;
          uint32_t out_w = taau ? swap_w : scene_w;
          uint32_t out_h = taau ? swap_h : scene_h;
          SDL_GPUTexture *plugin_out = run_plugin_reconstruction(cmd, cam, scene_w, scene_h,
            out_w, out_h, run_motion, mask, NULL);
          if (plugin_out) {
            source = plugin_out;
            plugin_reconstructed = true;
            used_recon = true;
            if (taau) scaled = false;
            else bloom_source = plugin_out;
          } else {
            float vel_mode = !run_motion ? 0.0f : motion_rg16 ? 1.0f : 2.0f;
            bool fuse = !use_bloom && (!scaled || taau) && cam->clear_color_target && !cam->fxaa &&
              cam->post_fx[4] != PARTS_AND_PATTERNS_TONEMAP_AGX;
            SDL_GPUTexture *result = resolve_taa(cmd, cam, out_w, out_h, mask, vel_mode, taau,
              fuse ? swap_tex : NULL, false, &taa_composited);
            if (result) {
              source = result;
              if (taau) scaled = false;
              else bloom_source = result;
            }
          }
        }
      }
      if (use_bloom) {
        // 2. Bloom bright-pass extract + 2x2 downsample (hdr -> bloom_tex_a)
        float extract_u[12] = { 0.0f, cam->post_fx[1], cam->post_fx[2], cam->post_fx[3], cam->post_fx[4], 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
        run_post_fullscreen_pass(cmd, g_gpu.bloom_tex_a, SDL_GPU_LOADOP_DONT_CARE, NULL, g_gpu.post_hdr_pipeline, bloom_source, g_gpu.white_texture, extract_u);

        // 3. Separable 9-tap Gaussian blur (2 passes H+V with stride 1 then stride 2)
        float blur_h1[12] = { 1.0f, 1.0f, 1.0f, 1.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
        float blur_v1[12] = { 2.0f, 1.0f, 1.0f, 1.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
        float blur_h2[12] = { 1.0f, 2.0f, 1.0f, 1.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
        float blur_v2[12] = { 2.0f, 2.0f, 1.0f, 1.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
        run_post_fullscreen_pass(cmd, g_gpu.bloom_tex_b, SDL_GPU_LOADOP_DONT_CARE, NULL, g_gpu.post_hdr_pipeline, g_gpu.bloom_tex_a, g_gpu.white_texture, blur_h1);
        run_post_fullscreen_pass(cmd, g_gpu.bloom_tex_a, SDL_GPU_LOADOP_DONT_CARE, NULL, g_gpu.post_hdr_pipeline, g_gpu.bloom_tex_b, g_gpu.white_texture, blur_v1);
        run_post_fullscreen_pass(cmd, g_gpu.bloom_tex_b, SDL_GPU_LOADOP_DONT_CARE, NULL, g_gpu.post_hdr_pipeline, g_gpu.bloom_tex_a, g_gpu.white_texture, blur_h2);
        run_post_fullscreen_pass(cmd, g_gpu.bloom_tex_a, SDL_GPU_LOADOP_DONT_CARE, NULL, g_gpu.post_hdr_pipeline, g_gpu.bloom_tex_b, g_gpu.white_texture, blur_v2);
      }

      // 4. Composite HDR + Bloom -> Grading -> Tonemapping -> sRGB onto swapchain
      bool taa_unfused = taa && !taa_composited && !plugin_reconstructed && source != g_gpu.hdr_color_tex;
      float comp_u[12] = {
        3.0f,
        use_bloom ? cam->post_fx[0] : 0.0f,
        cam->post_fx[2],
        cam->post_fx[3],
        cam->post_fx[4],
        cam->clear_color_target ? 0.0f : 1.0f,
        cam->fxaa ? 1.0f : 0.0f,
        scaled ? 1.0f : 0.0f,
        taa_unfused && !(scaled && cam->fsr1) ? cam->sharpness : 0.0f,
        taa_unfused && !cam->clear_color_target ? 1.0f : 0.0f,
        0.0f,
        0.0f
      };
      // FSR 1 consumes anti-aliased, display-referred color before UI.
      SDL_GPUGraphicsPipeline *composite = cam->clear_color_target
        ? g_gpu.post_composite_pipeline : g_gpu.post_composite_overlay_pipeline;
      const float *uniforms = comp_u;
      SDL_GPUGraphicsPipeline *rcas = cam->clear_color_target ? g_gpu.rcas : g_gpu.rcas_overlay;
      SDL_GPUTexture *secondary = use_bloom ? g_gpu.bloom_tex_a : g_gpu.white_texture;
      if (diagnostic && !taa) {
        if (ready) {
          if (mask) secondary = g_gpu.reactive;
          composite = g_gpu.inspect_pipeline;
          comp_u[0] = motion ? 1.0f : mask ? 2.0f : 0.0f;
          comp_u[2] = mask ? 1.0f : 0.0f;
          comp_u[1] = cam->vs_uniform[3] || cam->vs_uniform[7] || cam->vs_uniform[11] ? 1.0f : 0.0f;
          source = motion ? g_gpu.velocity : g_gpu.temporal_depth.texture;
        }
      } else if (scaled && cam->fsr1 && g_gpu.easu && rcas && g_gpu.post_sdr_pipeline &&
          ensure_sampled_color(&g_gpu.fsr_input, &g_gpu.fsr_w, &g_gpu.fsr_h, scene_w, scene_h, SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM) &&
          ensure_sampled_color(&g_gpu.fsr_output, &g_gpu.fsr_out_w, &g_gpu.fsr_out_h, swap_w, swap_h, SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM)) {
        comp_u[7] = 0;
        if (run_post_fullscreen_pass(cmd, g_gpu.fsr_input, SDL_GPU_LOADOP_DONT_CARE, NULL, g_gpu.post_sdr_pipeline,
                                     source, use_bloom ? g_gpu.bloom_tex_a : g_gpu.white_texture, comp_u) &&
            run_post_fullscreen_pass(cmd, g_gpu.fsr_output, SDL_GPU_LOADOP_DONT_CARE, NULL, g_gpu.easu,
                                     g_gpu.fsr_input, NULL, NULL)) {
          source = g_gpu.fsr_output;
          composite = rcas;
          uniforms = NULL;
        } else {
          comp_u[7] = 1;
        }
      }
      if (!taa_composited) {
        run_post_fullscreen_pass(
          cmd,
          swap_tex,
          cam->clear_color_target ? SDL_GPU_LOADOP_DONT_CARE : SDL_GPU_LOADOP_LOAD,
          NULL,
          composite,
          source,
          secondary,
          uniforms
        );
      }

      // 5. Gizmos / UI overlay on swapchain if scheduled for this camera
      if (draw_gizmos_now || draw_ui_now) {
        SDL_GPUColorTargetInfo ov_color;
        memset(&ov_color, 0, sizeof(ov_color));
        ov_color.texture = swap_tex;
        ov_color.load_op = SDL_GPU_LOADOP_LOAD;
        ov_color.store_op = SDL_GPU_STOREOP_STORE;

        SDL_GPUDepthStencilTargetInfo ov_depth;
        memset(&ov_depth, 0, sizeof(ov_depth));
        ov_depth.texture = g_gpu.window_depth.texture;
        ov_depth.clear_depth = 1.0f;
        ov_depth.load_op = draw_gizmos_now ? SDL_GPU_LOADOP_LOAD : SDL_GPU_LOADOP_CLEAR;
        ov_depth.store_op = SDL_GPU_STOREOP_DONT_CARE;

        SDL_GPURenderPass *ov_pass = SDL_BeginGPURenderPass(cmd, &ov_color, 1, &ov_depth);
        if (ov_pass) {
          pp_profile_start_pass(cmd, "Overlay");
          if (draw_gizmos_now) {
            render_gizmos_in_pass(cmd, ov_pass, cam->vs_uniform, gizmo_vert_count, g_gpu.gizmo_pipeline);
          }
          if (draw_ui_now) {
            render_ui_in_pass(cmd, ov_pass, swap_w, swap_h);
          }
          SDL_EndGPURenderPass(ov_pass);
          pp_profile_end_pass(cmd);
        }
      }
    } else {
      // Direct to swapchain pass (supports grading, tonemapping, and multi-camera color preservation)
      SDL_GPUColorTargetInfo color_info;
      memset(&color_info, 0, sizeof(color_info));
      color_info.texture = swap_tex;
      color_info.clear_color.r = cam->clear_color[0];
      color_info.clear_color.g = cam->clear_color[1];
      color_info.clear_color.b = cam->clear_color[2];
      color_info.clear_color.a = cam->clear_color[3];
      color_info.load_op = cam->clear_color_target ? SDL_GPU_LOADOP_CLEAR : SDL_GPU_LOADOP_LOAD;
      color_info.store_op = SDL_GPU_STOREOP_STORE;

      SDL_GPUDepthStencilTargetInfo depth_info;
      memset(&depth_info, 0, sizeof(depth_info));
      depth_info.texture = g_gpu.window_depth.texture;
      depth_info.clear_depth = 1.0f;
      depth_info.load_op = SDL_GPU_LOADOP_CLEAR;
      depth_info.store_op = SDL_GPU_STOREOP_DONT_CARE;

      pp_profile_start_pass(cmd, "Main");
      SDL_GPURenderPass *pass = SDL_BeginGPURenderPass(cmd, &color_info, 1, &depth_info);
      if (!pass) {
        SDL_CancelGPUCommandBuffer(cmd);
        goto reset_frame;
      }

      render_camera_meshes(cmd, pass, cam, false, false);

      if (draw_gizmos_now) {
        render_gizmos_in_pass(cmd, pass, cam->vs_uniform, gizmo_vert_count, g_gpu.gizmo_pipeline);
      }

      if (draw_ui_now) {
        render_ui_in_pass(cmd, pass, swap_w, swap_h);
      }

      SDL_EndGPURenderPass(pass);
      pp_profile_end_pass(cmd);
    }
  }

  if (present && present != swap_tex) pp_present_capture(&g_gpu.capture, cmd, present);
  submitted = pp_profile_submit(cmd);

reset_frame:
  release_unused_history(submitted);
  if ((!submitted || !used_recon) && g_gpu.recon_output) {
    SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.recon_output);
    g_gpu.recon_output = NULL;
    g_gpu.recon_w = g_gpu.recon_h = 0;
  }
  g_gpu.motion_count = 0;
  release_temporal_targets(used_depth, used_motion, used_reactive);
  clear_custom_draws();
  pp_profile_cancel();
  g_gpu.camera_count = 0;
  g_gpu.draw_count = 0;
  g_gpu.joint_bytes = g_gpu.history_bytes = 0;
  g_gpu.pending_gizmo_floats = 0;
  g_gpu.pending_ui_floats = 0;
  g_gpu.ui_batch_count = 0;
  return submitted;
}
