import type { Entity, World } from "partsandpatterns/ecs";
import type { CapabilityStatus, RuntimeCapabilityInfo } from "partsandpatterns/platform";

/** Reserved native vendor SDK upscaling providers. */
export type NativeUpscalingProviderId = "dlss" | "fsr" | "xess" | "metalfx";

/** Built-in portable WGSL upscaling providers available on all GPU backends. */
export type PortableUpscalingProviderId = "taau" | "fsr1" | "bilinear";

/** All upscaling provider identifiers supported or reserved by `@partsandpatterns/upscaling`. */
export type UpscalingProviderId = NativeUpscalingProviderId | PortableUpscalingProviderId;

/** Selection mode passed to `Upscaling.set()` or `Upscaler({ method })`. */
export type UpscalingMethod = "auto" | UpscalingProviderId;

/** Standard quality presets shared across upscaling providers. */
export type UpscalingQuality =
  | "native"
  | "quality"
  | "balanced"
  | "performance"
  | "ultra-performance";

export type UpscalingProviderKind = "temporal" | "spatial";

/** Runtime diagnostic status for a single upscaling provider. */
export interface UpscalingProviderStatus {
  readonly id: UpscalingProviderId,
  readonly label: string,
  readonly vendor: string,
  readonly kind: UpscalingProviderKind,
  readonly portable: boolean,
  /** True when an implementation is present in this build/runtime (portable or loaded native plugin). */
  readonly implemented: boolean,
  /** True when the current hardware/OS/backend satisfies the provider's requirements. */
  readonly supported: boolean,
  /** True when the provider can be selected and executed right now. */
  readonly available: boolean,
  readonly capabilityName?: string,
  readonly reason?: string,
  readonly detail?: string
}

/** Subset of `Capabilities` queried during runtime provider detection. */
export interface UpscalingCapabilitySource {
  has(name: string): boolean,
  inspect(name: string): CapabilityStatus,
  runtime(): RuntimeCapabilityInfo
}

export interface UpscalingCameraApplyOptions {
  readonly quality: UpscalingQuality,
  readonly renderScale: number,
  readonly sharpness: number,
  readonly historyWeight: number,
  readonly jitterScale: number,
  readonly sequenceLength: number,
  readonly reset: number,
  readonly managedTaaEntities: Set<Entity>
}

export interface UpscalingCameraTarget {
  renderScale: number,
  upscaling: "bilinear" | "fsr1"
}

/**
 * Provider adapter contract used by both built-in portable WGSL providers and
 * future native vendor SDK providers (`dlss`, `fsr`, `xess`, `metalfx`).
 */
export interface UpscalingProviderAdapter {
  readonly id: UpscalingProviderId,
  readonly label: string,
  readonly vendor: string,
  readonly kind: UpscalingProviderKind,
  readonly portable: boolean,
  readonly capabilityName?: string,
  detect(capabilities: UpscalingCapabilitySource): UpscalingProviderStatus,
  resolveRenderScale(quality: UpscalingQuality): number,
  applyCamera(
    world: World,
    entity: Entity,
    camera: UpscalingCameraTarget,
    options: UpscalingCameraApplyOptions
  ): void,
  activate?(): void,
  deactivate?(): void
}
