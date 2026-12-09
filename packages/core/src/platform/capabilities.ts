import { defineResource } from "../ecs/index.ts";
import { getNativeHostGlobal, MemoryFilesystem, NativeHostFilesystem, type NativeHostHttpBinding, type PlatformFilesystem } from "./fs.ts";
import { AppLifecyclePhase, CursorMode, type AppLifecyclePhaseValue, type CursorModeValue } from "./generated/abi.ts";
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
    readonly kind: "keyDown" | "keyUp",
    readonly scanCode: string,
    readonly keyCode: string,
    readonly repeat?: boolean
  }
  | {
    readonly kind: "mouseMove",
    readonly x: number,
    readonly y: number,
    readonly deltaX: number,
    readonly deltaY: number
  }
  | {
    readonly kind: "mouseButtonDown" | "mouseButtonUp",
    readonly button: "left" | "right" | "middle" | "x1" | "x2"
  }
  | {
    readonly kind: "mouseWheel",
    readonly deltaX: number,
    readonly deltaY: number
  }
  | {
    readonly kind: "gamepadConnected",
    readonly gamepadId: number,
    readonly name: string
  }
  | {
    readonly kind: "gamepadDisconnected",
    readonly gamepadId: number
  }
  | {
    readonly kind: "gamepadButtonDown" | "gamepadButtonUp",
    readonly gamepadId: number,
    readonly button: string
  }
  | {
    readonly kind: "gamepadAxis",
    readonly gamepadId: number,
    readonly axis: string,
    readonly value: number
  }
  | {
    readonly kind: "textInput",
    readonly text: string
  }
  | {
    readonly kind: "textComposition",
    readonly text: string,
    readonly cursor: number
  }
  | {
    readonly kind: "touchDown" | "touchMove" | "touchUp",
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
  readonly input: PlatformInputQueue
}

export interface HeadlessPlatformOptions {
  readonly fs?: PlatformFilesystem,
  readonly http?: PlatformHttp,
  readonly width?: number,
  readonly height?: number,
  readonly dpiScale?: number
}

export function createHeadlessPlatform(options: HeadlessPlatformOptions = {}): Platform {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const dpiScale = options.dpiScale ?? 1;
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
    pixelWidth: Math.round(width * dpiScale),
    pixelHeight: Math.round(height * dpiScale),
    logicalWidth: width,
    logicalHeight: height,
    dpiScale
  };

  return {
    application,
    windowing,
    presentation,
    fs,
    http,
    httpBridge,
    input: new PlatformInputQueue()
  };
}

class NativeHostHttp implements PlatformHttp {
  private readonly binding: NativeHostHttpBinding;

  constructor(binding: NativeHostHttpBinding) {
    this.binding = binding;
  }

  request(options: HttpRequestOptions): number {
    return this.binding.request(options.method ?? "GET", options.url);
  }

  poll(): readonly HttpCompletion[] {
    const raw = this.binding.poll();
    const out: HttpCompletion[] = [];
    for(let i = 0; i < raw.length; i++) {
      const item = raw[i]!;
      if(item.error !== undefined) {
        out.push({ requestId: item.requestId, error: new Error(item.error) });
      } else {
        out.push({
          requestId: item.requestId,
          response: {
            status: item.status ?? 200,
            statusText: "",
            headers: {},
            body: item.body ?? new Uint8Array(0)
          }
        });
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
    const winSize = native.getWindowSize?.();
    const plat = createHeadlessPlatform({
      ...fallbackOptions,
      width: winSize && winSize.width > 0 ? winSize.width : fallbackOptions?.width,
      height: winSize && winSize.height > 0 ? winSize.height : fallbackOptions?.height,
      fs: new NativeHostFilesystem(native.fs),
      http: native.http ? new NativeHostHttp(native.http) : fallbackOptions?.http
    });
    const baseQuit = plat.application.requestQuit.bind(plat.application);
    plat.application.requestQuit = () => {
      baseQuit();
      native.requestQuit?.();
    };
    return plat;
  }
  return createHeadlessPlatform(fallbackOptions);
}

export const PlatformResource = defineResource<Platform, Platform>("Platform", () => createRuntimePlatform());
export type PlatformResource = Platform;
