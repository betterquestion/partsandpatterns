export type { DynamicResolutionOptions } from "./dynamic-resolution.ts";
export {
  Upscaler,
  Upscaling,
  UpscalingFeature,
  type UpscalingFeatureOptions
} from "./feature.ts";
export {
  UpscalingManager,
  type UpscalingManagerOptions
} from "./manager.ts";
export {
  computeInternalResolution,
  getQualityRenderScale,
  isUpscalingQuality,
  UPSCALING_QUALITIES,
  UPSCALING_QUALITY_SCALES
} from "./presets.ts";
export {
  bilinearProvider,
  createDefaultProviders,
  DEFAULT_UPSCALING_PRIORITY,
  dlssProvider,
  fsr1Provider,
  fsrProvider,
  metalfxProvider,
  NATIVE_UPSCALING_PROVIDERS,
  PORTABLE_UPSCALING_PROVIDERS,
  taauProvider,
  UPSCALING_CAPABILITY_NAMES,
  xessProvider
} from "./providers.ts";
export type {
  NativeUpscalingProviderId,
  PortableUpscalingProviderId,
  UpscalingCameraApplyOptions,
  UpscalingCameraTarget,
  UpscalingCapabilitySource,
  UpscalingMethod,
  UpscalingProviderAdapter,
  UpscalingProviderId,
  UpscalingProviderKind,
  UpscalingProviderStatus,
  UpscalingQuality
} from "./types.ts";
