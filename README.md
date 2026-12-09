# `partsandpatterns` Architecture Specification

`partsandpatterns` is a data-oriented, ECS-first game engine for TypeScript ("the Bevy of TypeScript") powered by an embeddable QuickJS runtime and an SDL3 native host.

## Linux preview

Install the `.tgz` asset from a [GitHub release](https://github.com/betterquestion/partsandpatterns/releases) with `bun add <asset-url>`. The package includes the native host for Linux x64 and requires a Vulkan driver. For a starting project, copy the `src` directory and config from [the basic example](./examples/basic), then run `bun run partsandpatterns` in your project.

## Specification Index

| Document | Scope |
| :--- | :--- |
| [ecs-and-app.md](./ecs-and-app.md) | ECS storage, Required Components, Scheduling, States, Events, Time, Fibers, Error Handling |
| [native-and-platform.md](./native-and-platform.md) | `quickjs-ng`, zero-copy native bulk systems, C↔TS ABI codegen, SDL3 ecosystem, `fetch`/HTTP, Hot-Reload |
| [math-assets-input.md](./math-assets-input.md) | `partsandpatterns/math`, Unified 3D `Transform` hierarchy, `AssetServer`/`Handle<T>`, Multi-device Input & Action Mapping |
| [rendering-and-subsystems.md](./rendering-and-subsystems.md) | ECS-driven Render Graph, WGSL shader pipeline, Audio, UI/Text, Physics, Animation, Scenes & Gizmos |

---

## Core Architectural Decisions (ADRs)

| Decision | Choice | Rationale |
| :--- | :--- | :--- |
| **JS Runtime** | `quickjs-ng` (no JIT) | Console-legal (PS/Xbox/Switch/iOS prohibit `W^X` JIT), tiny binary, deterministic memory, native `Promise`/`async`/`await`. |
| **Performance Model** | TS SoA ECS + Zero-Copy Native Bulk Systems | Gameplay logic runs in TypeScript; heavy per-entity bulk loops (transform propagation, culling, render extraction, physics, skinning) read/write the ECS's shared `ArrayBuffer` columns directly in C/C++. |
| **Packaging** | Single `partsandpatterns/*` core + optional `@partsandpatterns/<extra>` | Subpath exports (`partsandpatterns/ecs`, `partsandpatterns/render`, etc.) keep core lockstep-versioned and tree-shakable; heavy native addons (e.g., `@partsandpatterns/physics-3d`) install independently. |
| **Native Libraries** | SDL3 ecosystem + pure-C specialty libs | `SDL3`, `SDL3_shadercross`, `SDL3_image`, `SDL3_ttf`, `SDL3_mixer` keep OS/console porting unified; `libcurl`, `cgltf`, `Box2D v3`, `Box3D`, `Clay` fill non-SDL domains. |
| **Shader Language** | **WGSL** (compiled at build/dev time) | Modern, WebGPU-aligned; compiled via `naga` → SPIR-V / MSL / DXIL / HLSL on the dev machine so every desktop, mobile, and console target receives native shader bytecode. |
| **Transforms** | Unified 3D `Transform` + `GlobalTransform` | 2D lives on the XY plane using Z for depth/layering; one hierarchy system (`ChildOf`) serves 2D, 3D, and cameras. |
| **ECS Ergonomics** | `requires` (Required Components) + typed bundles | Prevents silent "missing sibling component" bugs and gives full IDE autocomplete for built-in options while staying 100% pure ECS underneath. |
| **Targets** | Desktop-first (Linux, Windows, macOS), console-safe ABI | All OS/hardware/network access sits behind thin platform capabilities so console SDK adapters drop in cleanly later. |

---

## Package & Module Topology

Core ships as a single package (`partsandpatterns`, with subpath exports) while enforcing strict one-way internal module boundaries via linter import rules:

```mermaid
flowchart TD
    math["partsandpatterns/math"]
    ecs["partsandpatterns/ecs"]
    app["partsandpatterns/app"]
    platform["partsandpatterns/platform"]
    assets["partsandpatterns/assets"]
    transform["partsandpatterns/transform"]
    input["partsandpatterns/input"]
    render["partsandpatterns/render"]
    audio["partsandpatterns/audio"]
    ui["partsandpatterns/ui"]
    diag["partsandpatterns/diagnostics"]

    ecs --> math
    app --> ecs
    app --> platform
    assets --> app
    transform --> app
    transform --> math
    input --> app
    input --> platform
    render --> app
    render --> assets
    render --> transform
    audio --> app
    audio --> assets
    audio --> transform
    ui --> app
    ui --> input
    ui --> render
    diag --> app
    diag --> render
```

### Optional Addon Packages (`@partsandpatterns/*`)
Heavy or specialized subsystems ship as separate packages depending only on `partsandpatterns` (and loading via the native plugin ABI when they include C/C++ libraries):
- `@partsandpatterns/physics-2d` (Box2D v3)
- `@partsandpatterns/physics-3d` (Box3D)
- `@partsandpatterns/net` (ENet / GameNetworkingSockets)
- `@partsandpatterns/editor` (Inspector, scene gizmos, profiler UI)

### Headless Invariant
Everything above `partsandpatterns/platform` (`math`, `ecs`, `app`, `transform`, `assets`, `input`, and game logic) **must run headless in unit tests** with zero native binary, window, or GPU required.

---

## Implementation Milestones

1. **M1 — Kernel & Runtime Foundation:** Generational `ecs`, `app` schedules/states/events/errors, multi-clock `time`, preamble-free `fibers`, `math` + `transform` hierarchy.
2. **M2 — Platform, Assets & Input:** Schema-generated C↔TS ABI, `quickjs-ng` host, `platform.fs` + `platform.http` (`fetch`), `AssetServer` + `Handle<T>`, Mouse/Keyboard/Gamepad/Text/ActionMap.
3. **M3 — ECS-Driven Renderer & WGSL Pipeline:** `naga` + `SDL3_shadercross` WGSL toolchain, Render Graph, `Camera3D`/`Camera2D`, `Mesh3D`, `Sprite`, multi-light PBR + shadows, mutable `Material` assets, `Gizmos` & `Diagnostics`.
4. **M4 — Audio, UI & Hot-Reload:** `SDL3_mixer` audio plugin, ECS UI tree + `Clay`/`Yoga` + `SDL3_ttf`, asset & system hot-reload in dev mode.
5. **M5 — Physics, Animation & Sample Games:** Native plugin ABI + `partsandpatterns.config.ts` loading, `@partsandpatterns/physics-2d` (Box2D v3) & `@partsandpatterns/physics-3d` (Box3D), `partsandpatterns/animation` (easing, Fiber tweens, 2D sprites, 3D glTF skeletal/keyframe), playable 2D & 3D sample games. *(Scenes & serialization deferred.)*

---

## North-Star Example

This minimal game defines the target ergonomics for M1–M3:

```ts
import { Component, createGame, DefaultFeatures, mut, query, Startup, system, Update } from "partsandpatterns";
import { AssetServer } from "partsandpatterns/assets";
import { Color, Quat } from "partsandpatterns/math";
import { camera3D, DirectionalLight, Mesh, Mesh3D, MeshMaterial, StandardMaterial } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";

const Spin = Component.Tag("Spin");

const setup = system({ assets: AssetServer, commands: Commands }, ({ assets, commands }) => {
  commands.spawn(
    ...camera3D({
      transform: Transform.fromXYZ(0, 3, 6).lookingAt(0, 0, 0),
      projection: { type: "perspective", fovY: 0.75 },
      bloom: { intensity: 0.25 },
      tonemapping: "aces",
    }),
  );

  commands.spawn(
    DirectionalLight({ color: Color.srgb(1, 0.96, 0.9), illuminance: 10_000, shadows: true }),
    Transform.lookingAt(-0.4, -1, -0.5),
  );

  commands.spawn(
    Spin,
    Mesh3D({ mesh: assets.load(Mesh, "models/cube.glb#Mesh0") }),
    MeshMaterial({ material: assets.add(StandardMaterial({ baseColor: Color.hex(0x3b82f6), roughness: 0.4 })) }),
  );
});

const rotate = system(
  { time: Time, spinners: query({ transform: mut(Transform) }).where(Spin) },
  ({ time, spinners }) => {
    for (const [, { transform }] of spinners) {
      transform.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], time.delta));
    }
  },
);

export default createGame()
  .use(DefaultFeatures)
  .addSystem(Startup, setup)
  .addSystem(Update, rotate);
```

---

## Explicit Non-Goals (Early Milestones)

- **No JIT JS runtime:** Do not introduce V8/JSC/Node-only APIs into the game runtime; console portability requires `quickjs-ng` (no JIT).
- **No dynamic system add/remove after `game.start()`:** Control runtime execution via `States`, `runIf`, empty queries, and `Fibers`.
- **No visual GUI editor in M1–M4:** Focus on code-first ergonomics, `Gizmos`, `Diagnostics`, and hot-reload first; an editor belongs in `@partsandpatterns/editor` later.
- **No Web/WebGPU backend until desktop stabilizes:** Keep `partsandpatterns/platform` backend-agnostic so a web target remains possible, without blocking desktop delivery.
- **No hand-authored SPIR-V/MSL/DXIL:** All shaders are authored in WGSL and compiled by the toolchain.
