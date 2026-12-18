import { defineResource } from "../ecs/index.ts";
import {
  encodeUtf8,
  getNativeHostGlobal,
  MemoryFilesystem,
  NativeHostFilesystem,
  type NativeHostHttpBinding,
  type NativeHostHttpRequestInit,
  type PlatformFilesystem
} from "./fs.ts";
import {
  ABI_VERSION,
  AppLifecyclePhase,
  CursorMode,
  type AppLifecyclePhaseValue,
  type CursorModeValue
} from "./generated/abi.ts";
import { createHttpBridge, MockHttp, type HttpBridge, type HttpCompletion, type HttpRequestOptions, type PlatformHttp } from "./http.ts";

export interface PlatformApplication {
  phase: AppLifecyclePhaseValue,
  quitRequested: boolean,
  requestQuit(): void
}

export interface PlatformWindowing {
  width: number,
  height: number,
  focused: boolean,
  cursorMode: CursorModeValue,
  setCursorMode(mode: CursorModeValue): void
}

export interface PlatformPresentation {
  pixelWidth: number,
  pixelHeight: number,
  logicalWidth: number,
  logicalHeight: number,
  dpiScale: number
}

export type PlatformInputEvent =
  | {
    readonly kind: "lifecycle",
    readonly abiKind?: number,
    readonly phase: AppLifecyclePhaseValue
  }
  | {
    readonly kind: "windowResized",
    readonly abiKind?: number,
    readonly width: number,
    readonly height: number,
    readonly pixelWidth: number,
    readonly pixelHeight: number,
    readonly dpiScale: number
  }
  | {
    readonly kind: "windowFocus",
    readonly abiKind?: number,
    readonly focused: boolean
  }
  | {
    readonly kind: "windowCloseRequested",
    readonly abiKind?: number
  }
  | {
    readonly kind: "keyDown" | "keyUp",
    readonly abiKind?: number,
    readonly scanCode: string,
    readonly keyCode: string,
    readonly modifiers?: number,
    readonly repeat?: boolean
  }
  | {
    readonly kind: "mouseMove",
    readonly abiKind?: number,
    readonly x: number,
    readonly y: number,
    readonly deltaX: number,
    readonly deltaY: number
  }
  | {
    readonly kind: "mouseButtonDown" | "mouseButtonUp",
    readonly abiKind?: number,
    readonly button: "left" | "right" | "middle" | "x1" | "x2"
  }
  | {
    readonly kind: "mouseWheel",
    readonly abiKind?: number,
    readonly deltaX: number,
    readonly deltaY: number
  }
  | {
    readonly kind: "gamepadConnected",
    readonly abiKind?: number,
    readonly gamepadId: number,
    readonly name: string
  }
  | {
    readonly kind: "gamepadDisconnected",
    readonly abiKind?: number,
    readonly gamepadId: number
  }
  | {
    readonly kind: "gamepadButtonDown" | "gamepadButtonUp",
    readonly abiKind?: number,
    readonly gamepadId: number,
    readonly button: string
  }
  | {
    readonly kind: "gamepadAxis",
    readonly abiKind?: number,
    readonly gamepadId: number,
    readonly axis: string,
    readonly value: number
  }
  | {
    readonly kind: "textInput",
    readonly abiKind?: number,
    readonly text: string
  }
  | {
    readonly kind: "textComposition",
    readonly abiKind?: number,
    readonly text: string,
    readonly cursor: number
  }
  | {
    readonly kind: "touchDown" | "touchMove" | "touchUp",
    readonly abiKind?: number,
    readonly fingerId: number,
    readonly x: number,
    readonly y: number
  };

export class PlatformInputQueue {
  private readonly queue: PlatformInputEvent[] = [];

  push(event: PlatformInputEvent): void {
    this.queue.push(event);
  }

  drain(): PlatformInputEvent[] {
    if(this.queue.length === 0) return [];
    return this.queue.splice(0, this.queue.length);
  }

  get length(): number {
    return this.queue.length;
  }
}

export interface Platform {
  readonly application: PlatformApplication,
  readonly windowing: PlatformWindowing,
  readonly presentation: PlatformPresentation,
  readonly fs: PlatformFilesystem,
  readonly http: PlatformHttp,
  readonly httpBridge: HttpBridge,
  readonly input: PlatformInputQueue,
  rumbleGamepad?(gamepadId: number, lowFrequency: number, highFrequency: number, durationMs: number): boolean,
  setTextInputEnabled?(enabled: boolean): boolean,
  getClipboardText?(): string,
  setClipboardText?(text: string): boolean
}

export interface HeadlessPlatformOptions {
  readonly fs?: PlatformFilesystem,
  readonly http?: PlatformHttp,
  readonly width?: number,
  readonly height?: number,
  readonly pixelWidth?: number,
  readonly pixelHeight?: number,
  readonly dpiScale?: number
}

export function createHeadlessPlatform(options: HeadlessPlatformOptions = {}): Platform {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const dpiScale = options.dpiScale && options.dpiScale > 0 ? options.dpiScale : 1;
  const pixelWidth = options.pixelWidth && options.pixelWidth > 0 ? options.pixelWidth : Math.round(width * dpiScale);
  const pixelHeight = options.pixelHeight && options.pixelHeight > 0 ? options.pixelHeight : Math.round(height * dpiScale);
  const fs = options.fs ?? new MemoryFilesystem();
  const http = options.http ?? new MockHttp();
  const httpBridge = createHttpBridge(http);

  const application: PlatformApplication = {
    phase: AppLifecyclePhase.Active,
    quitRequested: false,
    requestQuit() {
      this.quitRequested = true;
    }
  };

  const windowing: PlatformWindowing = {
    width,
    height,
    focused: true,
    cursorMode: CursorMode.Visible,
    setCursorMode(mode: CursorModeValue) {
      this.cursorMode = mode;
    }
  };

  const presentation: PlatformPresentation = {
    pixelWidth,
    pixelHeight,
    logicalWidth: width,
    logicalHeight: height,
    dpiScale
  };

  let clipboardText = "";

  return {
    application,
    windowing,
    presentation,
    fs,
    http,
    httpBridge,
    input: new PlatformInputQueue(),
    rumbleGamepad() {
      return false;
    },
    setTextInputEnabled() {
      return false;
    },
    getClipboardText() {
      return clipboardText;
    },
    setClipboardText(text: string) {
      clipboardText = text;
      return true;
    }
  };
}

class NativeHostHttp implements PlatformHttp {
  private readonly binding: NativeHostHttpBinding;

  constructor(binding: NativeHostHttpBinding) {
    this.binding = binding;
  }

  request(options: HttpRequestOptions): number {
    const method = options.method ?? "GET";
    const init: NativeHostHttpRequestInit = {
      headers: options.headers,
      body: typeof options.body === "string" ? encodeUtf8(options.body) : options.body,
      timeoutMs: options.timeoutMs,
      connectTimeoutMs: options.connectTimeoutMs,
      maxResponseBytes: options.maxResponseBytes
    };
    const hasInit =
      init.headers !== undefined ||
      init.body !== undefined ||
      init.timeoutMs !== undefined ||
      init.connectTimeoutMs !== undefined ||
      init.maxResponseBytes !== undefined;
    return hasInit
      ? this.binding.request(method, options.url, init)
      : this.binding.request(method, options.url);
  }

  poll(): readonly HttpCompletion[] {
    const raw = this.binding.poll();
    const out: HttpCompletion[] = [];
    for(let i = 0; i < raw.length; i++) {
      const item = raw[i]!;
      if(item.error !== undefined) {
        out.push({ requestId: item.requestId, error: new Error(item.error) });
      } else if(item.status !== undefined || item.body !== undefined) {
        out.push({
          requestId: item.requestId,
          response: {
            status: item.status ?? 200,
            statusText: item.statusText ?? "",
            headers: item.headers ? { ...item.headers } : {},
            body: item.body ?? new Uint8Array(0)
          }
        });
      } else {
        out.push({ requestId: item.requestId });
      }
    }
    return out;
  }

  cancel(requestId: number): void {
    this.binding.cancel(requestId);
  }
}

/** Creates a Platform wired to `globalThis.__partsAndPatternsHost` when running inside the quickjs-ng native host, or headless otherwise. */
export function createRuntimePlatform(fallbackOptions?: HeadlessPlatformOptions): Platform {
  const native = getNativeHostGlobal();
  if(native) {
    if(native.abiVersion !== ABI_VERSION) {
      throw new Error(
        `Native host ABI version mismatch: expected ${ABI_VERSION}, got ${String(native.abiVersion)}`
      );
    }

    const metrics = native.getWindowMetrics?.();
    const winSize = native.getWindowSize?.();
    const logicalWidth =
      metrics && metrics.logicalWidth > 0
        ? metrics.logicalWidth
        : winSize && winSize.width > 0
          ? winSize.width
          : fallbackOptions?.width;
    const logicalHeight =
      metrics && metrics.logicalHeight > 0
        ? metrics.logicalHeight
        : winSize && winSize.height > 0
          ? winSize.height
          : fallbackOptions?.height;
    const dpiScale =
      metrics && metrics.dpiScale > 0
        ? metrics.dpiScale
        : fallbackOptions?.dpiScale;
    const pixelWidth =
      metrics && metrics.pixelWidth > 0
        ? metrics.pixelWidth
        : fallbackOptions?.pixelWidth;
    const pixelHeight =
      metrics && metrics.pixelHeight > 0
        ? metrics.pixelHeight
        : fallbackOptions?.pixelHeight;

    const plat = createHeadlessPlatform({
      ...fallbackOptions,
      width: logicalWidth,
      height: logicalHeight,
      pixelWidth,
      pixelHeight,
      dpiScale,
      fs: new NativeHostFilesystem(native.fs),
      http: native.http ? new NativeHostHttp(native.http) : fallbackOptions?.http
    });

    if(native.getCursorMode) {
      plat.windowing.cursorMode = native.getCursorMode();
    }
    const baseSetCursorMode = plat.windowing.setCursorMode.bind(plat.windowing);
    plat.windowing.setCursorMode = (mode: CursorModeValue) => {
      baseSetCursorMode(mode);
      native.setCursorMode?.(mode);
    };

    const baseQuit = plat.application.requestQuit.bind(plat.application);
    plat.application.requestQuit = () => {
      baseQuit();
      native.requestQuit?.();
    };

    plat.rumbleGamepad = (gamepadId: number, lowFrequency: number, highFrequency: number, durationMs: number) => {
      return native.rumbleGamepad ? native.rumbleGamepad(gamepadId, lowFrequency, highFrequency, durationMs) : false;
    };
    plat.setTextInputEnabled = (enabled: boolean) => {
      return native.setTextInputEnabled ? native.setTextInputEnabled(enabled) : false;
    };
    plat.getClipboardText = () => {
      return native.getClipboardText ? native.getClipboardText() : "";
    };
    plat.setClipboardText = (text: string) => {
      return native.setClipboardText ? native.setClipboardText(text) : false;
    };

    return plat;
  }
  return createHeadlessPlatform(fallbackOptions);
}

export const PlatformResource = defineResource<Platform, Platform>("Platform", () => createRuntimePlatform());
export type PlatformResource = Platform;

export interface CapabilityStatus {
  readonly supported: boolean,
  readonly reason?: string,
  readonly detail?: string
}

export interface NamedCapabilityStatus extends CapabilityStatus {
  readonly name: string
}

export interface RuntimeCapabilityInfo {
  readonly os: string,
  readonly arch: string,
  readonly gpuBackend: string,
  readonly gpuDevice?: string,
  readonly gpuDriver?: string,
  readonly shaderFormats: number,
  readonly fp16: boolean
}

/**
 * Runtime capability and availability diagnostics reported by loaded native
 * plugins and the active graphics backend.
 */
export const Capabilities = {
  has(name: string): boolean {
    const binding = getNativeHostGlobal()?.capabilities;
    return binding ? binding.has(name) : false;
  },
  inspect(name: string): CapabilityStatus {
    const binding = getNativeHostGlobal()?.capabilities;
    const report = binding?.inspect(name);
    if(!report) {
      return { supported: false, reason: "not-registered" };
    }
    return {
      supported: report.supported,
      ...(report.reason !== undefined ? { reason: report.reason } : {}),
      ...(report.detail !== undefined ? { detail: report.detail } : {})
    };
  },
  list(): readonly NamedCapabilityStatus[] {
    const binding = getNativeHostGlobal()?.capabilities;
    return binding ? binding.list() : [];
  },
  runtime(): RuntimeCapabilityInfo {
    const binding = getNativeHostGlobal()?.capabilities;
    if(binding) return binding.runtime();
    return {
      os: "unknown",
      arch: "unknown",
      gpuBackend: "unknown",
      shaderFormats: 0,
      fp16: false
    };
  }
};
