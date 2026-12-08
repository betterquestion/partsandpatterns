# Bundle & Array Support in `commands.spawn(...)`

## Problem

Bundle helpers like `camera3D(...)` return an array/tuple of component instances, which forces callers to remember spread syntax at every call site:

```ts
commands.spawn(
  GalleryCamera(),
  ...camera3D({
    transform: Transform.fromXYZ(0, 5.2, 8.8).lookingAt(0, 0.35, -0.3),
    clearColor: MOOD_PRESETS.day.clear
  })
);
```

Forgetting `...` either produces a confusing type error or requires callers to know which helpers return a single component vs. a bundle array.

## Proposed Design

Define a recursive `Spawnable` / `ComponentBundle` type accepted by `commands.spawn(...)` (and `world.spawn(...)`):

```ts
export type Spawnable =
  | AnyComponentInput
  | readonly Spawnable[];
```

`spawn(...items: Spawnable[])` flattens any nested arrays at runtime before inserting components onto the entity.

### Example Usage

```ts
commands.spawn(
  GalleryCamera(),
  camera3D({
    transform: Transform.fromXYZ(0, 5.2, 8.8).lookingAt(0, 0.35, -0.3),
    clearColor: MOOD_PRESETS.day.clear
  })
);
```

Existing code that still uses `...camera3D(...)` remains 100% valid.
