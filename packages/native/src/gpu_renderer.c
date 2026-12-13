#include "parts_and_patterns_gpu.h"
#include "shaders_embed.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_GPU_MESHES 1024
#define MAX_GPU_TEXTURES 512
#define MAX_FRAME_DRAWS 4096
#define MAX_UI_BATCHES 256
#define SHADOW_MAP_SIZE 1024

typedef struct GpuMeshSlot {
  bool in_use;
  uint32_t mesh_id;
  SDL_GPUBuffer *vertex_buf;
  SDL_GPUBuffer *index_buf;
  uint32_t index_count;
} GpuMeshSlot;

typedef struct GpuTexSlot {
  bool in_use;
  uint32_t tex_id;
  SDL_GPUTexture *texture;
  uint32_t width;
  uint32_t height;
} GpuTexSlot;

typedef struct PendingMeshDraw {
  uint32_t mesh_id;
  uint32_t base_tex_id;
  bool cast_shadows;
  GpuMeshSlot *mesh_slot;
  GpuTexSlot *tex_slot;
  float model[16];
  float material[12];
} PendingMeshDraw;

typedef struct PendingUiBatch {
  uint32_t tex_id;
  uint32_t vertex_offset;
  uint32_t vertex_count;
} PendingUiBatch;

typedef struct GpuState {
  SDL_Window *window;
  SDL_GPUDevice *device;
  SDL_GPUGraphicsPipeline *pbr_pipeline;
  SDL_GPUGraphicsPipeline *gizmo_pipeline;
  SDL_GPUGraphicsPipeline *shadow_pipeline;
  SDL_GPUGraphicsPipeline *ui_pipeline;
  SDL_GPUTexture *depth_texture;
  SDL_GPUTexture *white_texture;
  SDL_GPUTexture *shadow_color_tex;
  SDL_GPUTexture *shadow_depth_tex;
  SDL_GPUTextureFormat depth_format;
  uint32_t depth_w;
  uint32_t depth_h;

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
  float clear_color[4];
  float frame_vs_uniform[36]; // view_proj (16) + light_view_proj (16) + camera_pos (4)
  float frame_fs_lights[20];  // lights (16) + camera_pos (4)
  PendingMeshDraw draws[MAX_FRAME_DRAWS];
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

static bool has_free_mesh_slot(void) {
  for (int i = 0; i < g_gpu.mesh_high_water; i++) {
    if (!g_gpu.meshes[i].in_use) return true;
  }
  return g_gpu.mesh_high_water < MAX_GPU_MESHES;
}

static bool has_free_tex_slot(void) {
  for (int i = 0; i < g_gpu.tex_high_water; i++) {
    if (!g_gpu.textures[i].in_use) return true;
  }
  return g_gpu.tex_high_water < MAX_GPU_TEXTURES;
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

static SDL_GPUShader *create_spirv_shader(
  SDL_GPUShaderStage stage,
  const uint8_t *code,
  size_t code_size,
  const char *entrypoint,
  uint32_t num_uniform_buffers,
  uint32_t num_storage_textures
) {
  SDL_GPUShaderCreateInfo info;
  memset(&info, 0, sizeof(info));
  info.code = code;
  info.code_size = code_size;
  info.entrypoint = entrypoint;
  info.format = SDL_GPU_SHADERFORMAT_SPIRV;
  info.stage = stage;
  info.num_uniform_buffers = num_uniform_buffers;
  info.num_storage_textures = num_storage_textures;
  return SDL_CreateGPUShader(g_gpu.device, &info);
}

static bool ensure_depth_texture(uint32_t w, uint32_t h) {
  if (w == 0 || h == 0) return false;
  if (g_gpu.depth_texture && g_gpu.depth_w == w && g_gpu.depth_h == h) {
    return true;
  }
  SDL_GPUTextureCreateInfo info;
  memset(&info, 0, sizeof(info));
  info.type = SDL_GPU_TEXTURETYPE_2D;
  info.format = g_gpu.depth_format;
  info.usage = SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET;
  info.width = w;
  info.height = h;
  info.layer_count_or_depth = 1;
  info.num_levels = 1;
  SDL_GPUTexture *new_depth = SDL_CreateGPUTexture(g_gpu.device, &info);
  if (!new_depth) return false;
  if (g_gpu.depth_texture) {
    SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.depth_texture);
  }
  g_gpu.depth_texture = new_depth;
  g_gpu.depth_w = w;
  g_gpu.depth_h = h;
  return true;
}

static SDL_GPUTexture *create_and_upload_texture(
  uint32_t width,
  uint32_t height,
  const uint8_t *rgba_pixels
) {
  uint32_t byte_size = 0;
  if (!g_gpu.device || !rgba_pixels || !checked_rgba_byte_size(width, height, &byte_size)) {
    return NULL;
  }

  SDL_GPUTextureCreateInfo tinfo;
  memset(&tinfo, 0, sizeof(tinfo));
  tinfo.type = SDL_GPU_TEXTURETYPE_2D;
  tinfo.format = SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM;
  tinfo.usage = SDL_GPU_TEXTUREUSAGE_GRAPHICS_STORAGE_READ;
  tinfo.width = width;
  tinfo.height = height;
  tinfo.layer_count_or_depth = 1;
  tinfo.num_levels = 1;

  SDL_GPUTexture *texture = SDL_CreateGPUTexture(g_gpu.device, &tinfo);
  if (!texture) return NULL;

  SDL_GPUTransferBufferCreateInfo tb_info = {
    .usage = SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD,
    .size = byte_size
  };
  SDL_GPUTransferBuffer *tb = SDL_CreateGPUTransferBuffer(g_gpu.device, &tb_info);
  if (!tb) {
    SDL_ReleaseGPUTexture(g_gpu.device, texture);
    return NULL;
  }

  void *mapped = SDL_MapGPUTransferBuffer(g_gpu.device, tb, false);
  if (!mapped) {
    SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
    SDL_ReleaseGPUTexture(g_gpu.device, texture);
    return NULL;
  }
  memcpy(mapped, rgba_pixels, byte_size);
  SDL_UnmapGPUTransferBuffer(g_gpu.device, tb);

  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(g_gpu.device);
  if (!cmd) {
    SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
    SDL_ReleaseGPUTexture(g_gpu.device, texture);
    return NULL;
  }

  SDL_GPUCopyPass *copy = SDL_BeginGPUCopyPass(cmd);
  if (!copy) {
    SDL_CancelGPUCommandBuffer(cmd);
    SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
    SDL_ReleaseGPUTexture(g_gpu.device, texture);
    return NULL;
  }

  SDL_GPUTextureTransferInfo src;
  memset(&src, 0, sizeof(src));
  src.transfer_buffer = tb;
  src.offset = 0;
  src.pixels_per_row = width;
  src.rows_per_layer = height;

  SDL_GPUTextureRegion dst;
  memset(&dst, 0, sizeof(dst));
  dst.texture = texture;
  dst.w = width;
  dst.h = height;
  dst.d = 1;

  SDL_UploadToGPUTexture(copy, &src, &dst, false);
  SDL_EndGPUCopyPass(copy);

  bool submitted = SDL_SubmitGPUCommandBuffer(cmd);
  SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
  if (!submitted) {
    SDL_ReleaseGPUTexture(g_gpu.device, texture);
    return NULL;
  }

  return texture;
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

bool parts_and_patterns_gpu_init(SDL_Window *window) {
  memset(&g_gpu, 0, sizeof(g_gpu));
  if (!window) return false;

#ifdef NDEBUG
  bool debug_mode = false;
#else
  bool debug_mode = true;
#endif
  SDL_GPUDevice *device = SDL_CreateGPUDevice(SDL_GPU_SHADERFORMAT_SPIRV, debug_mode, NULL);
  if (!device) {
    return false;
  }
  if (!SDL_ClaimWindowForGPUDevice(device, window)) {
    SDL_DestroyGPUDevice(device);
    return false;
  }

  g_gpu.window = window;
  g_gpu.device = device;

  if (SDL_GPUTextureSupportsFormat(device, SDL_GPU_TEXTUREFORMAT_D32_FLOAT, SDL_GPU_TEXTURETYPE_2D, SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET)) {
    g_gpu.depth_format = SDL_GPU_TEXTUREFORMAT_D32_FLOAT;
  } else {
    g_gpu.depth_format = SDL_GPU_TEXTUREFORMAT_D24_UNORM;
  }

  SDL_GPUTextureFormat swap_fmt = SDL_GetGPUSwapchainTextureFormat(device, window);

  // --- PBR Pipeline ---
  SDL_GPUShader *pbr_vs = create_spirv_shader(SDL_GPU_SHADERSTAGE_VERTEX, PARTS_AND_PATTERNS_SHADER_PBR_VS_SPV, PARTS_AND_PATTERNS_SHADER_PBR_VS_SPV_len, "vs_main", 2, 0);
  SDL_GPUShader *pbr_fs = create_spirv_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, PARTS_AND_PATTERNS_SHADER_PBR_FS_SPV, PARTS_AND_PATTERNS_SHADER_PBR_FS_SPV_len, "fs_main", 2, 2);
  if (!pbr_vs || !pbr_fs) {
    fprintf(stderr, "Failed to create PBR shaders: %s\n", SDL_GetError());
    if (pbr_vs) SDL_ReleaseGPUShader(device, pbr_vs);
    if (pbr_fs) SDL_ReleaseGPUShader(device, pbr_fs);
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  SDL_GPUVertexBufferDescription pbr_vb_desc;
  memset(&pbr_vb_desc, 0, sizeof(pbr_vb_desc));
  pbr_vb_desc.slot = 0;
  pbr_vb_desc.pitch = 8 * sizeof(float);
  pbr_vb_desc.input_rate = SDL_GPU_VERTEXINPUTRATE_VERTEX;

  SDL_GPUVertexAttribute pbr_attrs[3];
  memset(pbr_attrs, 0, sizeof(pbr_attrs));
  pbr_attrs[0].location = 0; pbr_attrs[0].buffer_slot = 0; pbr_attrs[0].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT3; pbr_attrs[0].offset = 0;
  pbr_attrs[1].location = 1; pbr_attrs[1].buffer_slot = 0; pbr_attrs[1].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT3; pbr_attrs[1].offset = 12;
  pbr_attrs[2].location = 2; pbr_attrs[2].buffer_slot = 0; pbr_attrs[2].format = SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2; pbr_attrs[2].offset = 24;

  SDL_GPUColorTargetDescription color_target;
  memset(&color_target, 0, sizeof(color_target));
  color_target.format = swap_fmt;
  color_target.blend_state.enable_blend = true;
  color_target.blend_state.src_color_blendfactor = SDL_GPU_BLENDFACTOR_SRC_ALPHA;
  color_target.blend_state.dst_color_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
  color_target.blend_state.color_blend_op = SDL_GPU_BLENDOP_ADD;
  color_target.blend_state.src_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
  color_target.blend_state.dst_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
  color_target.blend_state.alpha_blend_op = SDL_GPU_BLENDOP_ADD;

  SDL_GPUGraphicsPipelineCreateInfo pbr_pipe_info;
  memset(&pbr_pipe_info, 0, sizeof(pbr_pipe_info));
  pbr_pipe_info.vertex_shader = pbr_vs;
  pbr_pipe_info.fragment_shader = pbr_fs;
  pbr_pipe_info.vertex_input_state.vertex_buffer_descriptions = &pbr_vb_desc;
  pbr_pipe_info.vertex_input_state.num_vertex_buffers = 1;
  pbr_pipe_info.vertex_input_state.vertex_attributes = pbr_attrs;
  pbr_pipe_info.vertex_input_state.num_vertex_attributes = 3;
  pbr_pipe_info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
  pbr_pipe_info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
  pbr_pipe_info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_BACK;
  pbr_pipe_info.rasterizer_state.front_face = SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
  pbr_pipe_info.depth_stencil_state.enable_depth_test = true;
  pbr_pipe_info.depth_stencil_state.enable_depth_write = true;
  pbr_pipe_info.depth_stencil_state.compare_op = SDL_GPU_COMPAREOP_LESS;
  pbr_pipe_info.target_info.color_target_descriptions = &color_target;
  pbr_pipe_info.target_info.num_color_targets = 1;
  pbr_pipe_info.target_info.depth_stencil_format = g_gpu.depth_format;
  pbr_pipe_info.target_info.has_depth_stencil_target = true;

  g_gpu.pbr_pipeline = SDL_CreateGPUGraphicsPipeline(device, &pbr_pipe_info);
  SDL_ReleaseGPUShader(device, pbr_vs);
  SDL_ReleaseGPUShader(device, pbr_fs);
  if (!g_gpu.pbr_pipeline) {
    fprintf(stderr, "Failed to create PBR graphics pipeline: %s\n", SDL_GetError());
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  // --- Gizmo Line Pipeline ---
  SDL_GPUShader *giz_vs = create_spirv_shader(SDL_GPU_SHADERSTAGE_VERTEX, PARTS_AND_PATTERNS_SHADER_GIZMO_VS_SPV, PARTS_AND_PATTERNS_SHADER_GIZMO_VS_SPV_len, "vs_main", 1, 0);
  SDL_GPUShader *giz_fs = create_spirv_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, PARTS_AND_PATTERNS_SHADER_GIZMO_FS_SPV, PARTS_AND_PATTERNS_SHADER_GIZMO_FS_SPV_len, "fs_main", 0, 0);
  if (!giz_vs || !giz_fs) {
    fprintf(stderr, "Failed to create Gizmo shaders: %s\n", SDL_GetError());
    if (giz_vs) SDL_ReleaseGPUShader(device, giz_vs);
    if (giz_fs) SDL_ReleaseGPUShader(device, giz_fs);
    parts_and_patterns_gpu_shutdown();
    return false;
  }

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
  giz_pipe_info.target_info.color_target_descriptions = &color_target;
  giz_pipe_info.target_info.num_color_targets = 1;
  giz_pipe_info.target_info.depth_stencil_format = g_gpu.depth_format;
  giz_pipe_info.target_info.has_depth_stencil_target = true;

  g_gpu.gizmo_pipeline = SDL_CreateGPUGraphicsPipeline(device, &giz_pipe_info);
  SDL_ReleaseGPUShader(device, giz_vs);
  SDL_ReleaseGPUShader(device, giz_fs);
  if (!g_gpu.gizmo_pipeline) {
    fprintf(stderr, "Failed to create Gizmo pipeline: %s\n", SDL_GetError());
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  // Create default 1x1 white fallback texture for untextured materials (owned separately from user slots; tex_id 0 is reserved)
  const uint8_t white_px[4] = { 255, 255, 255, 255 };
  g_gpu.white_texture = create_and_upload_texture(1, 1, white_px);
  if (!g_gpu.white_texture) {
    fprintf(stderr, "Failed to create default white texture: %s\n", SDL_GetError());
    parts_and_patterns_gpu_shutdown();
    return false;
  }

  // --- Shadow Map Targets & Pipeline (1024x1024 R32_FLOAT + D32_FLOAT) ---
  SDL_GPUTextureCreateInfo sc_info;
  memset(&sc_info, 0, sizeof(sc_info));
  sc_info.type = SDL_GPU_TEXTURETYPE_2D;
  sc_info.format = SDL_GPU_TEXTUREFORMAT_R32_FLOAT;
  sc_info.usage = SDL_GPU_TEXTUREUSAGE_COLOR_TARGET | SDL_GPU_TEXTUREUSAGE_GRAPHICS_STORAGE_READ;
  sc_info.width = SHADOW_MAP_SIZE;
  sc_info.height = SHADOW_MAP_SIZE;
  sc_info.layer_count_or_depth = 1;
  sc_info.num_levels = 1;
  g_gpu.shadow_color_tex = SDL_CreateGPUTexture(device, &sc_info);

  SDL_GPUTextureCreateInfo sd_info;
  memset(&sd_info, 0, sizeof(sd_info));
  sd_info.type = SDL_GPU_TEXTURETYPE_2D;
  sd_info.format = g_gpu.depth_format;
  sd_info.usage = SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET;
  sd_info.width = SHADOW_MAP_SIZE;
  sd_info.height = SHADOW_MAP_SIZE;
  sd_info.layer_count_or_depth = 1;
  sd_info.num_levels = 1;
  g_gpu.shadow_depth_tex = SDL_CreateGPUTexture(device, &sd_info);

  SDL_GPUShader *sh_vs = create_spirv_shader(SDL_GPU_SHADERSTAGE_VERTEX, PARTS_AND_PATTERNS_SHADER_SHADOW_VS_SPV, PARTS_AND_PATTERNS_SHADER_SHADOW_VS_SPV_len, "vs_main", 2, 0);
  SDL_GPUShader *sh_fs = create_spirv_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, PARTS_AND_PATTERNS_SHADER_SHADOW_FS_SPV, PARTS_AND_PATTERNS_SHADER_SHADOW_FS_SPV_len, "fs_main", 0, 0);
  if (sh_vs && sh_fs && g_gpu.shadow_color_tex && g_gpu.shadow_depth_tex) {
    SDL_GPUColorTargetDescription sh_target;
    memset(&sh_target, 0, sizeof(sh_target));
    sh_target.format = SDL_GPU_TEXTUREFORMAT_R32_FLOAT;

    SDL_GPUGraphicsPipelineCreateInfo sh_pipe_info;
    memset(&sh_pipe_info, 0, sizeof(sh_pipe_info));
    sh_pipe_info.vertex_shader = sh_vs;
    sh_pipe_info.fragment_shader = sh_fs;
    sh_pipe_info.vertex_input_state.vertex_buffer_descriptions = &pbr_vb_desc;
    sh_pipe_info.vertex_input_state.num_vertex_buffers = 1;
    sh_pipe_info.vertex_input_state.vertex_attributes = pbr_attrs;
    sh_pipe_info.vertex_input_state.num_vertex_attributes = 3;
    sh_pipe_info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
    sh_pipe_info.rasterizer_state.fill_mode = SDL_GPU_FILLMODE_FILL;
    sh_pipe_info.rasterizer_state.cull_mode = SDL_GPU_CULLMODE_BACK;
    sh_pipe_info.rasterizer_state.front_face = SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE;
    sh_pipe_info.depth_stencil_state.enable_depth_test = true;
    sh_pipe_info.depth_stencil_state.enable_depth_write = true;
    sh_pipe_info.depth_stencil_state.compare_op = SDL_GPU_COMPAREOP_LESS;
    sh_pipe_info.target_info.color_target_descriptions = &sh_target;
    sh_pipe_info.target_info.num_color_targets = 1;
    sh_pipe_info.target_info.depth_stencil_format = g_gpu.depth_format;
    sh_pipe_info.target_info.has_depth_stencil_target = true;

    g_gpu.shadow_pipeline = SDL_CreateGPUGraphicsPipeline(device, &sh_pipe_info);
  }
  if (sh_vs) SDL_ReleaseGPUShader(device, sh_vs);
  if (sh_fs) SDL_ReleaseGPUShader(device, sh_fs);

  // --- UI Overlay Pipeline (alpha-blended screen-space quads, no depth test) ---
  SDL_GPUShader *ui_vs = create_spirv_shader(SDL_GPU_SHADERSTAGE_VERTEX, PARTS_AND_PATTERNS_SHADER_UI_VS_SPV, PARTS_AND_PATTERNS_SHADER_UI_VS_SPV_len, "vs_main", 1, 0);
  SDL_GPUShader *ui_fs = create_spirv_shader(SDL_GPU_SHADERSTAGE_FRAGMENT, PARTS_AND_PATTERNS_SHADER_UI_FS_SPV, PARTS_AND_PATTERNS_SHADER_UI_FS_SPV_len, "fs_main", 0, 1);
  if (ui_vs && ui_fs) {
    SDL_GPUColorTargetDescription ui_target;
    memset(&ui_target, 0, sizeof(ui_target));
    ui_target.format = swap_fmt;
    ui_target.blend_state.enable_blend = true;
    ui_target.blend_state.src_color_blendfactor = SDL_GPU_BLENDFACTOR_SRC_ALPHA;
    ui_target.blend_state.dst_color_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    ui_target.blend_state.color_blend_op = SDL_GPU_BLENDOP_ADD;
    ui_target.blend_state.src_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
    ui_target.blend_state.dst_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA;
    ui_target.blend_state.alpha_blend_op = SDL_GPU_BLENDOP_ADD;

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
    ui_pipe_info.target_info.color_target_descriptions = &ui_target;
    ui_pipe_info.target_info.num_color_targets = 1;
    ui_pipe_info.target_info.depth_stencil_format = g_gpu.depth_format;
    ui_pipe_info.target_info.has_depth_stencil_target = true;

    g_gpu.ui_pipeline = SDL_CreateGPUGraphicsPipeline(device, &ui_pipe_info);
  }
  if (ui_vs) SDL_ReleaseGPUShader(device, ui_vs);
  if (ui_fs) SDL_ReleaseGPUShader(device, ui_fs);

  return true;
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

void parts_and_patterns_gpu_shutdown(void) {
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
      if (g_gpu.meshes[i].vertex_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.meshes[i].vertex_buf);
      if (g_gpu.meshes[i].index_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.meshes[i].index_buf);
      g_gpu.meshes[i].in_use = false;
    }
  }
  for (int i = 0; i < MAX_GPU_TEXTURES; i++) {
    if (g_gpu.textures[i].in_use) {
      if (g_gpu.textures[i].texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.textures[i].texture);
      g_gpu.textures[i].in_use = false;
    }
  }
  if (g_gpu.gizmo_transfer_buf) SDL_ReleaseGPUTransferBuffer(g_gpu.device, g_gpu.gizmo_transfer_buf);
  if (g_gpu.ui_transfer_buf) SDL_ReleaseGPUTransferBuffer(g_gpu.device, g_gpu.ui_transfer_buf);
  if (g_gpu.gizmo_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.gizmo_buf);
  if (g_gpu.ui_buf) SDL_ReleaseGPUBuffer(g_gpu.device, g_gpu.ui_buf);
  if (g_gpu.white_texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.white_texture);
  if (g_gpu.depth_texture) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.depth_texture);
  if (g_gpu.shadow_color_tex) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.shadow_color_tex);
  if (g_gpu.shadow_depth_tex) SDL_ReleaseGPUTexture(g_gpu.device, g_gpu.shadow_depth_tex);
  if (g_gpu.shadow_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.shadow_pipeline);
  if (g_gpu.pbr_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.pbr_pipeline);
  if (g_gpu.gizmo_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.gizmo_pipeline);
  if (g_gpu.ui_pipeline) SDL_ReleaseGPUGraphicsPipeline(g_gpu.device, g_gpu.ui_pipeline);
  if (g_gpu.window) SDL_ReleaseWindowFromGPUDevice(g_gpu.device, g_gpu.window);
  SDL_DestroyGPUDevice(g_gpu.device);
  memset(&g_gpu, 0, sizeof(g_gpu));
}

bool parts_and_patterns_gpu_is_available(void) {
  return g_gpu.device != NULL && g_gpu.pbr_pipeline != NULL;
}

bool parts_and_patterns_gpu_upload_mesh(
  uint32_t mesh_id,
  const float *vertices,
  size_t vertex_float_count,
  const uint32_t *indices,
  size_t index_count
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

  GpuMeshSlot *slot = find_mesh_slot(mesh_id, false);
  if (!slot && !has_free_mesh_slot()) {
    return false;
  }

  SDL_GPUBufferCreateInfo vb_info = { .usage = SDL_GPU_BUFFERUSAGE_VERTEX, .size = vb_size };
  SDL_GPUBufferCreateInfo ib_info = { .usage = SDL_GPU_BUFFERUSAGE_INDEX, .size = ib_size };
  SDL_GPUBuffer *new_vb = SDL_CreateGPUBuffer(g_gpu.device, &vb_info);
  if (!new_vb) return false;

  SDL_GPUBuffer *new_ib = SDL_CreateGPUBuffer(g_gpu.device, &ib_info);
  if (!new_ib) {
    SDL_ReleaseGPUBuffer(g_gpu.device, new_vb);
    return false;
  }

  SDL_GPUTransferBufferCreateInfo tb_info = {
    .usage = SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD,
    .size = total_size
  };
  SDL_GPUTransferBuffer *tb = SDL_CreateGPUTransferBuffer(g_gpu.device, &tb_info);
  if (!tb) {
    SDL_ReleaseGPUBuffer(g_gpu.device, new_ib);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_vb);
    return false;
  }

  uint8_t *mapped = (uint8_t *)SDL_MapGPUTransferBuffer(g_gpu.device, tb, false);
  if (!mapped) {
    SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_ib);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_vb);
    return false;
  }
  memcpy(mapped, vertices, vb_size);
  memcpy(mapped + vb_size, indices, ib_size);
  SDL_UnmapGPUTransferBuffer(g_gpu.device, tb);

  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(g_gpu.device);
  if (!cmd) {
    SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_ib);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_vb);
    return false;
  }

  SDL_GPUCopyPass *copy = SDL_BeginGPUCopyPass(cmd);
  if (!copy) {
    SDL_CancelGPUCommandBuffer(cmd);
    SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_ib);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_vb);
    return false;
  }

  SDL_GPUTransferBufferLocation vb_src = { .transfer_buffer = tb, .offset = 0 };
  SDL_GPUBufferRegion vb_dst = { .buffer = new_vb, .offset = 0, .size = vb_size };
  SDL_UploadToGPUBuffer(copy, &vb_src, &vb_dst, false);

  SDL_GPUTransferBufferLocation ib_src = { .transfer_buffer = tb, .offset = vb_size };
  SDL_GPUBufferRegion ib_dst = { .buffer = new_ib, .offset = 0, .size = ib_size };
  SDL_UploadToGPUBuffer(copy, &ib_src, &ib_dst, false);

  SDL_EndGPUCopyPass(copy);
  bool submitted = SDL_SubmitGPUCommandBuffer(cmd);
  SDL_ReleaseGPUTransferBuffer(g_gpu.device, tb);
  if (!submitted) {
    SDL_ReleaseGPUBuffer(g_gpu.device, new_ib);
    SDL_ReleaseGPUBuffer(g_gpu.device, new_vb);
    return false;
  }

  if (!slot) {
    slot = find_mesh_slot(mesh_id, true);
    if (!slot) {
      SDL_ReleaseGPUBuffer(g_gpu.device, new_ib);
      SDL_ReleaseGPUBuffer(g_gpu.device, new_vb);
      return false;
    }
  }

  SDL_GPUBuffer *old_vb = slot->vertex_buf;
  SDL_GPUBuffer *old_ib = slot->index_buf;
  slot->vertex_buf = new_vb;
  slot->index_buf = new_ib;
  slot->index_count = (uint32_t)index_count;

  if (old_vb) SDL_ReleaseGPUBuffer(g_gpu.device, old_vb);
  if (old_ib) SDL_ReleaseGPUBuffer(g_gpu.device, old_ib);
  return true;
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
  GpuTexSlot *slot = find_tex_slot(tex_id, false);
  if (!slot && !has_free_tex_slot()) {
    return false;
  }

  SDL_GPUTexture *new_tex = create_and_upload_texture(width, height, rgba_pixels);
  if (!new_tex) {
    return false;
  }

  if (!slot) {
    slot = find_tex_slot(tex_id, true);
    if (!slot) {
      SDL_ReleaseGPUTexture(g_gpu.device, new_tex);
      return false;
    }
  }

  SDL_GPUTexture *old_tex = slot->texture;
  slot->texture = new_tex;
  slot->width = width;
  slot->height = height;
  if (old_tex) {
    SDL_ReleaseGPUTexture(g_gpu.device, old_tex);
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
  if (!parts_and_patterns_gpu_is_available() || !view_proj_16 || !light_view_proj_16 || !camera_pos_4 || !lights_16) {
    return false;
  }
  g_gpu.frame_active = true;
  g_gpu.draw_count = 0;
  g_gpu.pending_gizmo_floats = 0;
  g_gpu.pending_ui_floats = 0;
  g_gpu.ui_batch_count = 0;
  g_gpu.clear_color[0] = clear_r;
  g_gpu.clear_color[1] = clear_g;
  g_gpu.clear_color[2] = clear_b;
  g_gpu.clear_color[3] = clear_a;

  memcpy(g_gpu.frame_vs_uniform, view_proj_16, 16 * sizeof(float));
  memcpy(g_gpu.frame_vs_uniform + 16, light_view_proj_16, 16 * sizeof(float));
  memcpy(g_gpu.frame_vs_uniform + 32, camera_pos_4, 4 * sizeof(float));

  memcpy(g_gpu.frame_fs_lights, lights_16, 16 * sizeof(float));
  memcpy(g_gpu.frame_fs_lights + 16, camera_pos_4, 4 * sizeof(float));
  return true;
}

void parts_and_patterns_gpu_draw_mesh(
  uint32_t mesh_id,
  const float *model_16,
  const float *material_12,
  uint32_t base_tex_id,
  bool cast_shadows
) {
  if (!g_gpu.frame_active || !model_16 || !material_12 || g_gpu.draw_count >= MAX_FRAME_DRAWS) return;
  PendingMeshDraw *d = &g_gpu.draws[g_gpu.draw_count++];
  d->mesh_id = mesh_id;
  d->base_tex_id = base_tex_id;
  d->cast_shadows = cast_shadows;
  d->mesh_slot = find_mesh_slot(mesh_id, false);
  d->tex_slot = base_tex_id != 0 ? find_tex_slot(base_tex_id, false) : NULL;
  memcpy(d->model, model_16, 16 * sizeof(float));
  memcpy(d->material, material_12, 12 * sizeof(float));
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

void parts_and_patterns_gpu_end_frame(void) {
  if (!g_gpu.frame_active) return;
  g_gpu.frame_active = false;

  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(g_gpu.device);
  if (!cmd) goto reset_frame;

  SDL_GPUTexture *swap_tex = NULL;
  uint32_t swap_w = 0, swap_h = 0;
  if (!SDL_WaitAndAcquireGPUSwapchainTexture(cmd, g_gpu.window, &swap_tex, &swap_w, &swap_h) || !swap_tex) {
    SDL_CancelGPUCommandBuffer(cmd);
    goto reset_frame;
  }

  if (!ensure_depth_texture(swap_w, swap_h)) {
    SDL_CancelGPUCommandBuffer(cmd);
    goto reset_frame;
  }

  // Upload dynamic gizmo + UI overlay vertices BEFORE starting render pass (reusing persistent transfer buffers)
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

  // --- Pass 0: Directional Shadow Map Pass ---
  if (g_gpu.shadow_pipeline && g_gpu.shadow_color_tex && g_gpu.shadow_depth_tex) {
    SDL_GPUColorTargetInfo sh_color;
    memset(&sh_color, 0, sizeof(sh_color));
    sh_color.texture = g_gpu.shadow_color_tex;
    sh_color.clear_color.r = 1.0f;
    sh_color.clear_color.g = 1.0f;
    sh_color.clear_color.b = 1.0f;
    sh_color.clear_color.a = 1.0f;
    sh_color.load_op = SDL_GPU_LOADOP_CLEAR;
    sh_color.store_op = SDL_GPU_STOREOP_STORE;

    SDL_GPUDepthStencilTargetInfo sh_depth;
    memset(&sh_depth, 0, sizeof(sh_depth));
    sh_depth.texture = g_gpu.shadow_depth_tex;
    sh_depth.clear_depth = 1.0f;
    sh_depth.load_op = SDL_GPU_LOADOP_CLEAR;
    sh_depth.store_op = SDL_GPU_STOREOP_DONT_CARE;

    SDL_GPURenderPass *sh_pass = SDL_BeginGPURenderPass(cmd, &sh_color, 1, &sh_depth);
    if (sh_pass) {
      SDL_BindGPUGraphicsPipeline(sh_pass, g_gpu.shadow_pipeline);
      SDL_PushGPUVertexUniformData(cmd, 0, g_gpu.frame_vs_uniform + 16, 16 * sizeof(float));

      GpuMeshSlot *last_sh_mesh = NULL;
      for (uint32_t i = 0; i < g_gpu.draw_count; i++) {
        PendingMeshDraw *d = &g_gpu.draws[i];
        if (!d->cast_shadows) continue;
        GpuMeshSlot *slot = d->mesh_slot;
        if (!slot || !slot->vertex_buf || !slot->index_buf) continue;

        SDL_PushGPUVertexUniformData(cmd, 1, d->model, sizeof(d->model));
        if (slot != last_sh_mesh) {
          SDL_GPUBufferBinding vb_bind = { .buffer = slot->vertex_buf, .offset = 0 };
          SDL_GPUBufferBinding ib_bind = { .buffer = slot->index_buf, .offset = 0 };
          SDL_BindGPUVertexBuffers(sh_pass, 0, &vb_bind, 1);
          SDL_BindGPUIndexBuffer(sh_pass, &ib_bind, SDL_GPU_INDEXELEMENTSIZE_32BIT);
          last_sh_mesh = slot;
        }
        SDL_DrawGPUIndexedPrimitives(sh_pass, slot->index_count, 1, 0, 0, 0);
      }
      SDL_EndGPURenderPass(sh_pass);
    }
  }

  // --- Pass 1: Main Color + Depth Pass ---
  SDL_GPUColorTargetInfo color_info;
  memset(&color_info, 0, sizeof(color_info));
  color_info.texture = swap_tex;
  color_info.clear_color.r = g_gpu.clear_color[0];
  color_info.clear_color.g = g_gpu.clear_color[1];
  color_info.clear_color.b = g_gpu.clear_color[2];
  color_info.clear_color.a = g_gpu.clear_color[3];
  color_info.load_op = SDL_GPU_LOADOP_CLEAR;
  color_info.store_op = SDL_GPU_STOREOP_STORE;

  SDL_GPUDepthStencilTargetInfo depth_info;
  memset(&depth_info, 0, sizeof(depth_info));
  depth_info.texture = g_gpu.depth_texture;
  depth_info.clear_depth = 1.0f;
  depth_info.load_op = SDL_GPU_LOADOP_CLEAR;
  depth_info.store_op = SDL_GPU_STOREOP_DONT_CARE;

  SDL_GPURenderPass *pass = SDL_BeginGPURenderPass(cmd, &color_info, 1, &depth_info);
  if (!pass) {
    SDL_CancelGPUCommandBuffer(cmd);
    goto reset_frame;
  }

  // 1. Draw PBR meshes
  if (g_gpu.draw_count > 0) {
    SDL_BindGPUGraphicsPipeline(pass, g_gpu.pbr_pipeline);
    SDL_PushGPUVertexUniformData(cmd, 0, g_gpu.frame_vs_uniform, sizeof(g_gpu.frame_vs_uniform));
    SDL_PushGPUFragmentUniformData(cmd, 0, g_gpu.frame_fs_lights, sizeof(g_gpu.frame_fs_lights));

    SDL_GPUTexture *bound_shadow = g_gpu.shadow_color_tex ? g_gpu.shadow_color_tex : g_gpu.white_texture;
    GpuMeshSlot *last_mesh = NULL;
    SDL_GPUTexture *last_tex = NULL;

    for (uint32_t i = 0; i < g_gpu.draw_count; i++) {
      PendingMeshDraw *d = &g_gpu.draws[i];
      GpuMeshSlot *slot = d->mesh_slot;
      if (!slot || !slot->vertex_buf || !slot->index_buf) continue;

      SDL_PushGPUVertexUniformData(cmd, 1, d->model, sizeof(d->model));
      SDL_PushGPUFragmentUniformData(cmd, 1, d->material, sizeof(d->material));

      SDL_GPUTexture *bound_tex = (d->tex_slot && d->tex_slot->texture) ? d->tex_slot->texture : g_gpu.white_texture;
      if (bound_tex && bound_shadow && bound_tex != last_tex) {
        SDL_GPUTexture *texs[2] = { bound_tex, bound_shadow };
        SDL_BindGPUFragmentStorageTextures(pass, 0, texs, 2);
        last_tex = bound_tex;
      }

      if (slot != last_mesh) {
        SDL_GPUBufferBinding vb_bind = { .buffer = slot->vertex_buf, .offset = 0 };
        SDL_GPUBufferBinding ib_bind = { .buffer = slot->index_buf, .offset = 0 };
        SDL_BindGPUVertexBuffers(pass, 0, &vb_bind, 1);
        SDL_BindGPUIndexBuffer(pass, &ib_bind, SDL_GPU_INDEXELEMENTSIZE_32BIT);
        last_mesh = slot;
      }
      SDL_DrawGPUIndexedPrimitives(pass, slot->index_count, 1, 0, 0, 0);
    }
  }

  // 2. Draw Gizmo debug lines
  if (upload_gizmo && gizmo_vert_count >= 2 && g_gpu.gizmo_buf) {
    SDL_BindGPUGraphicsPipeline(pass, g_gpu.gizmo_pipeline);
    SDL_PushGPUVertexUniformData(cmd, 0, g_gpu.frame_vs_uniform, 16 * sizeof(float));
    SDL_GPUBufferBinding vb_bind = { .buffer = g_gpu.gizmo_buf, .offset = 0 };
    SDL_BindGPUVertexBuffers(pass, 0, &vb_bind, 1);
    SDL_DrawGPUPrimitives(pass, gizmo_vert_count, 1, 0, 0);
  }

  // 3. Draw UI overlay quads (alpha-blended, screen-space pixels)
  if (upload_ui && g_gpu.ui_pipeline && g_gpu.ui_batch_count > 0 && g_gpu.ui_buf) {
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
        SDL_BindGPUFragmentStorageTextures(pass, 0, &bound_tex, 1);
      }
      SDL_DrawGPUPrimitives(pass, b->vertex_count, 1, b->vertex_offset, 0);
    }
  }

  SDL_EndGPURenderPass(pass);
  (void)SDL_SubmitGPUCommandBuffer(cmd);

reset_frame:
  g_gpu.draw_count = 0;
  g_gpu.pending_gizmo_floats = 0;
  g_gpu.pending_ui_floats = 0;
  g_gpu.ui_batch_count = 0;
}
