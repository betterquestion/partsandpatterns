export interface PartsAndPatternsConfig {
  /** Entrypoint TypeScript/JavaScript module that default-exports a `Game`. Defaults to `"src/main.ts"`. */
  readonly entry?: string,
  /** Directory containing game assets. Defaults to `"assets"`. */
  readonly assetsDir?: string,
  /** Writable save-data directory. Defaults to `".partsandpatterns-save"`. */
  readonly saveDir?: string,
  /** Window title. Defaults to package name or `"partsandpatterns"`. */
  readonly title?: string,
  /** Initial window width in logical pixels. Defaults to `1280`. */
  readonly width?: number,
  /** Initial window height in logical pixels. Defaults to `720`. */
  readonly height?: number,
  /** Optional native plugin shared library paths to load at startup. */
  readonly plugins?: readonly string[]
}

export function defineConfig(config: PartsAndPatternsConfig): PartsAndPatternsConfig {
  return config;
}
