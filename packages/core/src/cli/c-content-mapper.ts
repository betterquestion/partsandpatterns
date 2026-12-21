import type { Readable, Writable } from "node:stream";
import {
  generateVirtualTs,
  parseCExports,
  type CModuleDiagnostic,
  type VirtualTsOptions
} from "./c-modules.ts";

export const C_MAPPER_DIAGNOSTIC_SOURCE = "partsandpatterns-c";

const DIAGNOSTIC_CODE_MAP: Record<string, number> = {
  PNP_RAW_POINTER: 1001,
  PNP_ARRAY_PARAM: 1002,
  PNP_VARIADIC_PARAM: 1003,
  PNP_NON_SCALAR_RETURN: 1004,
  PNP_UNSUPPORTED_TYPE: 1005,
  PNP_DUPLICATE_EXPORT: 1006,
  PNP_STATIC_EXPORT: 1007,
  PNP_UNNAMED_PARAM: 1008,
  PNP_INVALID_PARAM: 1009,
  PNP_INVALID_EXPORT: 1010
};

export interface JsonRpcRequest {
  readonly jsonrpc?: string,
  readonly id?: string | number | null,
  readonly method: string,
  readonly params?: unknown
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0",
  readonly id: string | number | null,
  readonly result?: unknown,
  readonly error?: {
    readonly code: number,
    readonly message: string,
    readonly data?: unknown
  }
}

export interface ContentMapperDiagnostic {
  readonly messageText: string,
  readonly start: number,
  readonly length: number,
  readonly code: number
}

export interface ContentMapperOptions {
  readonly input?: Readable,
  readonly output?: Writable
}

function mapDiagnosticCode(code: string): number {
  return Object.hasOwn(DIAGNOSTIC_CODE_MAP, code) ? DIAGNOSTIC_CODE_MAP[code]! : 1099;
}

function toContentMapperDiagnostics(diagnostics: readonly CModuleDiagnostic[]): ContentMapperDiagnostic[] {
  return diagnostics.map(diag => ({
    messageText: diag.message,
    start: diag.start,
    length: diag.length,
    code: mapDiagnosticCode(diag.code)
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function encodeLspMessage(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

export class LspFrameParser {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer | string): string[] {
    const incoming = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    this.#buffer = this.#buffer.length === 0 ? incoming : Buffer.concat([this.#buffer, incoming]);
    const messages: string[] = [];

    while(true) {
      const headerEnd = this.#buffer.indexOf("\r\n\r\n");
      if(headerEnd === -1) break;

      const headerText = this.#buffer.subarray(0, headerEnd).toString("ascii");
      const match = /^content-length:\s*(\d+)\s*$/im.exec(headerText);
      if(!match) {
        // Discard malformed header block so the stream can recover.
        this.#buffer = this.#buffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = Number(match[1]);
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + contentLength;
      if(this.#buffer.length < bodyEnd) break;

      messages.push(this.#buffer.subarray(bodyStart, bodyEnd).toString("utf8"));
      this.#buffer = this.#buffer.subarray(bodyEnd);
    }

    return messages;
  }
}

export interface ContentMapperDispatcher {
  handleMessage(rawJson: string): JsonRpcResponse | null,
  handleRequest(request: JsonRpcRequest): JsonRpcResponse | null
}

export function createContentMapperDispatcher(): ContentMapperDispatcher {
  const projectOptions = new Map<string, VirtualTsOptions>();

  function handleRequest(request: JsonRpcRequest): JsonRpcResponse | null {
    const hasId = Object.hasOwn(request, "id");
    const id = hasId ? (request.id ?? null) : null;

    if(!hasId) {
      // JSON-RPC notifications do not receive a response.
      return null;
    }

    switch(request.method) {
      case "initialize": {
        const params = isRecord(request.params) ? request.params : {};
        const encodings = Array.isArray(params.positionEncodings)
          ? params.positionEncodings
          : [];
        if(encodings.length > 0 && !encodings.includes("utf-16")) {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: "Content mapper requires utf-16 position encoding support."
            }
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            positionEncoding: "utf-16",
            diagnosticSource: C_MAPPER_DIAGNOSTIC_SOURCE
          }
        };
      }

      case "openProject": {
        const params = isRecord(request.params) ? request.params : null;
        if(!params || typeof params.projectHandle !== "string") {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: "Invalid openProject params: expected projectHandle string."
            }
          };
        }
        const rawOptions = isRecord(params.options) ? params.options : undefined;
        const virtualOptions: VirtualTsOptions = typeof rawOptions?.ecsModule === "string"
          ? { ecsModule: rawOptions.ecsModule }
          : {};
        projectOptions.set(params.projectHandle, virtualOptions);
        return {
          jsonrpc: "2.0",
          id,
          result: {}
        };
      }

      case "closeProject": {
        const params = isRecord(request.params) ? request.params : null;
        if(!params || typeof params.projectHandle !== "string") {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: "Invalid closeProject params: expected projectHandle string."
            }
          };
        }
        projectOptions.delete(params.projectHandle);
        return {
          jsonrpc: "2.0",
          id,
          result: null
        };
      }

      case "transform": {
        const params = isRecord(request.params) ? request.params : null;
        if(
          !params ||
          typeof params.fileName !== "string" ||
          typeof params.content !== "string" ||
          typeof params.projectHandle !== "string"
        ) {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: "Invalid transform params: expected fileName, content, and projectHandle strings."
            }
          };
        }
        const parsed = parseCExports(params.content, params.fileName);
        const virtualOptions = projectOptions.get(params.projectHandle);
        const transformed = generateVirtualTs(parsed, virtualOptions);
        const diagnostics = toContentMapperDiagnostics(transformed.diagnostics);
        const result: Record<string, unknown> = {
          text: transformed.text,
          extension: transformed.extension,
          mappings: transformed.mappings
        };
        if(diagnostics.length > 0) {
          result.diagnostics = diagnostics;
        }
        return {
          jsonrpc: "2.0",
          id,
          result
        };
      }

      default: {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ${request.method}`
          }
        };
      }
    }
  }

  function handleMessage(rawJson: string): JsonRpcResponse | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: err instanceof Error ? err.message : "Parse error"
        }
      };
    }

    if(!isRecord(parsed) || typeof parsed.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: isRecord(parsed) && (typeof parsed.id === "string" || typeof parsed.id === "number")
          ? parsed.id
          : null,
        error: {
          code: -32600,
          message: "Invalid JSON-RPC request."
        }
      };
    }

    return handleRequest(parsed as unknown as JsonRpcRequest);
  }

  return { handleMessage, handleRequest };
}

export function runContentMapperServer(options: ContentMapperOptions = {}): void {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const parser = new LspFrameParser();
  const dispatcher = createContentMapperDispatcher();

  input.on("data", (chunk: Buffer | string) => {
    for(const raw of parser.push(chunk)) {
      const response = dispatcher.handleMessage(raw);
      if(response !== null) {
        output.write(encodeLspMessage(response));
      }
    }
  });
}
