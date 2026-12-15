# API & Ergonomics Proposals

API and type-safety improvements for `partsandpatterns`. All 8 proposals below have been implemented.

| Proposal | Status | Summary |
| :--- | :--- | :--- |
| [Class-Based Plugins](./class-based-plugins.md) | Implemented | Replace string-named plugin objects with an abstract `Plugin` class whose constructor serves as identity and powers `static requires`. |
| [Branded Schedules & `partsandpatterns/app/schedule`](./schedules-subpath-and-branding.md) | Implemented | Brand `ScheduleKey`, export schedules from `partsandpatterns/app/schedule`, and align `FiberSpawnOptions.schedule`. |
| [Bundle Support in `commands.spawn`](./spawn-bundles.md) | Implemented | Accept nested component arrays/bundles directly in `commands.spawn(...)` without spread syntax. |
| [Value + Type Parity](./value-and-type-parity.md) | Implemented | Make built-in resource & component tokens usable as both runtime values and TypeScript types (plus `Mutable<T>`). |
| [TypeScript-Enforced `mut(...)`](./typed-mut-enforcement.md) | Implemented | Enforce read-only access on non-`mut` resources and ECS component views via `defineResource<TWrite, TRead>` without breaking valid existing code. |
| [Default Resource Initialization](./default-resource-init.md) | Implemented | Allow initializing resources from `defaultFactory` without `DemoState.defaultFactory!()`. |
| [Direct Action Resources](./direct-action-resources.md) | Implemented | Allow `createActionResource(...)` results to be passed directly to `.use(...)` and `system(...)`. |
| [`AudioBus` Class](./audio-bus-class.md) | Implemented | Replace raw `string` audio bus names with an `AudioBus` class rooted at `AudioBus.Master` for user-defined hierarchical buses. |

## Deferred / Explicitly Kept As-Is

- **Automatic asset unloading** (tagging `handle(AssetType)` + ref-counting or periodic sweep with a grace period): noted for future exploration, not yet scoped.
- **Tag components bare vs. called (`CastShadows` / `CastShadows()`)**: intentionally kept as-is, since tags are empty components and components are called with initial arguments.
