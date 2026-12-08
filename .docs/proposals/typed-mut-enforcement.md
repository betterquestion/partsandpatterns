# TypeScript-Enforced `mut(...)`

## Problem

Currently, `mut(...)` only affects the runtime scheduler's access tracking and change detection — it has no effect on TypeScript types:

```ts
type ResolveParam<P> =
  P extends MutMarker<ResourceToken<infer R>>
    ? R
    : P extends ResourceToken<infer R>
      ? R
      : ...
```

As a result, forgetting `mut(...)` on a data resource (`state.clicks++`) or an ECS component (`t.position.set(...)`) compiles without any TypeScript error, silently skipping write-ambiguity checks or change-detection ticks.

At the same time, valid existing code using append-only / service resources (`Assets(Texture)`, `Commands`, `Gizmos`) without `mut(...)` should **not** be broken or forced into artificial `.after()` chains in dev mode.

## Proposed Design (Option A)

### 1. Dual-Type `defineResource<TWrite, TRead = Readonly<TWrite>>`
Extend `ResourceToken` with separate write and read types, defaulting the read type to `Readonly<TWrite>`:

```ts
export type ExclusiveReadonly<T, K extends keyof T> = Readonly<Omit<T, K>>;

export interface ResourceToken<TWrite = unknown, TRead = Readonly<TWrite>> {
  // ...
}

export function defineResource<TWrite, TRead = Readonly<TWrite>>(
  name: string,
  defaultFactory?: () => TWrite
): ResourceToken<TWrite, TRead>;
```

In `system(...)`:
- `mut(Token)` resolves to `TWrite`.
- `Token` (without `mut`) resolves to `TRead`.

### How Each Resource Category Behaves

1. **Plain-data resources (default — zero extra boilerplate):**
   ```ts
   const DemoState = defineResource<AudioDemoState>("DemoState");
   // Without mut(): Readonly<AudioDemoState> -> `state.clicks++` is a TS error
   // With mut():    AudioDemoState           -> `state.clicks++` is allowed
   ```
2. **Class resources with mutating methods (e.g. `Time`):**
   ```ts
   type ReadonlyTime = ExclusiveReadonly<VirtualClock, "pause" | "unpause">;
   export const Time = defineResource<VirtualClock, ReadonlyTime>("Time");
   // Without mut(): `time.scale = 2` and `time.pause()` are both TS errors
   // With mut():    both are allowed
   ```
   Or with an explicit `interface ReadonlyStuff` when read/write methods differ in return type.
3. **Service / append-only resources (`Assets`, `Commands`, `Gizmos`):**
   ```ts
   export const Gizmos = defineResource<GizmosState, GizmosState>("Gizmos");
   // Stays usable without mut() — zero breaking changes to valid existing code
   ```

### 2. Read-Only ECS Component Views
For built-in component cursor views (`Transform`, `Vec3View`, `QuatView`, `ColorView`, etc.), define read-only counterparts (`ReadonlyVec3View`, `ReadonlyQuatView`, etc.) that omit mutating methods like `.set()`, `.multiply()`, and `.lookAt()`. When a `query(...)` omits `mut(...)`, `Query<S>` maps component fields to those read-only views automatically.

### 3. Dev-Mode Write-Ambiguity Ergonomics
Avoid forcing users to add dummy `.after()` chains on valid code (such as disjoint queries like `query({ t: mut(Transform) }).where(SpinCube)` vs `.where(SoundBeacon)`) just to silence dev-mode warnings — e.g. by making write-ambiguity warnings opt-in (`createGame({ warnWriteAmbiguities: true })`).
