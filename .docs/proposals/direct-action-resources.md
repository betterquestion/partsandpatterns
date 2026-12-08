# Direct Action Resources in `.use(...)` and `system(...)`

## Problem

`createActionResource(...)` currently returns a `{ plugin, token }` wrapper object, so callers have to reach into different properties depending on where it's used:

```ts
const PlayerActions = createActionResource("PlayerActions", actions);

createGame()
  .use(PlayerActions.plugin) // must remember `.plugin`
  .addSystem(Update, system(
    { input: PlayerActions.token }, // must remember `.token`
    ({ input }) => { /* ... */ }
  ));
```

Meanwhile, `state(...)` returns a `StateDef` that can be passed directly to both `.use(LightingMood)` and `system({ mood: LightingMood })`.

## Proposed Design

Make the object returned by `createActionResource(...)` directly accepted by both `game.use(...)` and `system(...)`:

```ts
const PlayerActions = createActionResource("PlayerActions", actions);

createGame()
  .use(PlayerActions)
  .addSystem(Update, system(
    { input: PlayerActions },
    ({ input }) => {
      const move = input.vec2("move");
    }
  ));
```

- `PlayerActions` can still expose `.plugin` / `.token` if needed for backwards compatibility or advanced composition, while making the common single-purpose case consistent with `StateDef` and standard `ResourceToken`s.
- Multi-part user features that genuinely own multiple plugins, states, or resources can still export them separately by convention.
