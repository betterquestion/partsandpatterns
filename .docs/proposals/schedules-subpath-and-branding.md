# Branded `ScheduleKey` & `partsandpatterns/app/schedule`

## Problem

1. `ScheduleKey` is currently an unbranded `string` alias (`export type ScheduleKey = string`), so `game.addSystem("Updte", mySystem)` typechecks cleanly and silently never runs.
2. Importing bare constants like `First`, `Last`, or `Render` directly from `"partsandpatterns/app"` lacks context — at the call site they don't obviously look like schedule names.
3. `FiberSpawnOptions.schedule` uses lowercase `"update" | "fixed"` strings rather than the schedule constants.

## Proposed Design

### 1. Brand `ScheduleKey`
Give `ScheduleKey` a nominal brand so arbitrary strings are rejected by TypeScript without using TypeScript `enum`s:

```ts
declare const SCHEDULE_KEY_BRAND: unique symbol;
export type ScheduleKey = string & { readonly [SCHEDULE_KEY_BRAND]: true };
```

`OnEnter(stateDef, value)` and `OnExit(stateDef, value)` continue to return `ScheduleKey`.

### 2. Dedicated `partsandpatterns/app/schedule` Subpath Export
Export all schedule keys (`PreStartup`, `Startup`, `PostStartup`, `First`, `PreUpdate`, `FixedFirst`, `FixedPreUpdate`, `FixedUpdate`, `FixedPostUpdate`, `FixedLast`, `Update`, `PostUpdate`, `Render`, `Last`, `OnEnter`, `OnExit`) from `partsandpatterns/app/schedule`:

```ts
// Namespace style:
import * as Schedule from "partsandpatterns/app/schedule";
game.addSystem(Schedule.Update, mySystem);

// Or named imports:
import { Startup, Update } from "partsandpatterns/app/schedule";
game.addSystem(Update, mySystem);
```

Keep `.addSystem(schedule, sys)` as the single registration API (no `.onStartup()` / `.onUpdate()` wrapper methods).

### 3. Align `FiberSpawnOptions.schedule`
Allow passing `Update` / `FixedUpdate` schedule keys in `fibers.spawn(..., { schedule: Update })` instead of lowercase `"update" | "fixed"` strings.
