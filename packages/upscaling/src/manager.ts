import { Capabilities } from "partsandpatterns/platform";
import { isUpscalingQuality } from "./presets.ts";
import { createDefaultProviders, DEFAULT_UPSCALING_PRIORITY } from "./providers.ts";
import type {
  UpscalingCapabilitySource,
  UpscalingMethod,
  UpscalingProviderAdapter,
  UpscalingProviderId,
  UpscalingProviderStatus,
  UpscalingQuality
} from "./types.ts";

export interface UpscalingManagerOptions {
  readonly method?: UpscalingMethod,
  readonly quality?: UpscalingQuality,
  readonly priority?: readonly UpscalingProviderId[],
  readonly capabilities?: UpscalingCapabilitySource,
  readonly providers?: readonly UpscalingProviderAdapter[]
}

/**
 * Runtime controller for upscaling provider detection, automatic hardware-aware
 * selection, quality presets, and availability diagnostics.
 */
export class UpscalingManager {
  private readonly capabilities: UpscalingCapabilitySource;
  private readonly providers = new Map<UpscalingProviderId, UpscalingProviderAdapter>();
  private readonly statuses = new Map<UpscalingProviderId, UpscalingProviderStatus>();
  private readonly priority: UpscalingProviderId[];
  private preferredMethod: UpscalingMethod;
  private defaultQuality: UpscalingQuality;
  private activeId: UpscalingProviderId = "bilinear";

  constructor(options: UpscalingManagerOptions = {}) {
    this.capabilities = options.capabilities ?? Capabilities;
    this.priority = [...(options.priority ?? DEFAULT_UPSCALING_PRIORITY)];
    this.preferredMethod = options.method ?? "auto";
    this.defaultQuality = options.quality ?? "quality";

    for(const provider of createDefaultProviders()) {
      this.providers.set(provider.id, provider);
    }
    if(options.providers) {
      for(const provider of options.providers) {
        this.providers.set(provider.id, provider);
        if(!this.priority.includes(provider.id)) {
          this.priority.push(provider.id);
        }
      }
    }

    this.refresh();
  }

  /** Re-evaluates runtime capabilities and updates the active provider selection. */
  refresh(): void {
    this.statuses.clear();
    for(const [id, adapter] of this.providers) {
      this.statuses.set(id, adapter.detect(this.capabilities));
    }
    const next = this.resolveProvider(this.preferredMethod);
    this.switchActive(next.id);
  }

  /** Registers or overrides a provider adapter at runtime and refreshes availability. */
  registerProvider(adapter: UpscalingProviderAdapter): void {
    this.providers.set(adapter.id, adapter);
    if(!this.priority.includes(adapter.id)) {
      this.priority.push(adapter.id);
    }
    this.refresh();
  }

  /** Lists currently available upscaling providers in priority order. */
  available(): UpscalingProviderId[] {
    const out: UpscalingProviderId[] = [];
    for(const id of this.priority) {
      if(this.statuses.get(id)?.available) {
        out.push(id);
      }
    }
    for(const [id, status] of this.statuses) {
      if(status.available && !out.includes(id)) {
        out.push(id);
      }
    }
    return out;
  }

  /** Returns the currently active resolved provider ID. */
  active(): UpscalingProviderId {
    return this.activeId;
  }

  /** Returns the configured global selection (`"auto"` or a specific provider ID). */
  method(): UpscalingMethod {
    return this.preferredMethod;
  }

  /**
   * Selects `"auto"` or a specific available provider.
   * Throws an actionable error if an unavailable or unknown provider is requested.
   */
  set(method: UpscalingMethod): UpscalingProviderId {
    if(method === "auto") {
      this.preferredMethod = "auto";
      const next = this.resolveProvider("auto");
      this.switchActive(next.id);
      return this.activeId;
    }
    const status = this.statuses.get(method);
    if(!status) {
      throw new Error(`Unknown upscaling provider "${String(method)}".`);
    }
    if(!status.available) {
      const avail = this.available().join(", ");
      const reason = status.reason ? ` (${status.reason})` : "";
      const detail = status.detail ? `: ${status.detail}` : "";
      throw new Error(
        `Upscaling provider "${method}" is not available${reason}${detail}. Available providers: ${avail}`
      );
    }
    this.preferredMethod = method;
    this.switchActive(method);
    return this.activeId;
  }

  /**
   * Attempts to select `"auto"` or a specific provider without throwing.
   * Returns `true` if applied, or `false` if the requested provider is unavailable.
   */
  trySet(method: UpscalingMethod): boolean {
    if(method !== "auto" && !this.statuses.get(method)?.available) {
      return false;
    }
    this.set(method);
    return true;
  }

  /** Returns the global default quality preset. */
  quality(): UpscalingQuality {
    return this.defaultQuality;
  }

  /** Updates the global default quality preset. */
  setQuality(quality: UpscalingQuality): void {
    if(!isUpscalingQuality(quality)) {
      throw new Error(`Unknown upscaling quality preset "${String(quality)}".`);
    }
    this.defaultQuality = quality;
  }

  /** Returns availability diagnostics for a single provider. */
  inspect(provider: UpscalingProviderId): UpscalingProviderStatus {
    const status = this.statuses.get(provider);
    if(status) return status;
    return {
      id: provider,
      label: provider,
      vendor: "Unknown",
      kind: "spatial",
      portable: false,
      implemented: false,
      supported: false,
      available: false,
      reason: "unknown-provider"
    };
  }

  /** Returns availability diagnostics for all known providers in priority order. */
  inspectAll(): UpscalingProviderStatus[] {
    const out: UpscalingProviderStatus[] = [];
    for(const id of this.priority) {
      const status = this.statuses.get(id);
      if(status) out.push(status);
    }
    for(const [id, status] of this.statuses) {
      if(!this.priority.includes(id)) {
        out.push(status);
      }
    }
    return out;
  }

  /**
   * Resolves a requested method to an available provider adapter, falling back
   * gracefully to the highest-priority available provider when unavailable.
   */
  resolveProvider(requested: UpscalingMethod = this.preferredMethod): UpscalingProviderAdapter {
    if(requested !== "auto") {
      const direct = this.providers.get(requested);
      if(direct && this.statuses.get(requested)?.available) {
        return direct;
      }
    }
    if(requested === "auto" && this.preferredMethod !== "auto") {
      const preferred = this.providers.get(this.preferredMethod);
      if(preferred && this.statuses.get(this.preferredMethod)?.available) {
        return preferred;
      }
    }
    for(const id of this.priority) {
      if(this.statuses.get(id)?.available) {
        const adapter = this.providers.get(id);
        if(adapter) return adapter;
      }
    }
    return this.providers.get("bilinear")!;
  }

  private switchActive(nextId: UpscalingProviderId): void {
    if(this.activeId === nextId) return;
    const prev = this.providers.get(this.activeId);
    const next = this.providers.get(nextId);
    prev?.deactivate?.();
    this.activeId = nextId;
    next?.activate?.();
  }
}
