# `partsandpatterns` Architecture Specification

`partsandpatterns` is a data-oriented, ECS-first game engine for TypeScript ("the Bevy of TypeScript") powered by an embeddable QuickJS runtime and an SDL3 native host.

## Linux preview

Install the `.tgz` asset from a [GitHub release](https://github.com/betterquestion/partsandpatterns/releases) with `bun add <asset-url>`. The package includes the native host for Linux x64 and requires a Vulkan driver. For a starting project, copy the `src` directory and config from [the basic example](./examples/basic), then run `bun run partsandpatterns` in your project.

Optional add-ons have their own releases on the same page: [`upscaling`](./packages/upscaling), [`physics-2d`](./packages/physics-2d) and [`physics-3d`](./packages/physics-3d). Each release says which versions of `partsandpatterns` it works with.

## Specification Index

| Document | Scope |
| :--- | :--- |
| [ecs-and-app.md](./.docs/ecs-and-app.md) | ECS storage, Required Components, Scheduling, States, Events, Time, Fibers, Error Handling |
| [native-and-platform.md](./.docs/native-and-platform.md) | `quickjs-ng`, zero-copy native bulk systems, C↔TS ABI codegen, SDL3 ecosystem, `fetch`/HTTP, Hot-Reload |
| [math-assets-input.md](./.docs/math-assets-input.md) | `partsandpatterns/math`, Unified 3D `Transform` hierarchy, `AssetServer`/`Handle<T>`, Multi-device Input & Action Mapping |
| [rendering-and-subsystems.md](./.docs/rendering-and-subsystems.md) | ECS-driven Render Graph, WGSL shader pipeline, Audio, UI/Text, Physics, Animation, Scenes & Gizmos |

---

## Core Architectural Decisions (ADRs)

| Decision | Choice | Rationale |
| :--- | :--- | :--- |
| **JS Runtime** | `quickjs-ng` (no JIT) | Console-legal (PS/Xbox/Switch/iOS prohibit `W^X` JIT), tiny binary, deterministic memory, native `Promise`/`async`/`await`. |
| **Performance Model** | TS SoA ECS + Zero-Copy Native Bulk Systems | Gameplay logic runs in TypeScript; heavy per-entity bulk loops (transform propagation, culling, render extraction, physics, skinning) read/write the ECS's shared `ArrayBuffer` columns directly in C/C++. |
| **Packaging** | Single `partsandpatterns/*` core + optional `@partsandpatterns/<extra>` | Subpath exports (`partsandpatterns/ecs`, `partsandpatterns/render`, etc.) keep core lockstep-versioned and tree-shakable; heavy native addons (e.g., `@partsandpatterns/physics-3d`) install independently. |
| **Native Libraries** | SDL3 + pure-C specialty libs (shipped) & planned extensions | Shipped host (`packages/native/CMakeLists.txt`): `quickjs-ng`, `SDL3`, `SDL3_image` (STB PNG/JPG/BMP/TGA), `cgltf`, and optional `libcurl`, plus in-tree `SDL_AudioStream` audio mixing and ECS UI/bitmap text. Shipped physics plugins: `Box2D v3` and `Box3D`. Planned: `SDL3_shadercross`, `SDL3_ttf`, `SDL3_mixer`, `Clay`. |
| **Shader Language** | **WGSL** (compiled at build/dev time) | The build embeds SPIR-V, MSL and DXIL variants. SDL selects the supported format at startup. |
| **Transforms** | Unified 3D `Transform` + `GlobalTransform` | 2D lives on the XY plane using Z for depth/layering; one hierarchy system (`ChildOf`) serves 2D, 3D, and cameras. |
| **ECS Ergonomics** | `requires` (Required Components) + typed bundles | Prevents silent "missing sibling component" bugs and gives full IDE autocomplete for built-in options while staying 100% pure ECS underneath. |
| **Targets** | Desktop-first (Linux, Windows, macOS), console-safe ABI | All OS/hardware/network access sits behind thin platform capabilities so console SDK adapters drop in cleanly later. |

### Native Dependencies (Shipped vs. Planned)

| Component | Status | Where / Notes |
| :--- | :--- | :--- |
| `quickjs-ng` (v0.9.0) | Shipped | Fetched & statically linked in `packages/native/CMakeLists.txt` |
| `SDL3` (3.4.22) | Shipped | Fetched & statically linked in `packages/native/CMakeLists.txt` (window, GPU, input, `SDL_AudioStream`) |
| `SDL3_image` (3.2.6) | Shipped | Fetched & statically linked in `packages/native/CMakeLists.txt` (built-in STB PNG/JPG/BMP/TGA decoders) |
| `cgltf` (v1.9) | Shipped | Header-only glTF 2.0 / GLB parser fetched in `packages/native/CMakeLists.txt` |
| `libcurl` | Shipped (optional) | Discovered via `find_package(CURL QUIET)` in `packages/native/CMakeLists.txt` for native HTTP |
| `naga` CLI | Shipped (build tool) | Translates WGSL into SPIR-V and GLSL in `packages/native/scripts/compile-shaders.ts` |
| `Box2D v3` (v3.1.1) | Shipped (addon) | Fetched & linked in `packages/physics-2d/CMakeLists.txt` (`@partsandpatterns/physics-2d`) |
| `Box3D` (v0.1.0) | Shipped (addon) | Fetched & linked in `packages/physics-3d/CMakeLists.txt` (`@partsandpatterns/physics-3d`) |
| glslang, SPIRV-Cross, DXC | Shader regeneration tools | Convert the built-in shaders to Vulkan, Metal and Direct3D 12 formats. |
| `SDL3_ttf` | Planned | TrueType/OpenType text shaping (current UI uses an in-tree bitmap font renderer in `packages/core/src/ui/`) |
| `SDL3_mixer` | Planned | Codec/streaming audio mixer (current audio uses an in-tree `SDL_AudioStream` mixer in `packages/native/src/audio_mixer.c`) |
| `Clay` | Planned | Native C UI layout engine (current UI uses an in-tree TypeScript flexbox layout engine in `packages/core/src/ui/`) |

---

## Package & Module Topology

Core ships as a single package (`partsandpatterns`, with subpath exports) while enforcing strict one-way internal module boundaries via `scripts/check-boundaries.ts` (`ALLOWED_DEPS`):

```mermaid
flowchart TD
    math["partsandpatterns/math"]
    ecs["partsandpatterns/ecs"]
    time["partsandpatterns/time"]
    platform["partsandpatterns/platform"]
    native["partsandpatterns/native"]
    cli["partsandpatterns/cli"]
    app["partsandpatterns/app"]
    transform["partsandpatterns/transform"]
    assets["partsandpatterns/assets"]
    input["partsandpatterns/input"]
    render["partsandpatterns/render"]
    audio["partsandpatterns/audio"]
    ui["partsandpatterns/ui"]
    animation["partsandpatterns/animation"]
    diag["partsandpatterns/diagnostics"]

    ecs --> math
    time --> ecs
    platform --> ecs
    native --> platform
    cli --> native
    app --> ecs
    app --> time
    app --> platform
    transform --> app
    transform --> math
    transform --> platform
    assets --> app
    assets --> platform
    input --> app
    input --> math
    input --> platform
    render --> app
    render --> assets
    render --> transform
    render --> platform
    audio --> app
    audio --> assets
    audio --> transform
    audio --> platform
    ui --> app
    ui --> input
    ui --> render
    ui --> transform
    ui --> platform
    animation --> app
    animation --> time
    animation --> assets
    animation --> transform
    animation --> render
    diag --> app
    diag --> time
    diag --> render
    diag --> platform
    diag --> input
    diag --> ui
    diag --> transform
```

*(Note: `cli` provides the `partsandpatterns` CLI binary and the `partsandpatterns/config` subpath export. Transitive `ecs`/`math` edges permitted by `ALLOWED_DEPS` in `scripts/check-boundaries.ts` are omitted where implied by `app` for readability.)*

### Optional Addon Packages (`@partsandpatterns/*`)
Heavy or specialized subsystems ship as separate packages depending only on `partsandpatterns` (and loading via the native plugin ABI when they include C/C++ libraries):
- `@partsandpatterns/physics-2d` (Box2D v3) — shipped in `packages/physics-2d`
- `@partsandpatterns/physics-3d` (Box3D) — shipped in `packages/physics-3d`
- `@partsandpatterns/net` (ENet / GameNetworkingSockets) — planned
- `@partsandpatterns/editor` (Inspector, scene gizmos, profiler UI) — planned

### Headless Invariant
Everything outside the native host adapters (`platform/native-host.ts`, `native`, and `cli`) — including `math`, `ecs`, `time`, `app`, `transform`, `assets`, `input`, `render`, `audio`, `ui`, `animation`, `diagnostics`, and game logic — **must run headless in unit tests** with zero native binary, window, or GPU required.

---

## Implementation Milestones

1. **M1 — Kernel & Runtime Foundation:** Generational `ecs`, `app` schedules/states/events/errors, multi-clock `time`, preamble-free `fibers`, `math` + `transform` hierarchy.
2. **M2 — Platform, Assets & Input:** Schema-generated C↔TS ABI, `quickjs-ng` host, `platform.fs` + `platform.http` (`fetch`), `AssetServer` + `Handle<T>`, Mouse/Keyboard/Gamepad/Text/ActionMap.
3. **M3 — ECS-Driven Renderer & WGSL Pipeline:** WGSL → SPIR-V, MSL and DXIL toolchain, Render Graph, `Camera3D`/`Camera2D`, `Mesh3D`, `Sprite`, multi-light PBR + shadows, mutable `Material` assets, `Gizmos` & `Diagnostics`.
4. **M4 — Audio, UI & Hot-Reload:** In-tree `SDL_AudioStream` audio plugin (`SDL3_mixer` planned), ECS UI tree + in-tree layout/bitmap text (`Clay` / `SDL3_ttf` planned), asset & system hot-reload in dev mode.
5. **M5 — Physics, Animation & Sample Games:** Native plugin ABI + `partsandpatterns.config.ts` loading, `@partsandpatterns/physics-2d` (Box2D v3) & `@partsandpatterns/physics-3d` (Box3D), `partsandpatterns/animation` (easing, Fiber tweens, 2D sprites, 3D glTF skeletal/keyframe), playable 2D & 3D sample games. *(Scenes & serialization deferred.)*

---

## Examples

### Build Prerequisites (from a source checkout)

1. Install workspace dependencies: `bun install`
2. Build the native host: `bun run build:native`
   - Requires **CMake 3.22+**, a **C11** compiler, **zlib** development headers, the **`naga` CLI** (`cargo install naga-cli --locked`), and a **Vulkan driver** at runtime.
3. Build the physics plugins (for examples using `@partsandpatterns/physics-2d` or `@partsandpatterns/physics-3d`): `bun run build:physics`
   - Requires a **C11** compiler (Box2D v3) and a **C17** compiler (Box3D).
   - Alternatively, run `bun run build` to build the native host, both physics plugins, and typecheck `partsandpatterns` in one command.

### Rebuilding the built-in shaders

Games can [import WGSL graphics and compute shaders](./.docs/rendering-and-subsystems.md#wgsl-shader-pipeline) and use them with `CustomMaterial` and `ComputePass`. The Linux x64 release includes Naga, `glslangValidator` and `spirv-cross` for local Vulkan runs. Source checkouts use the same tools from PATH. Direct3D 12 and portable builds also require `dxc`.

To pack a Linux release locally, stage the three executable files as `naga`, `glslangValidator` and `spirv-cross` in `packages/native/build/shader-tools/` alongside their license notices named `<executable>.txt`. The Linux release workflow stages them before `bun run pack:linux`. Exported games do not include these tools.

### Releasing

Core and each add-on have their own version. From an up-to-date `main` with passing CI, release one of them:

```sh
bun release core patch
bun release physics-2d 0.2.0-alpha.1
```

The second argument is `patch`, `minor`, `major` or an exact version. `patch` and `minor` turn `0.1.0-alpha.9` into `0.1.0`. Add `--dry-run` to see what would happen.

The command commits the new version and pushes it with a tag, `v1.2.3` for core and `physics-2d@1.2.3` for an add-on. The tag starts the release workflow, which tests the package together with the published versions of the others before creating its GitHub release.

Add-ons declare the core versions they accept in `peerDependencies`. Releasing an add-on sets this to the current core version and newer compatible ones. If a core release would leave a published add-on behind, the command stops unless you pass `--allow-incompatible`.

Normal builds use the checked-in shader variants after checking the source and output hashes. To change engine WGSL, put Naga 31.0.1, `glslangValidator`, `spirv-cross` and `dxc` on PATH and run `bun packages/native/scripts/compile-shaders.ts --force`. Commit the regenerated header with the source. The GLSL fragment step pairs WGSL textures with samplers and keeps SDL's descriptor sets. Inspect intermediate files in `packages/native/dist/shaders/` if a binding fails. Linux tests exercise Vulkan. Metal and DXIL runtime testing needs the corresponding platform.

Mesh textures repeat and use mipmaps with trilinear filtering and 4× anisotropy. Atlas sprites clamp to their region's texel centers at level zero to avoid neighboring tiles bleeding in. UI uses nearest filtering. Per-camera shadows use a sampled depth attachment and skip the pass without casters.

See [environment lighting, shadow maps and MSAA](./.docs/rendering-and-subsystems.md#environment-lighting) for a camera setup and an interactive lighting demo.

### Exporting a game

From a game project, run **`bun run partsandpatterns build`**. Ship the contents of `dist/` together. The executable contains the game JavaScript and launch settings. Assets live in `data/game-000.pak` by default, with more files as needed. Projects with native plugins also get a `plugins/` folder. Players can launch the executable from any working directory without Bun, Node or game sources. They still need the host platform's system libraries and graphics driver.

Build on the target platform with a matching host and plugins. The published package currently targets Linux x64. Cross-compilation, signing and installers are outside this command. Use `run` or `dev` for loose assets and development saves.

All export settings are optional. For example, in `partsandpatterns.config.ts`:

```ts
import { defineConfig } from "partsandpatterns/config";

export default defineConfig({
  title: "Island Hopper",
  build: {
    name: "IslandHopper",
    assets: {
      maxPackSize: "512MB",
      compression: "deflate",
      packs: {
        music: ["audio/music/**"],
        levels: ["levels/**"]
      }
    }
  }
});
```

- `build.name` defaults to a portable version of the title or package name. Choose a stable name before shipping. It identifies the per-user SDL preferences directory under `partsandpatterns` where the game writes saves. Changing it changes the save location. Use up to 80 ASCII letters, digits, hyphens or underscores.
- Asset paths stay relative to `assetsDir` (default `assets/`). The first matching group wins. Use lowercase group names with digits, hyphens or underscores. Unmatched files use `game`. Symbolic links are rejected.
- The default target is 1 GiB. Supply bytes or a size such as `"512MB"` in binary units, up to 2 GiB minus one byte. Files larger than the target get their own pack. The engine currently reads individual assets up to 256 MiB. Compression defaults to `"none"`. Optional `"deflate"` keeps compressed bytes only when smaller.
- Keep `.cache/partsandpatterns/pack-layout.json` between releases to preserve pack assignments, including on CI. To start fresh, clear the generated output and layout together. The manifest stays out of the shipment. Publish the executable together with changed packs because it records their index checksums. Unchanged packs can be reused. CRC32 checks detect accidental corruption and provide no authentication.
- The launcher loads indexes at startup and checks each asset when read. A missing or mismatched pack stops startup. Extra packs are ignored. For a smoke test, build with `--summary` and launch the exported executable with `--frames 3`.

### Committed Examples

| Example | Command | Prerequisites | Highlights |
| :--- | :--- | :--- | :--- |
| [basic](./examples/basic) | `bun run example:basic` | `build:native` | 3D spinning cube hierarchy, PBR lighting/shadows, orbit camera, Fibers, gizmos |
| [solar-system](./examples/solar-system) | `bun run example:solar-system` | `build:native` | Hierarchical `ChildOf` orbital transforms, time controls, orbital gizmos |
| [sprites-2d](./examples/sprites-2d) | `bun run example:sprites-2d` | `build:native` | 2D `Camera2D` sprites, `ActionMap` input, fixed-timestep movement, Fibers |
| [materials-gallery](./examples/materials-gallery) | `bun run example:materials-gallery` | `build:native` | PBR metallic/roughness sphere grid, `State` lighting moods (`OnEnter`), dynamic accent light |
| [ui-audio](./examples/ui-audio) | `bun run example:ui-audio` | `build:native` | Interactive ECS UI layout/buttons/text and procedural + spatial audio |
| [platformer-2d](./examples/platformer-2d) | `bun run example:platformer-2d` | `build:native`, `build:physics` | 2D platformer using `@partsandpatterns/physics-2d` (Box2D v3), sprite animations, audio |
| [marble-3d](./examples/marble-3d) | `bun run example:marble-3d` | `build:native`, `build:physics` | 3D marble arena using `@partsandpatterns/physics-3d` (Box3D), 3D keyframe animation, spatial audio |
| [match-3](./examples/match-3) | `bun run example:match-3` | `build:native` | 2D Match-3 puzzle game with bundled Kenney sprites, UI, easing animations, audio |
| [rally-racer-3d](./examples/rally-racer-3d) | `bun run example:rally-racer-3d` | `build:native` | 3D rally racer with bundled Kenney GLB models, HUD UI, spatial audio |
| [island-hopper-3d](./examples/island-hopper-3d) | `bun run example:island-hopper-3d` | `build:native`, `build:physics` | 3D platformer with bundled Kenney GLB models, `@partsandpatterns/physics-3d` (Box3D), Fibers, UI |

---

## North-Star Example

The `DefaultFeatures` bundle registers assets, transforms, input, animation, rendering, audio, UI and diagnostics. Physics addons are optional. Register individual features instead for a smaller setup.

```ts
import { DefaultFeatures } from "partsandpatterns";
import { createGame, Startup, system, Update } from "partsandpatterns/app";
import { AssetServer } from "partsandpatterns/assets";
import { Commands, Component, mut, query } from "partsandpatterns/ecs";
import { Color, Quat } from "partsandpatterns/math";
import {
  camera3D,
  createCubeMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  StandardMaterial
} from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";

const Spin = Component.Tag("Spin");

const setup = system({ assets: AssetServer, commands: Commands }, ({ assets, commands }) => {
  commands.spawn(
    camera3D({
      transform: Transform.fromXYZ(0, 3, 6).lookingAt(0, 0, 0),
      projection: { type: "perspective", fovY: 0.75 },
      bloom: { intensity: 0.25 },
      tonemapping: "aces"
    })
  );

  commands.spawn(
    DirectionalLight({ color: Color.srgb(1, 0.96, 0.9), illuminance: 10_000, shadows: true }),
    Transform.lookingAt(-0.4, -1, -0.5)
  );

  commands.spawn(
    Spin,
    Mesh3D({ mesh: assets.add(Mesh, createCubeMesh(1.4)) }),
    MeshMaterial({
      material: assets.add(Material, StandardMaterial({ baseColor: Color.hex(0x3b82f6), roughness: 0.4 }))
    })
  );
});

const rotate = system(
  { time: Time, spinners: query({ transform: mut(Transform) }).where(Spin) },
  ({ time, spinners }) => {
    for(const row of spinners) {
      row.transform.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], time.delta));
    }
  }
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

## Debugging and profiling

`partsandpatterns run` and `dev` translate QuickJS stack frames on stderr back to TypeScript locations. Unmapped frames keep their generated locations.

Use `partsandpatterns run --frames 60 --screenshot frame.png` to save the last rendered window frame as a PNG. The path is relative to the directory where you invoke the CLI. Both `run` and `dev` support capture on normal exit, including without a frame limit. Capture requires a working GPU backend and a window camera. Missing frames and write failures return a nonzero exit code.

Run `partsandpatterns run --profile --frames 300` in a game project to save the last 120 frames on normal shutdown. Open `.partsandpatterns-save/profile.trace.json` in Perfetto. A configured save directory overrides that location. The file is replaced on the next capture. A full hot-reload reset starts a fresh history.

For programmatic capture, import `Profiler` from `partsandpatterns/diagnostics`, create `const profiler = new Profiler({ history: 240 })` and call `game.use(profiler)` before startup. Read `profiler.latest`, `profiler.snapshot()` or `profiler.toTrace()`. Profiling is off by default. Frames record elapsed CPU wall time inside Game.frame, including waits. Schedules include systems and command flushing. Render nodes measure CPU submission. Nested spans overlap, so avoid summing them. Each frame keeps up to 2,048 spans by default and reports dropped spans.

The snapshot and trace include current ECS archetype counts, capacity and allocated bytes for entity IDs, change ticks and typed fields. Managed slots are counted separately because their JavaScript objects vary in size.

On Vulkan devices with graphics queue timestamps, the profiler also captures GPU pass durations. Look for `GPU Main (ms)`, `GPU Shadow (ms)` and post-processing counters. These durations are grouped by pass name and attributed to the submitting CPU frame. GPU and CPU clocks are independent. In-memory `gpuPasses` samples arrive asynchronously and can be absent on unsupported devices, while work is in flight or when all four query pools are busy. Saving a trace waits for outstanding captures.

The optional adapter is specific to the pinned SDL Vulkan backend. Configure CMake with `-DPP_VULKAN_TIMESTAMPS=OFF` to use stock SDL without device measurements. Run `PP_TEST_VULKAN=1 bun test packages/core/test/profiler.test.ts` on a Vulkan display to exercise timestamp capture.

### Live overlay

Use `partsandpatterns dev --profile-hud` or `partsandpatterns run --profile-hud` in games with input and rendering enabled. This installs UI and profiling, and saves the same trace as `--profile`. Press F3 to hide or show the overlay without stopping capture. In code, use `game.use(DefaultFeatures).use(ProfilerHud)` with `ProfilerHud` imported from `partsandpatterns/diagnostics`.

The panel samples the last 30 captured frames, showing CPU frame time, summed GPU passes when available, and the three most expensive system names by average time per frame. The FPS readout uses the game's real-time delta. The overlay itself adds UI work and entities. Use plain `--profile` for measurements without the overlay.
