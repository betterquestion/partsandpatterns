#ifndef MOCK_SDL3_SDL_H
#define MOCK_SDL3_SDL_H
#define SDL_GPU_CULLMODE_FRONT 2
#define SDL_GPU_COMPAREOP_EQUAL 3
#define SDL_GPU_COMPAREOP_ALWAYS 7

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct SDL_Surface SDL_Surface;
typedef struct SDL_Window { int id; } SDL_Window;
typedef struct SDL_GPUDevice { int id; } SDL_GPUDevice;
typedef struct SDL_GPUShader { int id; } SDL_GPUShader;
typedef struct SDL_GPUGraphicsPipeline { int id; } SDL_GPUGraphicsPipeline;
typedef struct SDL_GPUBuffer { int id; uint32_t size; uint32_t usage; } SDL_GPUBuffer;
typedef struct SDL_GPUTransferBuffer { int id; uint32_t size; uint8_t *data; bool mapped; } SDL_GPUTransferBuffer;
typedef struct SDL_GPUTexture { int id; uint32_t w; uint32_t h; uint32_t format; } SDL_GPUTexture;
typedef struct SDL_GPUCommandBuffer { int id; bool active; } SDL_GPUCommandBuffer;
typedef struct SDL_GPUCopyPass { int id; } SDL_GPUCopyPass;
typedef struct SDL_GPURenderPass { int id; } SDL_GPURenderPass;

typedef uint32_t SDL_GPUShaderFormat;
#define SDL_GPU_SHADERFORMAT_SPIRV 1u
#define SDL_GPU_SHADERFORMAT_MSL 2u
#define SDL_GPU_SHADERFORMAT_DXIL 4u
#define SDL_GPU_FILTER_LINEAR 1
#define SDL_GPU_FILTER_NEAREST 0
#define SDL_GPU_SAMPLERMIPMAPMODE_LINEAR 1
#define SDL_GPU_SAMPLERMIPMAPMODE_NEAREST 0
#define SDL_GPU_SAMPLERADDRESSMODE_REPEAT 0
#define SDL_GPU_SAMPLERADDRESSMODE_CLAMP_TO_EDGE 1
#define SDL_GPU_TEXTUREUSAGE_SAMPLER (1u << 3)
#define SDL_GPU_TEXTUREUSAGE_COMPUTE_STORAGE_WRITE (1u << 5)
typedef uint32_t SDL_PropertiesID;
#define SDL_PROP_GPU_DEVICE_NAME_STRING "SDL.gpu.device.name"
#define SDL_PROP_GPU_DEVICE_DRIVER_VERSION_STRING "SDL.gpu.device.driver_version"
#define SDL_PROP_GPU_DEVICE_DRIVER_INFO_STRING "SDL.gpu.device.driver_info"
const char *SDL_GetGPUDeviceDriver(SDL_GPUDevice *device);
SDL_PropertiesID SDL_GetGPUDeviceProperties(SDL_GPUDevice *device);
const char *SDL_GetStringProperty(SDL_PropertiesID props, const char *name, const char *default_value);
typedef struct SDL_GPUSamplerCreateInfo {
  int min_filter, mag_filter, mipmap_mode, address_mode_u, address_mode_v, address_mode_w;
  float max_lod, max_anisotropy;
  bool enable_anisotropy, enable_compare;
  int compare_op;
} SDL_GPUSamplerCreateInfo;
typedef SDL_GPUSamplerCreateInfo SDL_GPUSampler;
typedef struct { SDL_GPUTexture *texture; SDL_GPUSampler *sampler; } SDL_GPUTextureSamplerBinding;
SDL_GPUShaderFormat SDL_GetGPUShaderFormats(SDL_GPUDevice *device);
SDL_GPUSampler *SDL_CreateGPUSampler(SDL_GPUDevice *device, const SDL_GPUSamplerCreateInfo *info);
void SDL_ReleaseGPUSampler(SDL_GPUDevice *device, SDL_GPUSampler *sampler);
void SDL_GenerateMipmapsForGPUTexture(SDL_GPUCommandBuffer *cmd, SDL_GPUTexture *texture);

typedef enum SDL_GPUShaderStage {
  SDL_GPU_SHADERSTAGE_VERTEX = 0,
  SDL_GPU_SHADERSTAGE_FRAGMENT = 1
} SDL_GPUShaderStage;

typedef enum SDL_GPUTextureType {
  SDL_GPU_TEXTURETYPE_2D = 0
} SDL_GPUTextureType;

typedef enum SDL_GPUTextureFormat {
  SDL_GPU_TEXTUREFORMAT_R8G8B8A8_UNORM = 1,
  SDL_GPU_TEXTUREFORMAT_R32_FLOAT = 2,
  SDL_GPU_TEXTUREFORMAT_D32_FLOAT = 3,
  SDL_GPU_TEXTUREFORMAT_D24_UNORM = 4,
  SDL_GPU_TEXTUREFORMAT_R16G16B16A16_FLOAT = 5,
  SDL_GPU_TEXTUREFORMAT_R16G16_FLOAT = 6
} SDL_GPUTextureFormat;

typedef uint32_t SDL_GPUTextureUsageFlags;
#define SDL_GPU_TEXTUREUSAGE_COLOR_TARGET (1u << 0)
#define SDL_GPU_TEXTUREUSAGE_DEPTH_STENCIL_TARGET (1u << 1)
#define SDL_GPU_TEXTUREUSAGE_GRAPHICS_STORAGE_READ (1u << 2)

typedef uint32_t SDL_GPUBufferUsageFlags;
#define SDL_GPU_BUFFERUSAGE_GRAPHICS_STORAGE_READ (1u << 4)
#define SDL_GPU_BUFFERUSAGE_VERTEX (1u << 0)
#define SDL_GPU_BUFFERUSAGE_INDEX (1u << 1)

typedef enum SDL_GPUTransferBufferUsage {
  SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD = 0
} SDL_GPUTransferBufferUsage;

typedef enum SDL_GPUVertexInputRate {
  SDL_GPU_VERTEXINPUTRATE_VERTEX = 0, SDL_GPU_VERTEXINPUTRATE_INSTANCE = 1
} SDL_GPUVertexInputRate;

typedef enum SDL_GPUVertexElementFormat {
  SDL_GPU_VERTEXELEMENTFORMAT_FLOAT2 = 1,
  SDL_GPU_VERTEXELEMENTFORMAT_FLOAT3 = 2,
  SDL_GPU_VERTEXELEMENTFORMAT_FLOAT4 = 3
} SDL_GPUVertexElementFormat;

typedef enum SDL_GPUBlendFactor {
  SDL_GPU_BLENDFACTOR_ONE = 1,
  SDL_GPU_BLENDFACTOR_SRC_ALPHA = 2,
  SDL_GPU_BLENDFACTOR_ONE_MINUS_SRC_ALPHA = 3
} SDL_GPUBlendFactor;

typedef enum SDL_GPUBlendOp {
  SDL_GPU_BLENDOP_ADD = 1
} SDL_GPUBlendOp;

typedef enum SDL_GPUPrimitiveType {
  SDL_GPU_PRIMITIVETYPE_TRIANGLELIST = 1,
  SDL_GPU_PRIMITIVETYPE_LINELIST = 2
} SDL_GPUPrimitiveType;

typedef enum SDL_GPUFillMode {
  SDL_GPU_FILLMODE_FILL = 1
} SDL_GPUFillMode;

typedef enum SDL_GPUCullMode {
  SDL_GPU_CULLMODE_NONE = 0,
  SDL_GPU_CULLMODE_BACK = 1
} SDL_GPUCullMode;

typedef enum SDL_GPUFrontFace {
  SDL_GPU_FRONTFACE_COUNTER_CLOCKWISE = 0
} SDL_GPUFrontFace;

typedef enum SDL_GPUCompareOp {
  SDL_GPU_COMPAREOP_LESS = 1,
  SDL_GPU_COMPAREOP_LESS_OR_EQUAL = 2
} SDL_GPUCompareOp;

typedef enum SDL_GPULoadOp {
  SDL_GPU_LOADOP_LOAD = 0,
  SDL_GPU_LOADOP_CLEAR = 1,
  SDL_GPU_LOADOP_DONT_CARE = 2
} SDL_GPULoadOp;

typedef enum SDL_GPUStoreOp {
  SDL_GPU_STOREOP_STORE = 1,
  SDL_GPU_STOREOP_DONT_CARE = 2,
  SDL_GPU_STOREOP_RESOLVE = 3
} SDL_GPUStoreOp;

typedef enum SDL_GPUIndexElementSize {
  SDL_GPU_INDEXELEMENTSIZE_32BIT = 1
} SDL_GPUIndexElementSize;

typedef enum SDL_GPUPresentMode {
  SDL_GPU_PRESENTMODE_VSYNC = 0,
  SDL_GPU_PRESENTMODE_IMMEDIATE = 1,
  SDL_GPU_PRESENTMODE_MAILBOX = 2
} SDL_GPUPresentMode;

typedef enum SDL_GPUSwapchainComposition {
  SDL_GPU_SWAPCHAINCOMPOSITION_SDR = 0
} SDL_GPUSwapchainComposition;

typedef struct SDL_FColor {
  float r, g, b, a;
} SDL_FColor;

typedef struct SDL_GPUShaderCreateInfo {
  size_t code_size;
  const uint8_t *code;
  const char *entrypoint;
  SDL_GPUShaderFormat format;
  SDL_GPUShaderStage stage;
  uint32_t num_uniform_buffers;
  uint32_t num_storage_buffers;
  uint32_t num_samplers;
} SDL_GPUShaderCreateInfo;

typedef struct { float x, y, w, h, min_depth, max_depth; } SDL_GPUViewport;
typedef struct { int x, y, w, h; } SDL_Rect;
typedef enum { SDL_GPU_SAMPLECOUNT_1, SDL_GPU_SAMPLECOUNT_2, SDL_GPU_SAMPLECOUNT_4 } SDL_GPUSampleCount;
typedef struct SDL_GPUTextureCreateInfo {
  SDL_GPUSampleCount sample_count;
  SDL_GPUTextureType type;
  SDL_GPUTextureFormat format;
  SDL_GPUTextureUsageFlags usage;
  uint32_t width;
  uint32_t height;
  uint32_t layer_count_or_depth;
  uint32_t num_levels;
} SDL_GPUTextureCreateInfo;

typedef struct SDL_GPUBufferCreateInfo {
  SDL_GPUBufferUsageFlags usage;
  uint32_t size;
} SDL_GPUBufferCreateInfo;

typedef struct SDL_GPUTransferBufferCreateInfo {
  SDL_GPUTransferBufferUsage usage;
  uint32_t size;
} SDL_GPUTransferBufferCreateInfo;

typedef struct SDL_GPUVertexBufferDescription {
  uint32_t slot;
  uint32_t pitch;
  SDL_GPUVertexInputRate input_rate;
} SDL_GPUVertexBufferDescription;

typedef struct SDL_GPUVertexAttribute {
  uint32_t location;
  uint32_t buffer_slot;
  SDL_GPUVertexElementFormat format;
  uint32_t offset;
} SDL_GPUVertexAttribute;

typedef struct SDL_GPUColorTargetBlendState {
  bool enable_blend;
  SDL_GPUBlendFactor src_color_blendfactor;
  SDL_GPUBlendFactor dst_color_blendfactor;
  SDL_GPUBlendOp color_blend_op;
  SDL_GPUBlendFactor src_alpha_blendfactor;
  SDL_GPUBlendFactor dst_alpha_blendfactor;
  SDL_GPUBlendOp alpha_blend_op;
} SDL_GPUColorTargetBlendState;

typedef struct SDL_GPUColorTargetDescription {
  SDL_GPUTextureFormat format;
  SDL_GPUColorTargetBlendState blend_state;
} SDL_GPUColorTargetDescription;

typedef struct SDL_GPUVertexInputState {
  const SDL_GPUVertexBufferDescription *vertex_buffer_descriptions;
  uint32_t num_vertex_buffers;
  const SDL_GPUVertexAttribute *vertex_attributes;
  uint32_t num_vertex_attributes;
} SDL_GPUVertexInputState;

typedef struct SDL_GPURasterizerState {
  SDL_GPUFillMode fill_mode;
  SDL_GPUCullMode cull_mode;
  SDL_GPUFrontFace front_face;
} SDL_GPURasterizerState;

typedef struct SDL_GPUDepthStencilState {
  bool enable_depth_test;
  bool enable_depth_write;
  SDL_GPUCompareOp compare_op;
} SDL_GPUDepthStencilState;

typedef struct SDL_GPUGraphicsPipelineTargetInfo {
  const SDL_GPUColorTargetDescription *color_target_descriptions;
  uint32_t num_color_targets;
  SDL_GPUTextureFormat depth_stencil_format;
  bool has_depth_stencil_target;
} SDL_GPUGraphicsPipelineTargetInfo;

typedef struct SDL_GPUGraphicsPipelineCreateInfo {
  struct { SDL_GPUSampleCount sample_count; } multisample_state;
  SDL_GPUShader *vertex_shader;
  SDL_GPUShader *fragment_shader;
  SDL_GPUVertexInputState vertex_input_state;
  SDL_GPUPrimitiveType primitive_type;
  SDL_GPURasterizerState rasterizer_state;
  SDL_GPUDepthStencilState depth_stencil_state;
  SDL_GPUGraphicsPipelineTargetInfo target_info;
} SDL_GPUGraphicsPipelineCreateInfo;

typedef struct SDL_GPUTransferBufferLocation {
  SDL_GPUTransferBuffer *transfer_buffer;
  uint32_t offset;
} SDL_GPUTransferBufferLocation;

typedef struct SDL_GPUBufferRegion {
  SDL_GPUBuffer *buffer;
  uint32_t offset;
  uint32_t size;
} SDL_GPUBufferRegion;

typedef struct SDL_GPUTextureTransferInfo {
  SDL_GPUTransferBuffer *transfer_buffer;
  uint32_t offset;
  uint32_t pixels_per_row;
  uint32_t rows_per_layer;
} SDL_GPUTextureTransferInfo;

typedef struct SDL_GPUTextureRegion {
  SDL_GPUTexture *texture;
  uint32_t w, h, d;
} SDL_GPUTextureRegion;

typedef struct SDL_GPUTextureLocation {
  SDL_GPUTexture *texture;
  uint32_t mip_level, layer, x, y, z;
} SDL_GPUTextureLocation;

typedef struct SDL_GPUColorTargetInfo {
  SDL_GPUTexture *resolve_texture;
  SDL_GPUTexture *texture;
  SDL_FColor clear_color;
  SDL_GPULoadOp load_op;
  SDL_GPUStoreOp store_op;
} SDL_GPUColorTargetInfo;

typedef struct SDL_GPUDepthStencilTargetInfo {
  SDL_GPUTexture *texture;
  float clear_depth;
  SDL_GPULoadOp load_op;
  SDL_GPUStoreOp store_op;
} SDL_GPUDepthStencilTargetInfo;

typedef struct SDL_GPUBufferBinding {
  SDL_GPUBuffer *buffer;
  uint32_t offset;
} SDL_GPUBufferBinding;

const char *SDL_GetError(void);
SDL_GPUDevice *SDL_CreateGPUDevice(SDL_GPUShaderFormat format_flags, bool debug_mode, const char *name);
void SDL_DestroyGPUDevice(SDL_GPUDevice *device);
bool SDL_ClaimWindowForGPUDevice(SDL_GPUDevice *device, SDL_Window *window);
void SDL_ReleaseWindowFromGPUDevice(SDL_GPUDevice *device, SDL_Window *window);
void SDL_SetGPUViewport(SDL_GPURenderPass *, const SDL_GPUViewport *);
void SDL_SetGPUScissor(SDL_GPURenderPass *, const SDL_Rect *);
bool SDL_GPUTextureSupportsSampleCount(SDL_GPUDevice *, SDL_GPUTextureFormat, SDL_GPUSampleCount);
bool SDL_GPUTextureSupportsFormat(SDL_GPUDevice *device, SDL_GPUTextureFormat format, SDL_GPUTextureType type, SDL_GPUTextureUsageFlags usage);
SDL_GPUTextureFormat SDL_GetGPUSwapchainTextureFormat(SDL_GPUDevice *device, SDL_Window *window);
bool SDL_WindowSupportsGPUPresentMode(SDL_GPUDevice *device, SDL_Window *window, SDL_GPUPresentMode present_mode);
bool SDL_SetGPUSwapchainParameters(SDL_GPUDevice *device, SDL_Window *window, SDL_GPUSwapchainComposition composition, SDL_GPUPresentMode present_mode);

SDL_GPUShader *SDL_CreateGPUShader(SDL_GPUDevice *device, const SDL_GPUShaderCreateInfo *createinfo);
void SDL_ReleaseGPUShader(SDL_GPUDevice *device, SDL_GPUShader *shader);

SDL_GPUGraphicsPipeline *SDL_CreateGPUGraphicsPipeline(SDL_GPUDevice *device, const SDL_GPUGraphicsPipelineCreateInfo *createinfo);
void SDL_ReleaseGPUGraphicsPipeline(SDL_GPUDevice *device, SDL_GPUGraphicsPipeline *pipeline);

SDL_GPUBuffer *SDL_CreateGPUBuffer(SDL_GPUDevice *device, const SDL_GPUBufferCreateInfo *createinfo);
void SDL_ReleaseGPUBuffer(SDL_GPUDevice *device, SDL_GPUBuffer *buffer);

SDL_GPUTransferBuffer *SDL_CreateGPUTransferBuffer(SDL_GPUDevice *device, const SDL_GPUTransferBufferCreateInfo *createinfo);
void SDL_ReleaseGPUTransferBuffer(SDL_GPUDevice *device, SDL_GPUTransferBuffer *transfer_buffer);
void *SDL_MapGPUTransferBuffer(SDL_GPUDevice *device, SDL_GPUTransferBuffer *transfer_buffer, bool cycle);
void SDL_UnmapGPUTransferBuffer(SDL_GPUDevice *device, SDL_GPUTransferBuffer *transfer_buffer);

SDL_GPUTexture *SDL_CreateGPUTexture(SDL_GPUDevice *device, const SDL_GPUTextureCreateInfo *createinfo);
void SDL_ReleaseGPUTexture(SDL_GPUDevice *device, SDL_GPUTexture *texture);

SDL_GPUCommandBuffer *SDL_AcquireGPUCommandBuffer(SDL_GPUDevice *device);
bool SDL_SubmitGPUCommandBuffer(SDL_GPUCommandBuffer *command_buffer);
bool SDL_CancelGPUCommandBuffer(SDL_GPUCommandBuffer *command_buffer);
bool SDL_WaitAndAcquireGPUSwapchainTexture(SDL_GPUCommandBuffer *command_buffer, SDL_Window *window, SDL_GPUTexture **swapchain_texture, uint32_t *swapchain_texture_width, uint32_t *swapchain_texture_height);

SDL_GPUCopyPass *SDL_BeginGPUCopyPass(SDL_GPUCommandBuffer *command_buffer);
void SDL_UploadToGPUBuffer(SDL_GPUCopyPass *copy_pass, const SDL_GPUTransferBufferLocation *source, const SDL_GPUBufferRegion *destination, bool cycle);
void SDL_UploadToGPUTexture(SDL_GPUCopyPass *copy_pass, const SDL_GPUTextureTransferInfo *source, const SDL_GPUTextureRegion *destination, bool cycle);
void SDL_CopyGPUTextureToTexture(SDL_GPUCopyPass *copy_pass, const SDL_GPUTextureLocation *source, const SDL_GPUTextureLocation *destination, uint32_t w, uint32_t h, uint32_t d, bool cycle);
void SDL_EndGPUCopyPass(SDL_GPUCopyPass *copy_pass);

SDL_GPURenderPass *SDL_BeginGPURenderPass(SDL_GPUCommandBuffer *command_buffer, const SDL_GPUColorTargetInfo *color_target_infos, uint32_t num_color_targets, const SDL_GPUDepthStencilTargetInfo *depth_stencil_target_info);
void SDL_BindGPUGraphicsPipeline(SDL_GPURenderPass *render_pass, SDL_GPUGraphicsPipeline *graphics_pipeline);
void SDL_PushGPUVertexUniformData(SDL_GPUCommandBuffer *command_buffer, uint32_t slot_index, const void *data, uint32_t length);
void SDL_PushGPUFragmentUniformData(SDL_GPUCommandBuffer *command_buffer, uint32_t slot_index, const void *data, uint32_t length);
void SDL_BindGPUFragmentSamplers(SDL_GPURenderPass *render_pass, uint32_t first_slot, const SDL_GPUTextureSamplerBinding *bindings, uint32_t num_bindings);
void SDL_BindGPUVertexStorageBuffers(SDL_GPURenderPass *, uint32_t, SDL_GPUBuffer *const *, uint32_t);
void SDL_BindGPUVertexBuffers(SDL_GPURenderPass *render_pass, uint32_t first_slot, const SDL_GPUBufferBinding *bindings, uint32_t num_bindings);
void SDL_BindGPUIndexBuffer(SDL_GPURenderPass *render_pass, const SDL_GPUBufferBinding *binding, SDL_GPUIndexElementSize index_element_size);
void SDL_DrawGPUIndexedPrimitives(SDL_GPURenderPass *render_pass, uint32_t num_indices, uint32_t num_instances, uint32_t first_index, int32_t vertex_offset, uint32_t first_instance);
void SDL_DrawGPUPrimitives(SDL_GPURenderPass *render_pass, uint32_t num_vertices, uint32_t num_instances, uint32_t first_vertex, uint32_t first_instance);
void SDL_EndGPURenderPass(SDL_GPURenderPass *render_pass);

#endif /* MOCK_SDL3_SDL_H */
