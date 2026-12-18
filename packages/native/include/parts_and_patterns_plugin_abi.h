#ifndef PARTS_AND_PATTERNS_PLUGIN_ABI_H
#define PARTS_AND_PATTERNS_PLUGIN_ABI_H

#include "abi.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * Zero-copy binary command entrypoint for native addons invoked from QuickJS via
 * `__partsAndPatternsHost.addons.invoke(name, op, inBuf, outBuf)`.
 *
 * Returns 0 on success (with `*out_len` set to bytes written into `out_bytes`),
 * or a negative error code on failure.
 */
typedef int (*PartsAndPatternsPluginInvokeFn)(
  void *user_data,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
);

typedef void (*PartsAndPatternsPluginShutdownFn)(void *user_data);

typedef enum PartsAndPatternsPluginStatus {
  PARTS_AND_PATTERNS_PLUGIN_OK = 0,
  PARTS_AND_PATTERNS_PLUGIN_ERR_GENERIC = -1,
  PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_HARDWARE = -10,
  PARTS_AND_PATTERNS_PLUGIN_ERR_MISSING_DEPENDENCY = -11,
  PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_BACKEND = -12,
  PARTS_AND_PATTERNS_PLUGIN_ERR_UNSUPPORTED_OS = -13,
  PARTS_AND_PATTERNS_PLUGIN_ERR_INIT_FAILED = -14
} PartsAndPatternsPluginStatus;

typedef struct PartsAndPatternsRuntimeInfo {
  uint32_t struct_size;
  const char *os;
  const char *arch;
  const char *gpu_backend;
  const char *gpu_device;
  const char *gpu_driver;
  uint32_t shader_formats;
  uint32_t gpu_fp16;
} PartsAndPatternsRuntimeInfo;

typedef struct PartsAndPatternsHostApi {
  uint32_t abi_version;
  void (*log_info)(const char *message);
  void (*log_error)(const char *message);
  int (*register_capability)(PartsAndPatternsCapabilityId cap_id, void *vtable);
  int (*register_js_addon)(
    const char *name,
    PartsAndPatternsPluginInvokeFn invoke,
    PartsAndPatternsPluginShutdownFn shutdown,
    void *user_data
  );
  /** Populates host OS, architecture, and GPU runtime metadata. */
  void (*get_runtime_info)(PartsAndPatternsRuntimeInfo *out);
  /**
   * Registers or updates a named runtime capability and availability diagnostic
   * (e.g. "upscaling.dlss", supported=false, reason="unsupported-gpu").
   * Diagnostic entries are copied by value and retained even if an optional
   * plugin declines initialization.
   */
  int (*report_capability)(
    const char *name,
    int supported,
    const char *reason,
    const char *detail
  );
} PartsAndPatternsHostApi;

typedef int (*PartsAndPatternsPluginInitFn)(const PartsAndPatternsHostApi *api);

#define PARTS_AND_PATTERNS_PLUGIN_INIT_SYMBOL "parts_and_patterns_plugin_init_v1"

#define PARTS_AND_PATTERNS_RECONSTRUCTION_ABI_VERSION 1

typedef enum PartsAndPatternsGpuBackend {
  PARTS_AND_PATTERNS_GPU_BACKEND_UNKNOWN = 0,
  PARTS_AND_PATTERNS_GPU_BACKEND_VULKAN = 1,
  PARTS_AND_PATTERNS_GPU_BACKEND_D3D12 = 2,
  PARTS_AND_PATTERNS_GPU_BACKEND_METAL = 3
} PartsAndPatternsGpuBackend;

typedef enum PartsAndPatternsReconstructionFlags {
  PARTS_AND_PATTERNS_RECON_FLAG_RESET = 1u << 0,
  PARTS_AND_PATTERNS_RECON_FLAG_HAS_MOTION = 1u << 1,
  PARTS_AND_PATTERNS_RECON_FLAG_HAS_REACTIVE = 1u << 2,
  PARTS_AND_PATTERNS_RECON_FLAG_IS_OVERLAY = 1u << 3,
  PARTS_AND_PATTERNS_RECON_FLAG_LINEAR_OUTPUT = 1u << 4,
  PARTS_AND_PATTERNS_RECON_FLAG_CAMERA_STATIC = 1u << 5
} PartsAndPatternsReconstructionFlags;

typedef struct PartsAndPatternsGpuDeviceInfo {
  uint32_t struct_size;
  PartsAndPatternsGpuBackend backend;
  const char *driver_name;
  const char *device_name;
  const char *driver_info;
  uint32_t shader_formats;
  void *sdl_device;
  void *native_instance;
  void *native_physical_device;
  void *native_device;
  void *native_queue;
  uint32_t native_queue_family;
  void (*native_get_instance_proc_addr)(void);
  void (*native_get_device_proc_addr)(void);
} PartsAndPatternsGpuDeviceInfo;

typedef struct PartsAndPatternsGpuTextureHandle {
  void *sdl_texture;
  uint64_t native_handle;
  uint64_t native_view;
  uint32_t width;
  uint32_t height;
  uint32_t sdl_format;
  uint32_t native_format;
} PartsAndPatternsGpuTextureHandle;

typedef struct PartsAndPatternsReconstructionFrame {
  uint32_t struct_size;
  uint32_t camera_id;
  uint32_t target_id;
  uint32_t render_width;
  uint32_t render_height;
  uint32_t output_width;
  uint32_t output_height;
  uint32_t flags;
  float jitter_px[2];
  float jitter_ndc[2];
  float exposure;
  float sharpness;
  float history_weight;
  float elapsed_time;
  float view_proj[16];
  float prev_view_proj[16];
  float reproject[16];
  void *sdl_command_buffer;
  void *native_command_buffer;
  PartsAndPatternsGpuTextureHandle color;
  PartsAndPatternsGpuTextureHandle depth;
  PartsAndPatternsGpuTextureHandle motion;
  PartsAndPatternsGpuTextureHandle reactive;
  PartsAndPatternsGpuTextureHandle output;
} PartsAndPatternsReconstructionFrame;

/**
 * Capability vtable registered under PARTS_AND_PATTERNS_CAP_RECONSTRUCTION.
 * `reconstruct` returns 0 when it writes linear HDR scene color into
 * `frame->output`, or non-zero to fall back to the built-in path.
 */
typedef struct PartsAndPatternsReconstructionVtable {
  uint32_t struct_size;
  uint32_t abi_version;
  void *user_data;
  int (*init)(void *user_data, const PartsAndPatternsGpuDeviceInfo *device);
  int (*reconstruct)(void *user_data, const PartsAndPatternsReconstructionFrame *frame);
  void (*reset_camera)(void *user_data, uint32_t camera_id, uint32_t target_id);
  void (*shutdown)(void *user_data);
} PartsAndPatternsReconstructionVtable;

#ifdef __cplusplus
}
#endif

#endif /* PARTS_AND_PATTERNS_PLUGIN_ABI_H */
