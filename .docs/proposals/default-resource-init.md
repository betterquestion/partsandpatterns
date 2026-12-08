# Default Resource Initialization

## Problem

When a resource defines a `defaultFactory`:

```ts
const DemoState = defineResource<AudioDemoState>("AudioDemoState", () => ({
  clicks: 0,
  chimeClip: null,
  pingClip: null
}));
```

`game.insertResource(...)` currently always requires a second `value` argument, which leads to awkward call sites like:

```ts
game.insertResource(DemoState, DemoState.defaultFactory!());
```

This is especially redundant because `game.start()` already auto-initializes any missing resource that has a `defaultFactory`.

## Proposed Design

Add an overload to `insertResource` (and/or a dedicated `initResource(token)` method) that invokes `token.defaultFactory()` when no explicit value is passed:

```ts
insertResource<T>(token: ResourceToken<T>): this;
insertResource<T>(token: ResourceToken<T>, value: T): this;
```

- If `value` is omitted and `token.defaultFactory` is defined, `insertResource` calls `token.defaultFactory()` and inserts the result.
- If `value` is omitted and `token.defaultFactory` is `undefined`, throw a clear startup/registration error (or enforce via type constraints so only tokens with a default factory can omit `value`).

### Example Usage

```ts
createGame()
  .insertResource(DemoState)
  // or with explicit initial state:
  .insertResource(DemoState, { clicks: 10, chimeClip: null, pingClip: null });
```
