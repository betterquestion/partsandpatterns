import type { Entity, World } from "partsandpatterns/ecs";
import { TAA } from "partsandpatterns/render";
import { getQualityRenderScale } from "./presets.ts";
import type {
  NativeUpscalingProviderId,
  PortableUpscalingProviderId,
  UpscalingCameraApplyOptions,
  UpscalingCameraTarget,
  UpscalingCapabilitySource,
  UpscalingProviderAdapter,
  UpscalingProviderId,
  UpscalingProviderStatus
} from "./types.ts";

/** Default provider priority when `method` is `"auto"`. */
export const DEFAULT_UPSCALING_PRIORITY: readonly UpscalingProviderId[] = [
  "dlss",
  "metalfx",
  "xess",
  "fsr",
  "taau",
  "fsr1",
  "bilinear"
] as const;

export const NATIVE_UPSCALING_PROVIDERS: readonly NativeUpscalingProviderId[] = [
  "dlss",
  "fsr",
  "xess",
  "metalfx"
] as const;

export const PORTABLE_UPSCALING_PROVIDERS: readonly PortableUpscalingProviderId[] = [
  "taau",
  "fsr1",
  "bilinear"
] as const;

export const UPSCALING_CAPABILITY_NAMES: Readonly<Record<NativeUpscalingProviderId, string>> = {
  dlss: "upscaling.dlss",
  fsr: "upscaling.fsr",
  xess: "upscaling.xess",
  metalfx: "upscaling.metalfx"
};

function applyTemporalCamera(
  world: World,
  entity: Entity,
  camera: UpscalingCameraTarget,
  options: UpscalingCameraApplyOptions
): void {
  camera.renderScale = options.renderScale;
  camera.upscaling = "bilinear";
  const existing = world.get(entity, TAA);
  if(existing) {
    existing.jitterScale = options.jitterScale;
    existing.sequenceLength = options.sequenceLength;
    existing.historyWeight = options.historyWeight;
    existing.sharpness = options.sharpness;
    existing.reset = options.reset;
  } else {
    world.add(entity, TAA({
      jitterScale: options.jitterScale,
      sequenceLength: options.sequenceLength,
      historyWeight: options.historyWeight,
      sharpness: options.sharpness,
      reset: options.reset
    }));
    options.managedTaaEntities.add(entity);
  }
}

function applySpatialCamera(
  world: World,
  entity: Entity,
  camera: UpscalingCameraTarget,
  mode: "bilinear" | "fsr1",
  options: UpscalingCameraApplyOptions
): void {
  camera.renderScale = options.renderScale;
  camera.upscaling = mode;
  if(options.managedTaaEntities.has(entity)) {
    if(world.has(entity, TAA)) {
      world.remove(entity, TAA);
    }
    options.managedTaaEntities.delete(entity);
  }
}

interface ReservedNativeProviderSpec {
  readonly id: NativeUpscalingProviderId,
  readonly label: string,
  readonly vendor: string,
  readonly fallbackDetail: string,
  readonly checkEnvironment: (capabilities: UpscalingCapabilitySource) => { readonly reason: string, readonly detail: string } | null
}

function createReservedNativeProvider(spec: ReservedNativeProviderSpec): UpscalingProviderAdapter {
  const capabilityName = UPSCALING_CAPABILITY_NAMES[spec.id];
  return {
    id: spec.id,
    label: spec.label,
    vendor: spec.vendor,
    kind: "temporal",
    portable: false,
    capabilityName,
    detect(capabilities): UpscalingProviderStatus {
      const report = capabilities.inspect(capabilityName);
      if(report.supported) {
        return {
          id: spec.id,
          label: spec.label,
          vendor: spec.vendor,
          kind: "temporal",
          portable: false,
          implemented: true,
          supported: true,
          available: true,
          capabilityName,
          ...(report.detail !== undefined ? { detail: report.detail } : {})
        };
      }
      if(report.reason && report.reason !== "not-registered") {
        return {
          id: spec.id,
          label: spec.label,
          vendor: spec.vendor,
          kind: "temporal",
          portable: false,
          implemented: true,
          supported: false,
          available: false,
          capabilityName,
          reason: report.reason,
          ...(report.detail !== undefined ? { detail: report.detail } : {})
        };
      }
      const envCheck = spec.checkEnvironment(capabilities);
      if(envCheck) {
        return {
          id: spec.id,
          label: spec.label,
          vendor: spec.vendor,
          kind: "temporal",
          portable: false,
          implemented: false,
          supported: false,
          available: false,
          capabilityName,
          reason: envCheck.reason,
          detail: envCheck.detail
        };
      }
      return {
        id: spec.id,
        label: spec.label,
        vendor: spec.vendor,
        kind: "temporal",
        portable: false,
        implemented: false,
        supported: false,
        available: false,
        capabilityName,
        reason: "not-implemented",
        detail: spec.fallbackDetail
      };
    },
    resolveRenderScale: getQualityRenderScale,
    applyCamera: applyTemporalCamera
  };
}

/** Reserved NVIDIA DLSS Super Resolution provider (activates automatically if a native plugin registers `upscaling.dlss`). */
export const dlssProvider: UpscalingProviderAdapter = createReservedNativeProvider({
  id: "dlss",
  label: "NVIDIA DLSS Super Resolution",
  vendor: "NVIDIA",
  fallbackDetail: "NVIDIA DLSS native provider is reserved for future implementation.",
  checkEnvironment(capabilities) {
    const rt = capabilities.runtime();
    if(rt.os === "macos") {
      return { reason: "unsupported-os", detail: "NVIDIA DLSS is not supported on macOS." };
    }
    if(rt.gpuDevice && !/nvidia|rtx|geforce|quadro|tesla/i.test(rt.gpuDevice)) {
      return {
        reason: "unsupported-gpu",
        detail: `NVIDIA DLSS requires a supported NVIDIA RTX GPU (detected: ${rt.gpuDevice}).`
      };
    }
    return null;
  }
});

/** Reserved AMD FidelityFX FSR 2/3 temporal provider (activates automatically if a native plugin registers `upscaling.fsr`). */
export const fsrProvider: UpscalingProviderAdapter = createReservedNativeProvider({
  id: "fsr",
  label: "AMD FidelityFX Super Resolution",
  vendor: "AMD",
  fallbackDetail: "AMD FidelityFX FSR 2/3 native provider is reserved for future implementation; use built-in 'taau' or 'fsr1'.",
  checkEnvironment() {
    return null;
  }
});

/** Reserved Intel XeSS provider (activates automatically if a native plugin registers `upscaling.xess`). */
export const xessProvider: UpscalingProviderAdapter = createReservedNativeProvider({
  id: "xess",
  label: "Intel XeSS",
  vendor: "Intel",
  fallbackDetail: "Intel XeSS native provider is reserved for future implementation.",
  checkEnvironment(capabilities) {
    const rt = capabilities.runtime();
    if(rt.os === "macos") {
      return { reason: "unsupported-os", detail: "Intel XeSS is not supported on macOS." };
    }
    return null;
  }
});

/** Reserved Apple MetalFX provider (activates automatically if a native plugin registers `upscaling.metalfx`). */
export const metalfxProvider: UpscalingProviderAdapter = createReservedNativeProvider({
  id: "metalfx",
  label: "Apple MetalFX",
  vendor: "Apple",
  fallbackDetail: "Apple MetalFX native provider is reserved for future implementation.",
  checkEnvironment(capabilities) {
    const rt = capabilities.runtime();
    if(rt.os !== "unknown" && rt.os !== "macos") {
      return {
        reason: "unsupported-os",
        detail: `Apple MetalFX requires macOS (detected: ${rt.os}).`
      };
    }
    if(rt.gpuBackend !== "unknown" && rt.gpuBackend !== "metal") {
      return {
        reason: "unsupported-backend",
        detail: `Apple MetalFX requires the Metal backend (detected: ${rt.gpuBackend}).`
      };
    }
    return null;
  }
});

/** Built-in portable WGSL temporal upscaling provider (TAAU). */
export const taauProvider: UpscalingProviderAdapter = {
  id: "taau",
  label: "Portable WGSL TAAU",
  vendor: "Parts & Patterns",
  kind: "temporal",
  portable: true,
  detect(capabilities): UpscalingProviderStatus {
    const rt = capabilities.runtime();
    return {
      id: "taau",
      label: "Portable WGSL TAAU",
      vendor: "Parts & Patterns",
      kind: "temporal",
      portable: true,
      implemented: true,
      supported: true,
      available: true,
      detail: rt.fp16
        ? "Built-in WGSL temporal upscaling (FP16-accelerated)"
        : "Built-in WGSL temporal upscaling (FP32)"
    };
  },
  resolveRenderScale: getQualityRenderScale,
  applyCamera: applyTemporalCamera
};

/** Built-in portable WGSL AMD FSR 1 spatial upscaling provider (EASU + RCAS). */
export const fsr1Provider: UpscalingProviderAdapter = {
  id: "fsr1",
  label: "AMD FSR 1 (WGSL Spatial)",
  vendor: "AMD",
  kind: "spatial",
  portable: true,
  detect(capabilities): UpscalingProviderStatus {
    const rt = capabilities.runtime();
    return {
      id: "fsr1",
      label: "AMD FSR 1 (WGSL Spatial)",
      vendor: "AMD",
      kind: "spatial",
      portable: true,
      implemented: true,
      supported: true,
      available: true,
      detail: rt.fp16
        ? "Built-in WGSL EASU + RCAS spatial upscaling (FP16-accelerated)"
        : "Built-in WGSL EASU + RCAS spatial upscaling (FP32)"
    };
  },
  resolveRenderScale: getQualityRenderScale,
  applyCamera(world, entity, camera, options) {
    applySpatialCamera(world, entity, camera, "fsr1", options);
  }
};

/** Built-in portable WGSL bilinear spatial fallback provider. */
export const bilinearProvider: UpscalingProviderAdapter = {
  id: "bilinear",
  label: "Portable Bilinear",
  vendor: "Parts & Patterns",
  kind: "spatial",
  portable: true,
  detect(): UpscalingProviderStatus {
    return {
      id: "bilinear",
      label: "Portable Bilinear",
      vendor: "Parts & Patterns",
      kind: "spatial",
      portable: true,
      implemented: true,
      supported: true,
      available: true,
      detail: "Built-in WGSL bilinear spatial fallback"
    };
  },
  resolveRenderScale: getQualityRenderScale,
  applyCamera(world, entity, camera, options) {
    applySpatialCamera(world, entity, camera, "bilinear", options);
  }
};

export function createDefaultProviders(): UpscalingProviderAdapter[] {
  return [
    dlssProvider,
    metalfxProvider,
    xessProvider,
    fsrProvider,
    taauProvider,
    fsr1Provider,
    bilinearProvider
  ];
}
