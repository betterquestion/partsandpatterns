export * from "./generated/abi.ts";
export {
  decodeUtf8,
  encodeUtf8,
  getNativeHostGlobal,
  MemoryFilesystem,
  NativeHostFilesystem,
  type NativeHostAddonsBinding,
  type NativeHostFsBinding,
  type NativeHostGlobal,
  type PlatformFilesystem
} from "./fs.ts";
export {
  createHttpBridge,
  MockHttp,
  type FetchInit,
  type HttpBridge,
  type HttpCompletion,
  type HttpRequestOptions,
  type HttpResponseData,
  type MockHttpHandler,
  type PlatformFetch,
  type PlatformFetchResponse,
  type PlatformHttp
} from "./http.ts";
export {
  createHeadlessPlatform,
  createRuntimePlatform,
  PlatformInputQueue,
  PlatformResource,
  type HeadlessPlatformOptions,
  type Platform,
  type PlatformApplication,
  type PlatformInputEvent,
  type PlatformPresentation,
  type PlatformWindowing
} from "./capabilities.ts";
