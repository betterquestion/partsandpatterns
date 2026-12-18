export type NativePluginConfig = string | {
  readonly plugin: string,
  /** Allow startup/export to continue if this plugin is unavailable or unsupported on the target. */
  readonly optional?: boolean
};

export interface UpscalingConfig {
  /**
   * Restrict which native upscaling provider plugins are included in exports and
   * loaded at startup (e.g. `["dlss", "fsr"]`). Omit to include all applicable,
   * redistributable providers for the target platform.
   */
  readonly include?: readonly string[]
}

export interface PartsAndPatternsConfig {
  /** Entrypoint TypeScript/JavaScript module that default-exports a `Game`. Defaults to `"src/main.ts"`. */
  readonly entry?: string,
  /** Directory containing game assets. Defaults to `"assets"`. */
  readonly assetsDir?: string,
  /** Development save-data directory. Defaults to `".partsandpatterns-save"`. */
  readonly saveDir?: string,
  /** Window title. Defaults to package name or `"partsandpatterns"`. */
  readonly title?: string,
  /** Initial window width in logical pixels. Defaults to `1280`. */
  readonly width?: number,
  /** Initial window height in logical pixels. Defaults to `720`. */
  readonly height?: number,
  /** Release executable name (also used for saves) and optional pack policy. */
  readonly build?: { readonly name?: string, readonly assets?: PackOptions },
  /** Native plugin packages or shared library paths to load at startup. */
  readonly plugins?: readonly NativePluginConfig[],
  /** Upscaling provider export configuration for `@partsandpatterns/upscaling`. */
  readonly upscaling?: UpscalingConfig
}

export function defineConfig(config: PartsAndPatternsConfig): PartsAndPatternsConfig {
  return config;
}

export interface PackOptions {
  /** Target bytes or a binary size such as "512MB". Defaults to 1 GiB. */
  readonly maxPackSize?: number | string,
  /** First matching group wins. Unmatched paths use the game group. */
  readonly packs?: Readonly<Record<string, readonly string[]>>,
  /** Only keep compressed data when it saves space. Defaults to none. */
  readonly compression?: "none" | "deflate"
}
