# Value + Type Parity for System Parameters

## Problem

Most built-in resources are exported as `const` tokens backed by a differently named implementation class:

```ts
export class AssetServerImpl { /* ... */ }
export const AssetServer = defineResource<AssetServerImpl>("AssetServer");
```

Inside a `system(...)`, you write `{ assets: AssetServer }`. However, as soon as you extract a helper function and annotate its parameter type:

```ts
function createSolarAssets(assets: AssetServer) // TS2749: 'AssetServer' refers to a value, but is being used as a type here
```

You are forced to discover and import the internal implementation class name (`type AssetServerImpl`, `VirtualClock`, `KeyboardState`, etc.). By contrast, `Commands` is a class, so `commands: Commands` works seamlessly as both a value and a type.

## Proposed Design

Wherever a token is commonly passed into helper functions as a parameter (`AssetServer`, `Time`, `FixedTime`, `Keyboard`, `Mouse`, `Gizmos`, `AudioBuses`, `Fibers`, etc.), export a matching type alias with the **same name** as the runtime token (TypeScript natively supports value + type declaration merging):

```ts
export const AssetServer = defineResource<AssetServerImpl>("AssetServer");
export type AssetServer = AssetServerImpl;
```

### Example Usage

```ts
import { AssetServer } from "partsandpatterns/assets";

function createSolarAssets(assets: AssetServer): SolarAssets {
  // Works as a type...
}

const setup = system(
  { assets: AssetServer, commands: Commands }, // ...and as a value!
  ({ assets, commands }) => {
    const solarAssets = createSolarAssets(assets);
  }
);
```

This eliminates the need to remember separate `*Impl` / `*State` type names while staying 100% backwards-compatible.
