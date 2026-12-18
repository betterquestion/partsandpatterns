import type { UpscalingQuality } from "./types.ts";

export const UPSCALING_QUALITIES: readonly UpscalingQuality[] = [
  "native",
  "quality",
  "balanced",
  "performance",
  "ultra-performance"
] as const;

/**
 * Per-axis internal render scale ratios matching standard DLSS/FSR/XeSS presets:
 * - `native`: 1.0x (100%)
 * - `quality`: 1 / 1.5 (~66.7%)
 * - `balanced`: 1 / 1.7 (~58.8%)
 * - `performance`: 1 / 2.0 (50%)
 * - `ultra-performance`: 1 / 3.0 (~33.3%)
 */
export const UPSCALING_QUALITY_SCALES: Readonly<Record<UpscalingQuality, number>> = {
  native: 1,
  quality: 1 / 1.5,
  balanced: 1 / 1.7,
  performance: 0.5,
  "ultra-performance": 1 / 3
};

export function isUpscalingQuality(value: unknown): value is UpscalingQuality {
  return typeof value === "string" && Object.hasOwn(UPSCALING_QUALITY_SCALES, value);
}

/** Returns the per-axis render scale in `(0, 1]` for a quality preset. */
export function getQualityRenderScale(quality: UpscalingQuality): number {
  return UPSCALING_QUALITY_SCALES[quality] ?? 1;
}

/** Computes the rounded internal render resolution (minimum 1x1) for an output viewport and quality preset. */
export function computeInternalResolution(
  outputWidth: number,
  outputHeight: number,
  quality: UpscalingQuality
): { readonly width: number, readonly height: number, readonly scale: number } {
  const scale = getQualityRenderScale(quality);
  const w = Math.max(1, Math.round(Math.max(1, outputWidth) * scale));
  const h = Math.max(1, Math.round(Math.max(1, outputHeight) * scale));
  return { width: w, height: h, scale };
}
