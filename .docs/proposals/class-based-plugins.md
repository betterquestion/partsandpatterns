# Class-Based Plugins & Typed `requires`

## Problem

`Plugin` is currently a plain object interface identified by a `name: string` and listing dependencies via `requires?: readonly string[]`:

```ts
export interface Plugin {
  readonly name: string,
  readonly requires?: readonly string[],
  build(game: Game): void
}
```

Using raw strings for identity and dependencies has several drawbacks:
- Typos in `requires` fail only at runtime (`game.start()`), not at compile time.
- Renaming a plugin doesn't refactor its dependents automatically.
- Configurable/factory plugins (`RenderPlugin({ msaa: 4 })`) can't easily be referenced by identity if `requires` expects a plugin object.

## Proposed Design

Make `Plugin` an abstract base class whose **constructor** is its identity:

```ts
export type PluginClass = abstract new (...args: any[]) => Plugin;
export type ZeroArgPluginClass = new () => Plugin;

export abstract class Plugin {
  static readonly requires?: readonly PluginClass[];
  abstract build(game: Game): void;
}
```

### Example Usage

```ts
export class AssetPlugin extends Plugin {
  build(game: Game): void {
    // ...
  }
}

export class RenderPlugin extends Plugin {
  static readonly requires = [TransformPlugin, AssetPlugin];

  constructor(private readonly options: RenderOptions = {}) {
    super();
  }

  build(game: Game): void {
    // ...
  }
}
```

### Registration (`.use()`)

`.use(...)` accepts either a `Plugin` instance or a zero-arg `PluginClass`:

```ts
createGame()
  .use(AssetPlugin)                       // auto-instantiated
  .use(TransformPlugin)
  .use(new RenderPlugin({ msaa: 4 }))     // configured instance
```

## Key Properties

- **Rigid identity:** `Game` tracks registered plugins in a `Set<PluginClass>` using `plugin.constructor`. Two instances created with different options (e.g. `new RenderPlugin({ msaa: 4 })`) share the same class identity (`RenderPlugin`), preventing duplicate registration.
- **Compile-time safety:** `static requires = [TransformPlugin, AssetPlugin]` is checked by TypeScript and survives refactors.
- **No circular-dependency issue:** Plugin dependencies must form a DAG anyway; a cycle in `requires` is a logical bug that TypeScript/ESM catching early is a benefit.
