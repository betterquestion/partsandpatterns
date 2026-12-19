export interface DynamicResolutionOptions {
  /** Desired frames per second. Defaults to 60. */
  readonly targetFps?: number,
  /** Lower and upper linear scale limits, inclusive. Defaults to 0.5 and 1. */
  readonly minScale?: number,
  readonly maxScale?: number
}

export class DynamicResolutionController {
  private count = 0;
  private total = 0;
  private fastest = Infinity;
  private slowest = 0;
  private scale: number;

  constructor(
    readonly preset: number,
    readonly targetFps: number,
    readonly minScale: number,
    readonly maxScale: number
  ) {
    this.scale = Math.min(maxScale, Math.max(minScale, preset));
  }

  update(delta: number) {
    if(delta <= 0 || !Number.isFinite(delta)) return this.scale;
    this.total += delta;
    this.fastest = Math.min(this.fastest, delta);
    this.slowest = Math.max(this.slowest, delta);
    if(++this.count < 12) return this.scale;

    // Trim both extremes so a single stall or unusually fast frame cannot steer the window.
    const average = (this.total - this.fastest - this.slowest) / (this.count - 2);
    this.count = 0;
    this.total = 0;
    this.fastest = Infinity;
    this.slowest = 0;

    const load = average * this.targetFps;
    if(load > 1.05) this.scale = Math.max(this.minScale, this.scale - 0.05);
    else if(load < 0.9) this.scale = Math.min(this.maxScale, this.scale + 0.05);
    return this.scale;
  }
}

export function resolveController(
  current: DynamicResolutionController | undefined,
  preset: number,
  { targetFps = 60, minScale = 0.5, maxScale = 1 }: DynamicResolutionOptions
) {
  if(current && current.preset === preset && current.targetFps === targetFps &&
    current.minScale === minScale && current.maxScale === maxScale) return current;
  if(!Number.isFinite(targetFps) || targetFps <= 0 || !(0 < minScale && minScale <= maxScale && maxScale <= 1)) {
    throw new RangeError("Dynamic resolution requires finite targetFps > 0 and 0 < minScale <= maxScale <= 1");
  }
  return new DynamicResolutionController(preset, targetFps, minScale, maxScale);
}
