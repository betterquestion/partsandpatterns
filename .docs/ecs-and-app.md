# ECS, App Lifecycle, Scheduling, Time & Fibers

---

## 1. Entity-Component-System (`partsandpatterns/ecs`)

### Generational Entity IDs
Entities are opaque branded numbers packed into JavaScript safe integers (32-bit index + 20-bit generation):
- Despawned entity indices are pushed onto a free list; their slot generation increments on despawn.
- `world.alive(entity)` performs an O(1) flat-array bounds + generation check.
- Stale entity handles never alias newly spawned entities.

### SoA Components & Composite Fields
Components are passive data descriptors backed by contiguous `TypedArray` columns (SoA), with **composite value types** so gameplay code doesn't deal with raw flat scalars:

| Field Type | Backing Storage | Accessor View |
| :--- | :--- | :--- |
| `f32(default?)`, `u32(default?)`, `i32(default?)`, `bool(default?)` | `Float32Array` / `Uint32Array` / `Int32Array` / `Uint8Array` | `number` / `boolean` |
| `vec2()`, `vec3()`, `vec4()`, `quat()` | Contiguous `Float32Array` (stride 2/3/4) | Zero-alloc reusable cursor view (`t.position.x`, `t.position.set(...)`) |
| `color()` | Contiguous `Float32Array` (RGBA linear, stride 4) | `ColorView` |
| `handle<T>()` | `Uint32Array` (packed asset handle ID) | `Handle<T>` |
| `entityRef()` | `Float64Array` (generational entity ID) | `Entity` |
| `managed<T>(init)` | JS `Array<T>` (opt-in for strings/objects) | `T` |

### Required Components (`requires`) & Typed Bundles
To prevent silent "missing sibling component" bugs, any `Component.Struct` or `Component.Tag` may declare `requires`:

```ts
export const Mesh3D = Component.Struct(
  "Mesh3D",
  { mesh: handle<Mesh>() },
  {
    requires: [
      () => Transform(),
      () => GlobalTransform(),
      () => MeshMaterial(DefaultMaterial),
      () => Visibility("inherited"),
    ],
  },
);
```

- When `world.spawn(Mesh3D({ mesh }))` or `world.add(e, Mesh3D({ mesh }))` runs, any missing required components are inserted automatically with their defaults (recursively, with cycle detection).
- Explicitly supplied components always override `requires` defaults.
- `requires` factories and `managed` default factories may change the world. If one despawns the entity that is being given its components, `spawn()` or `add()` throws.
- A `spawn()` that throws leaves no entity behind. An `add()` that throws because of a `requires` factory or an invalid relation (a dead target, or a cycle or self-link in an acyclic relation) leaves the entity as it was, apart from what the factories did themselves. If a `managed` default factory throws, the entity keeps the added components with their given or default values, new `managed` fields without a default yet are `undefined`, and no relation is added.
- For high-level discoverability (IDE autocomplete), subsystems also export **typed bundle helpers** (e.g., `camera3D({ transform, projection, bloom, colorGrading })`) that return plain component tuples.

### Relations
`Component.Relation("ChildOf", { onTargetDespawn: "cascade" | "remove" })` is a first-class relation component with cycle detection and incoming-edge indexing.

- When a target is despawned, `"cascade"` despawns its sources too, and `"remove"` only removes the relation.
- `world.onRelationChange(relation, listener)` and `world.onComponentRemove(component, listener)` report changes to entities that stay alive. Despawning an entity, directly or by a cascade, does not report its own relations or components. Code that keeps its own record of entities should check `world.alive(entity)` before using it.

### Queries, Chunks & Structural Mutations (`Commands`)
- **Combinators:** Structural filters compose with `and(...)`, `or(...)`, `not(...)`, `optional(...)`, and `changed(Component)` (evaluated once per archetype and cached by `World`). Declare these on the descriptor with `query(...).where(...)`.
- **Conditions on runtime values:** Inside a system, `find()` and `count()` on the resolved query take an ordinary function over the row:

  ```ts
  const target = enemies.find(({ health }) => health.value < 25);   // QueryRow | undefined
  const wounded = enemies.count(({ health }) => health.value < 25); // number
  enemies.count();                                                  // every matching entity
  ```

  - These are conveniences that call a function for each entity checked. A full scan over many entities every frame should use a `for...of` loop with `if`, [`where()`](#column-filters-where), or `chunks()`.
  - `find()` returns *a* match, the first in storage order, not the nearest or the oldest. It stops there and returns a borrowed row with the same lifetime and mutability as `first()`, or `undefined`.
  - Only entities that pass the descriptor's filters, including `changed()`, reach the condition.
  - The condition row is read-only, even for `mut(...)` terms, and only valid during the call. Scanning marks nothing changed; writing through the row `find()` returns does.
  - A condition must return a boolean. Anything else is a type error and throws.
- **Iteration modes:**
  - Row cursor iteration (`for (const row of movers)` with lazy readonly `row.$entity` and component fields like `row.pose`, `row.vel`) for ergonomic gameplay loops with zero per-row heap allocation. Each borrowed row is valid for the current iteration step only; nested iteration on the same `Query` acquires an independent cursor frame.
  - `movers.get(entity)`, `movers.first()`, `movers.find(condition)`, and `movers.single()` borrow a matching `QueryRow` (including `row.$entity`) until the next lookup (`get`/`first`/`find`/`single`) or structural change, independent of active `for..of` iteration. `movers.pairs()` yields borrowed `[rowA, rowB]` pairs valid for the current step only.
  - Raw SoA column chunks (`movers.chunks()`) exposing contiguous `TypedArray` slices and `count` for hot numeric loops and zero-copy native handoff. Each `chunk.entities[i]` is an `Entity`. Yielding a chunk marks every live row of each present `mut(...)` column changed because raw writes bypass setters. Use read-only terms for inspection. A chunk is valid only until the next structural world change. Until an archetype's count changes or it grows, later `chunks()` calls on the same resolved query yield the same chunk object for it, so treat a chunk as read-only apart from the column elements: an assignment to `chunk.columns` or one of its records would be seen by later calls. A chunk already yielded is never changed by the engine. See [Native C Modules](./native-c-modules.md) for passing chunk columns directly to imported `.c` functions.
  - Convenience helpers: `first()`, `find()`, `single()`, `count()`, `exists()`, `entities()`, `pairs()`.
  - [`where()`](#column-filters-where) narrows a resolved query by column filters.
- **Deferred structural edits (`Commands`):** Spawning, despawning, adding, or removing components during query iteration is queued through `Commands` (`commands.spawn(...)`, `commands.despawn(entity)`, `commands.add(...)`, `commands.remove(...)`) and flushed automatically between systems—never mutating archetype tables mid-iteration.

### Column Filters (`where()`)

`where()` on a resolved query returns a view of the rows that pass filters run by compiled code over whole columns. It is separate from `query(...).where(...)` on a descriptor, which takes component filters.

```ts
import { lessThan, withinCircle } from "partsandpatterns/math";

const weak = enemies.where(({ health }) => lessThan(health.value, 25));
for (const { health } of weak) {
  // ...
}

// An array, or a chain of where() calls, keeps rows that pass every filter.
// `transform` is the built-in Transform, whose position is a vec3.
enemies.where(({ transform, health }) => [
  withinCircle(transform.position.x, transform.position.z, center, 10),
  lessThan(health.value, 25)
]);

enemies.where(({ health }) => lessThan(health.value, 25)).find(row => canAttack(row.faction.id));
```

**The callback describes a filter; it is not a condition on a row.** It runs once, when `where()` is called, and receives a reference to each column of the query's fields. It returns one filter or a non-empty array of filters, applied in order. `health.value < 25` is a type error and throws. Write that as an `if` in a loop, `find(condition)` or `count(condition)`.

- Other arguments, such as `center`, `radius` and a limit, are read when `where()` is called. Call it where those values are current, usually inside the system.
- Each filter only tests the rows the previous ones kept, so put the most selective or cheapest first.
- The [built-in filters](#built-in-filters) cover comparisons, ranges and a few shapes. They need the native host.
- For anything else, [write a filter in C](./native-c-modules.md#6-column-filter-kernels).

#### Built-in filters

All are exported by `partsandpatterns/math`. Each keeps the rows for which its condition is true in TypeScript:

| Filter | Keeps rows where | Columns |
| :--- | :--- | :--- |
| `lessThan(column, limit)` | `value < limit` | any |
| `atMost(column, limit)` | `value <= limit` | any |
| `greaterThan(column, limit)` | `value > limit` | any |
| `atLeast(column, limit)` | `value >= limit` | any |
| `equalTo(column, wanted)` | `value === wanted` | any |
| `between(column, min, max)` | `value >= min && value <= max` | any |
| `withinRect(x, y, area)` | `area.containsPoint([x, y])`, with `area` a `Rect` | `f32` |
| `withinCircle(x, y, center, radius)` | `dx * dx + dy * dy <= radius * radius` | `f32` |
| `withinSphere(x, y, z, center, radius)` | `dx * dx + dy * dy + dz * dz <= radius * radius` | `f32` |

- "Any" is every filterable field: `f32`, `u32`, `i32`, `handle` and `entityRef` fields, and the components of composite ones. Values are compared in double, as TypeScript compares them.
- NaN in a column never matches, and a NaN argument matches nothing.
- **`equalTo` compares what the column holds.** An `f32` column stores 0.7 rounded to `f32`, so `equalTo(x, 0.7)` does not match it, just as `row.x === 0.7` is false. Pass `Math.fround(0.7)`, or use `between`.
- Ranges and shapes include their edges. `between` matches nothing if `min > max`, and `withinRect` if `area` has a negative width or height; a width or height of zero keeps the points on that line. `withinCircle` and `withinSphere` throw on a negative radius.

**Which fields can be filtered.** A filter reads one number per row, so it is given one column of numbers:

| Field type | Columns in the callback |
| :--- | :--- |
| `f32`, `u32`, `i32`, `handle`, `entityRef` | `health.value` |
| `vec2` | `body.velocity.x`, `.y` |
| `vec3` | `transform.position.x`, `.y`, `.z` |
| `vec4`, `quat` | `transform.rotation.x`, `.y`, `.z`, `.w` |
| `color` | `sprite.tint.r`, `.g`, `.b`, `.a` |
| `mat4` | the translation only: `global.matrix.translation.x`, `.y`, `.z` |
| `bool`, `managed` | none; referring to one is a type error that also throws |

A composite field such as `transform.position` is a group of columns, not a column. Passing it to a filter is a type error and throws, naming a component to use. `matrix.translation` exists only in filter callbacks: on a row, read elements 12, 13 and 14 with `matrix.at()`.

#### Filtering on positions

The built-in transform components answer different questions:

- **`Transform.position` is relative to the parent** (the `ChildOf` target). For an entity without a parent it is the world position, and it is current: a filter sees what was last written.
- **`GlobalTransform` holds world positions as of the last transform propagation**, which `TransformFeature` runs in `PostUpdate`. Use it when entities may have parents. A system running earlier in the frame, such as one in `Update`, sees the previous frame's propagation; one that must see this frame's movement should run after `TransformPropagateSet`.

```ts
// Positions relative to the parent, or world positions of parentless entities
enemies.where(({ transform }) => withinCircle(transform.position.x, transform.position.z, center, 10));

// World positions, for a query over { global: GlobalTransform }
targets.where(({ global }) => withinCircle(global.matrix.translation.x, global.matrix.translation.z, center, 10));
```

**The view** is independent of the query it came from, which stays usable. It supports `for...of`, `first()`, `find(condition)`, `single()`, `count(condition?)`, `exists()`, `entities()`, `get()`, `pairs()` and `where()`, but not `chunks()`.

- Rows, mutability, change marking, borrowed-row lifetimes and storage order are those of the query. `get()`, `first()`, `find()` and `single()` share the query's lookup row.
- Filtering marks nothing changed. Only writes through rows do.
- Filters on the descriptor, including `changed()`, still apply.
- An entity lacking an `optional()` component never matches a filter on its fields.
- A filter must use the references passed to its callback. References from another query are rejected.
- Filters run lazily, one archetype at a time, when a traversal reaches it, and again on every traversal. Writing a filtered field of a **later row in the same archetype** from a loop body therefore does not filter that row again: it is still visited, or still skipped, according to its old value. Rows of archetypes not yet reached see the new value.

```ts
for (const row of enemies.where(({ health }) => lessThan(health.value, 25))) {
  // Another enemy that passed may have been healed by an earlier iteration
  if (row.health.value >= 25) continue;
}
```

#### Choosing how to query

| You want | Use |
| :--- | :--- |
| Rows passing numeric comparisons that filters can express, or how many there are | `where()` |
| The first entity passing an arbitrary condition | `find(condition)` |
| How many pass an arbitrary condition, now and then | `count(condition)` |
| Arbitrary logic over every entity | `for...of` with `if` |
| Bulk arithmetic over columns, or handing columns to C | `chunks()` |

`where()` saves the most when few rows pass, and `count()` on a view without a condition never visits rows (unless the descriptor has `changed()`). Visiting a passing row costs what it does in any loop, so when nearly every row passes, a loop with `if` is as good. Filtering also costs something per archetype, which matters when entities are spread over many small ones. `scripts/bench-native-filters.ts` measures these cases, `scripts/bench-vector-filters.ts` measures them on transform components, and `scripts/bench-builtin-filters.ts` measures every built-in filter.

---

## 2. Systems & Static Dependency Preamble

Systems are registered **once** before `game.start()` and are not dynamically added or removed during gameplay. Read-only access is the default; mutation and event cursors are opt-in:

```ts
const simulate = system(
  {
    time: Time,                                           // read-only Resource
    input: Input,                                         // read-only Resource
    balls: query({ pose: mut(Transform) }).where(Ball),   // mutable Transform
    pickups: query({ pose: Transform }).where(Pickup),    // read-only Transform
    hits: emit(PickupEvent),                              // EventWriter
    commands: Commands,                                   // deferred structural edits
    scratch: local(() => ({ combo: 0 })),                 // per-system state
  },
  ({ time, input, balls, pickups, hits, commands, scratch }) => {
    for (const row of pickups) {
      // row.$entity, row.pose ...
    }
  },
);
```

### Startup Validation (`game.start()`)
1. **Missing resources:** Every resource declared by every registered system (even in inactive `States`) must be present at `game.start()`. Missing resources fail immediately with a clear diagnostic naming the system and resource.
2. **Ordering cycles:** Topological sort of `.before()` / `.after()` / `.inSet()` constraints fails fast if a cycle exists.
3. **Write ambiguity warnings (dev mode):** Two systems in the same schedule declaring `mut(C)` (or `mut(C)` + read `C`) without an ordering edge emit a dev warning.

---

## 3. Schedules, States & Double-Buffered Events

### Built-in Schedules
Per `game.start()`:
1. `PreStartup` → `Startup` → `PostStartup`

Per `game.frame(elapsed)`:
1. `First` — Host event ingestion, clock update
2. `PreUpdate` — Input snapshot, asset event processing
3. `FixedUpdate` (0..N ticks per frame via accumulator):
   - `FixedFirst` → `FixedPreUpdate` → `FixedUpdate` → `FixedPostUpdate` → `FixedLast`
4. `Update` — Variable-rate gameplay, cameras, UI, animations
5. `PostUpdate` — `Transform` → `GlobalTransform` propagation, visibility, audio sync
6. `Render` — Extract → Prepare → Render Graph → Present
7. `Last` — Per-frame input edge clearing, event buffer swap, diagnostics

### Features (`Feature`)
Engine subsystems and game modules are packaged as abstract `Feature` classes (keeping TypeScript ECS features distinct from C native plugins):
```ts
export class PickupsFeature extends Feature {
  static override readonly requires = [TransformFeature];

  build(game: Game): void {
    game.addSystem(Update, stepBobbing);
  }
}
```
- `game.use(FeatureClass)` or `game.use(new MyFeature(opts))` deduplicates by class identity and validates `static requires` at `game.start()`.

### System Sets, States & Run Conditions
```ts
const AppState = state<"menu" | "playing" | "paused">("AppState", "menu");
const InputSet = defineSystemSet("Input");
const GameplaySet = defineSystemSet("Gameplay");
const CameraSet = defineSystemSet("Camera");

game
  .use(AppState)
  .configureSetChain(Update, InputSet, GameplaySet, CameraSet)
  .configureSet(Update, GameplaySet, { runIf: inState(AppState, "playing") })
  .addSystem(OnEnter(AppState, "playing"), spawnLevel)
  .addSystem(OnExit(AppState, "playing"), cleanupLevel)
  .addSystem(Update, movePlayer.inSet(GameplaySet));
```
- `configureSet(schedule, set, { before?, after?, runIf? })` and `configureSetChain(schedule, ...sets)` order whole phases of work (preserving transitivity even across empty sets) and attach set-level run conditions.
- Run condition helpers include `inState`, `notInState`, `whenNot`, `whenAny`, and `whenAll`.
- State transitions requested via `NextState` apply deterministically between `PreUpdate` and `Update`.

### Interval Systems (`Every`)
Pass a trigger instead of a schedule to run a system periodically:
```ts
const acquireTargets = system({ interval: Interval }, ({ interval }) => {
  // interval.delta: time since the last run. interval.count: intervals elapsed since then.
});

game.addSystem(Every.seconds(0.2), acquireTargets);
game.addSystem(Every.realSeconds(30), autosave);
game.addSystem(Every.frames(10), updateRadar);
```

| Trigger | Clock | Pause and time scale |
| --- | --- | --- |
| `Every.seconds(s)` | `Time` | Apply |
| `Every.realSeconds(s)` | `RealTime`, clamped by `maxFrameDelta` | Ignored |
| `Every.frames(n)` | Passes through `Update` | Ignored |

- Interval systems belong to `Update`: ordering, system sets, run conditions, ambiguity warnings and command flushing work as for any other `Update` system.
- The first run comes after one full interval from `game.start()`, so `Every.frames(10)` runs on frames 10, 20, 30.
- A system runs at most once per frame. Intervals missed during a long frame collapse into one run, and later deadlines stay on the original phase without drifting.
- A deadline reached while a run condition is false is consumed. The system waits for the next one.
- Between runs the system is not invoked, so `changed()` filters cover everything since its last run. Events are only retained for two frames, so `read()` in an interval system misses older ones.
- `Time.delta` is still the current frame's delta. Use the `Interval` parameter for the time since the last run, in the trigger clock's seconds (frames for `Every.frames`). `interval.count` includes collapsed and consumed deadlines.
- Only interval systems can declare `Interval`. `addSystem` throws if one is registered on a schedule or an event.
- Hot reload keeps the phase when only the function body changes. Changing a trigger's kind or period causes a full reset.

### Double-Buffered Events
- `Events<T>` maintains **two frame buffers** (`current` and `previous`) swapped in `Last`.
- Each system's `read(MyEvent)` parameter holds a private cursor index, ensuring every system sees every event emitted since its last run across `FixedUpdate`, `Update`, and `Render`.

### Event Triggers
Pass an event token instead of a schedule to run a system only when events are pending:
```ts
const OnDamageReceived = defineEvent<{ target: Entity, amount: number }>("DamageReceived");

const applyDamage = system({ hits: read(OnDamageReceived), health: query({ hp: mut(Health) }) }, ({ hits, health }) => {
  for(const { target, amount } of hits) { /* ... */ }
});

game.addSystem(OnDamageReceived, applyDamage);
```

- The system must declare `read()` of the triggering token. Otherwise `addSystem` throws, and it is usually a type error too (tokens with identical payload types are indistinguishable to the type checker).
- Handlers belong to `Update`: ordering, system sets, run conditions, ambiguity warnings and command flushing work as for any other `Update` system.
- A handler runs at most once per frame, and is not invoked while idle. `read()` returns everything pending when its turn starts, in send order. Each handler and each ordinary reader receives every event independently.
- Events sent before the handler's turn (including from `Startup`, `First`, `FixedUpdate` or earlier `Update` systems) arrive that frame. Events sent afterwards (later `Update` systems, fibers, `PostUpdate`, `Render`, `Last`) arrive next frame.
- A handler's own emissions of its triggering type arrive next frame, even if it calls `read()`, `isEmpty()` or `clear()` after sending, so dispatch never recurses. Handlers later in the order receive them the same frame.
- A batch is consumed when the run starts. If the handler throws or does not call `read()`, that batch is not delivered to it again.
- While a run condition is false, events stay pending. They are delivered once it turns true if still retained (two-frame buffers), otherwise they expire without a run.
- The batch limit applies only to the triggering event. Other `read()` parameters behave as usual, but only get read when the handler runs, so they can miss events. `changed()` filters cover everything since the last run.
- Hot reload keeps pending events when only the function body changes. Changing the trigger causes a full reset.

---

## 4. Time API (`partsandpatterns/time`)

Three distinct, cleanly separated clock views:
- **`RealTime` (`Real`):** Unscaled wall-clock `delta`, `elapsed`, `frameCount`.
- **`Time` (`Virtual` — default in `Update`):** Scaled frame `delta`, `elapsed`, `scale` (`>= 0`, supporting slow-mo `0..1` and fast-forward `> 1`), `pause()` / `unpause()`, plus composable scale tokens (`addScale` / `removeScale`).
- **`FixedTime` (`Fixed` — default in `FixedUpdate`):** Fixed `dt`, `tick`, `elapsed`, `overstep`, and interpolation fraction `alpha` (`0..1`).

Utilities:
- **`Timer`** (`once` | `repeating`, `tick(dt)`, `justFinished`, `finished`, `fraction`, `reset`).
- **`Stopwatch`** (`tick(dt)`, `elapsed`, `pause`, `unpause`, `reset`).

---

## 5. Fibers (`partsandpatterns/app`)

Fibers provide an imperative, coroutine-style scripting primitive for multi-frame sequences, **without** a dependency preamble and with **synchronous reads**:

```ts
const dash = (speed: number) =>
  fiber(function* (ctx) {
    const vel = ctx.require(Velocity);   // Velocity (throws if missing)
    const shield = ctx.get(Shield);      // Shield | undefined
    const input = ctx.resource(Input);   // Keyboard (throws if unregistered)

    ctx.hold(Dashing);                   // auto-removed on exit/cancel/error
    vel.x = input.axis(moveKeys).x * speed;
    yield* ctx.wait(0.2);
    vel.x = 0;
  });
```

### Design Rules
- **Synchronous reads:** `ctx.require`, `ctx.get`, `ctx.resource`, `ctx.optionalResource`, `ctx.emit`, and `ctx.commands` are plain synchronous calls. `yield*` is reserved strictly for suspension points (`wait`, `waitRealtime`, `nextFrame`, `until`, `waitUntil`, `race`, `all`, `await(promise)`).
- **Scoped cleanup:** `Scope` automatically releases `ctx.hold(tag)` tags, runs `ctx.onExit(...)` callbacks, cancels forked child fibers, and aborts `ctx.await(...)` signals on completion, cancellation, entity despawn, or thrown error.
- **Slots & conflict policies:** `fiberSlot({ onConflict: "ignore" | "replace" })` coordinates mutually exclusive fibers on an entity.
- **Schedule choice:** Fibers can be spawned on `FixedUpdate` (gameplay, default) or `Update` (smooth visual/UI tweens).
- **Zero per-tick allocation:** Reusable task scratch buffer in `FiberScheduler.step()`.

---

## 6. Error Handling & Failure Boundaries

Startup wiring errors (missing resources, plugin prerequisites, schedule cycles) **always throw loudly at `game.start()`**.

Runtime exceptions in systems, fibers, or deferred commands route through a configurable `ErrorHandler`:

```ts
createGame({
  onError: ErrorHandler.devOverlay, // or .rethrow (tests), .log, or custom (err, source) => void
});
```

- **Fiber throws:** `Scope.close()` always runs in `finally` (releasing held tags and aborting async signals), the fiber is cancelled, and `onError` is invoked.
- **System throws:** Aborts the remainder of that system for the current tick and invokes `onError` with `{ kind: "system", name, schedule }`.
- **Dev mode default:** Logs stack trace and pauses simulation while keeping the host window alive so the developer can fix and hot-reload.
- **Test mode default:** Rethrows immediately so unit tests fail loudly.
