import { decodeUtf8, encodeUtf8 } from "./fs.ts";

export interface HttpRequestOptions {
  readonly url: string,
  readonly method?: string,
  readonly headers?: Record<string, string>,
  readonly body?: string | Uint8Array,
  readonly timeoutMs?: number,
  readonly connectTimeoutMs?: number,
  readonly maxResponseBytes?: number
}

export interface HttpResponseData {
  readonly status: number,
  readonly statusText: string,
  readonly headers: Record<string, string>,
  readonly body: Uint8Array
}

export interface HttpCompletion {
  readonly requestId: number,
  readonly response?: HttpResponseData,
  readonly error?: Error
}

export interface PlatformHttp {
  request(options: HttpRequestOptions): number,
  poll(): readonly HttpCompletion[],
  cancel(requestId: number): void
}

export interface FetchInit {
  readonly method?: string,
  readonly headers?: Record<string, string>,
  readonly body?: string | Uint8Array,
  readonly signal?: AbortSignal,
  readonly timeoutMs?: number,
  readonly connectTimeoutMs?: number,
  readonly maxResponseBytes?: number
}

export interface PlatformFetchResponse {
  readonly ok: boolean,
  readonly status: number,
  readonly statusText: string,
  readonly headers: Readonly<Record<string, string>>,
  text(): Promise<string>,
  json<T = unknown>(): Promise<T>,
  arrayBuffer(): Promise<ArrayBuffer>
}

export type PlatformFetch = (url: string, init?: FetchInit) => Promise<PlatformFetchResponse>;

export interface HttpBridge {
  readonly fetch: PlatformFetch,
  pump(): void,
  readonly pendingCount: number
}

/** Creates a Web-standard `fetch` backed by a `PlatformHttp` capability (polled each frame). */
export function createHttpBridge(http: PlatformHttp): HttpBridge {
  const pending = new Map<number, {
    resolve: (res: PlatformFetchResponse) => void,
    reject: (err: unknown) => void,
    cleanup?: () => void
  }>();

  function platformFetch(url: string, init?: FetchInit): Promise<PlatformFetchResponse> {
    if(init?.signal?.aborted) {
      return Promise.reject(new Error("The operation was aborted"));
    }

    return new Promise<PlatformFetchResponse>((resolve, reject) => {
      const requestId = http.request({
        url,
        method: init?.method ?? "GET",
        headers: init?.headers,
        body: init?.body,
        timeoutMs: init?.timeoutMs,
        connectTimeoutMs: init?.connectTimeoutMs,
        maxResponseBytes: init?.maxResponseBytes
      });

      let cleanup: (() => void) | undefined;
      if(init?.signal) {
        const signal = init.signal;
        function onAbort(): void {
          if(pending.delete(requestId)) {
            http.cancel(requestId);
            reject(new Error("The operation was aborted"));
          }
        }
        signal.addEventListener("abort", onAbort, { once: true });
        cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      pending.set(requestId, { resolve, reject, cleanup });
    });
  }

  function pump(): void {
    const completions = http.poll();
    for(let i = 0; i < completions.length; i++) {
      const item = completions[i]!;
      const entry = pending.get(item.requestId);
      if(!entry) continue;
      pending.delete(item.requestId);
      entry.cleanup?.();

      if(item.error) {
        entry.reject(item.error);
      } else if(item.response) {
        const res = item.response;
        const bodyCopy = new Uint8Array(res.body);
        entry.resolve({
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
          async text() { return decodeUtf8(bodyCopy); },
          async json<T = unknown>() { return JSON.parse(decodeUtf8(bodyCopy)) as T; },
          async arrayBuffer() { return bodyCopy.buffer.slice(bodyCopy.byteOffset, bodyCopy.byteOffset + bodyCopy.byteLength); }
        });
      } else {
        entry.reject(new Error(`Malformed HTTP completion for request ${item.requestId}: missing response and error`));
      }
    }
  }

  return {
    fetch: platformFetch,
    pump,
    get pendingCount() { return pending.size; }
  };
}

export type MockHttpHandler = (req: HttpRequestOptions) => {
  status?: number,
  statusText?: string,
  headers?: Record<string, string>,
  body?: string | Uint8Array | object
};

const MAX_MOCK_CANCELLED = 1024;

/** Headless mock HTTP capability for deterministic unit tests. */
export class MockHttp implements PlatformHttp {
  private nextId = 1;
  private readonly handler: MockHttpHandler;
  private readonly ready: HttpCompletion[] = [];
  private readonly cancelled = new Set<number>();

  constructor(handler?: MockHttpHandler) {
    this.handler = handler ?? (() => ({ status: 404, statusText: "Not Found", body: "" }));
  }

  get cancelledCount(): number {
    return this.cancelled.size;
  }

  request(options: HttpRequestOptions): number {
    const id = this.nextId++;
    try {
      const result = this.handler(options);
      const rawBody = result.body ?? "";
      const bodyBytes =
        rawBody instanceof Uint8Array
          ? rawBody
          : typeof rawBody === "string"
            ? encodeUtf8(rawBody)
            : encodeUtf8(JSON.stringify(rawBody));
      this.ready.push({
        requestId: id,
        response: {
          status: result.status ?? 200,
          statusText: result.statusText ?? "OK",
          headers: result.headers ?? {},
          body: bodyBytes
        }
      });
    } catch (err) {
      this.ready.push({
        requestId: id,
        error: err instanceof Error ? err : new Error(String(err))
      });
    }
    return id;
  }

  poll(): readonly HttpCompletion[] {
    if(this.ready.length === 0) {
      this.cancelled.clear();
      return [];
    }
    const out: HttpCompletion[] = [];
    for(let i = 0; i < this.ready.length; i++) {
      const item = this.ready[i]!;
      if(!this.cancelled.delete(item.requestId)) {
        out.push(item);
      }
    }
    this.ready.length = 0;
    this.cancelled.clear();
    return out;
  }

  cancel(requestId: number): void {
    let removed = false;
    for(let i = this.ready.length - 1; i >= 0; i--) {
      if(this.ready[i]!.requestId === requestId) {
        this.ready.splice(i, 1);
        removed = true;
      }
    }
    // Only track future/deferred cancellations; never accumulate already-completed IDs.
    if(!removed && requestId >= this.nextId) {
      if(this.cancelled.size >= MAX_MOCK_CANCELLED) {
        const oldest = this.cancelled.values().next().value;
        if(oldest !== undefined) this.cancelled.delete(oldest);
      }
      this.cancelled.add(requestId);
    }
  }
}
