# Native Host, QuickJS Boundary, Platform Capabilities & Hot-Reload

---

## 1. Runtime & Performance Boundary

### `quickjs-ng`
- Embed **`quickjs-ng`** (actively maintained C QuickJS fork with modern ES features and clean CMake support).
- **No JIT:** Guarantees compatibility with console platforms (PlayStation, Xbox, Nintendo Switch) and iOS where `W^X` JIT memory is prohibited.
- **Microtask draining:** After each script frame and when background native tasks complete (HTTP, asset decoding), the host drains `JS_ExecutePendingJob`.

### Zero-Copy Native Bulk Systems
The TypeScript ECS is the single source of truth. To maintain 60–120fps headroom without a JIT, heavy engine systems operate directly on the ECS's SoA `TypedArray` columns in C/C++ via `JS_GetArrayBuffer`:

| Workload | Runs In | Boundary Pattern |
| :--- | :--- | :--- |
| Gameplay systems, AI, UI logic, Fibers, States | TypeScript (`quickjs-ng`) | Normal ECS queries & cursors |
| Transform hierarchy propagation (`GlobalTransform`) | Native C (optional fast path) | Shared `Float32Array` column buffers + parent index buffer |
| Frustum culling, draw sorting, uniform packing | Native C | Batched `ArrayBuffer` render extraction |
| Physics stepping & broadphase | Native C (Box2D v3 / Box3D) | Bulk sync of `Transform` / `Velocity` buffers |
| Audio decoding, mixing & spatialization | Native C (`SDL3_mixer` thread) | Asynchronous command ring buffer |
| Asset decoding & HTTP (`fetch`) | Native worker threads | Async completion queue → JS `Promise` resolution |

---

## 2. Schema-Generated C ↔ TS ABI

All native capabilities, events, and binary buffer layouts are declared in a **single ABI schema** and code-generated into:
1. C header structs, enum constants, and capability registration helpers (`generated/abi.h`).
2. Typed TypeScript capability tokens, event descriptors, and `DataView`/`TypedArray` encoders (`generated/abi.ts`).

Generated ABI files are never edited by hand, preventing drift between the TypeScript core, the native host, and optional `@partsandpatterns/*` native plugins.

---

## 3. Native Library Stack

Stay inside the **SDL3 ecosystem** wherever an official satellite exists (simplifying CMake, codecs, and console porting), and mix in pure-computation C/C++ libraries only where SDL has no equivalent:

| Domain | Library | Role |
| :--- | :--- | :--- |
| Windowing, Input, Gamepad, GPU, Base I/O | **SDL3** | Core OS/hardware abstraction (`SDL_GPU`, `SDL_AppCallbacks`) |
| Shader Cross-Compilation | `naga`, `glslangValidator`, `spirv-cross`, `dxc` (build-time) | WGSL → SPIR-V / MSL / DXIL / HLSL |
| Image Decoding | **SDL3_image** | PNG, JPEG, WebP, AVIF |
| Typography / Text Shaping | **SDL3_ttf** | FreeType + HarfBuzz (kerning, Unicode, RTL) |
| Audio Mixing & Codecs | **SDL3_mixer** | WAV/OGG Vorbis/MP3/FLAC, tracks, buses, spatial effects |
| HTTP / HTTPS (`fetch`) | **libcurl** (`curl_multi`) | Single-API async HTTP/TLS on desktop/mobile; thin C interface for console SDK swap |
| 3D Models | **cgltf** | Header-only C glTF 2.0 / GLB parser |
| 2D Physics (optional addon) | **Box2D v3** | C, multithreaded 2D rigidbodies & queries |
| 3D Physics (optional addon) | **Box3D** | Pure C17 3D rigidbodies, joints, SIMD solver & queries |
| UI Layout | **Clay** (C) or **Yoga** (C++) | Flexbox layout engine |

### C / C++ Toolchain Boundary & Reproducibility
- **Core host & plugin ABI:** Written in **pure C (C11)** with a strict `extern "C"` plugin ABI so bindings remain tiny, portable, and easy to link on every desktop and console toolchain.
- **C++ isolation:** C++20 is permitted only inside self-contained optional addons (e.g., Jolt Physics, Yoga) and never leaks across the host C ABI.
- **Reproducible native dependencies:** Pin exact commits/versions via CMake `FetchContent` (or vendored submodules) so Linux, Windows, and macOS builds reproduce identically in CI without system-installed library drift.

---

## 4. Platform Capability Contracts (`partsandpatterns/platform`)

`partsandpatterns/platform` defines host-agnostic capability tokens and events. Core TypeScript code never references SDL directly:

| Capability | Purpose |
| :--- | :--- |
| `Application` | Lifecycle phases (`active`, `backgrounding`, `suspended`, `resuming`, `terminating`), memory pressure, quit control |
| `Windowing` / `CreateWindow` | Multi-window creation, resize, fullscreen, focus, cursor modes (`visible`/`hidden`/`locked`/`confined`), close requests |
| `Presentation` | Surfaces, pixel/logical size, DPI scale, safe areas, render resolution scaling |
| `Gpu` | SDL3 GPU device, buffers, textures, samplers, pipelines, render passes, batched draw submission |
| `Input` | Raw keyboard (scancode + keycode), mouse, gamepad, touch, and UTF-8 text/IME event stream |
| `Filesystem` | Sandboxed read-only asset root + writable user save-data directory (`SDL_GetPrefPath`) |
| `Http` | Thin async HTTP interface (`request`, `poll`, `cancel`) backing Web-standard `fetch(url, init)` |
| `Audio` | Audio device, clip/stream loading, playback instances, buses, listener/emitter transforms |

### Async `fetch` Integration
```ts
// Works directly in async functions or inside Fibers with automatic AbortSignal cleanup:
const loadNews = fiber(function* (ctx) {
  const res = yield* ctx.await((signal) =>
    fetch("https://my-game.com/api/news", { signal })
  );
  const items = yield* ctx.await(() => res.json());
  ctx.resource(MenuState).news = items;
});
```
- The native host executes `libcurl` requests on a background worker thread (never stalling `SDL_AppIterate`).
- Each frame, completed responses resolve their JS Promises and drain microtasks.
- On consoles, only the thin `Http` C backend (`http_request`, `http_poll`, `http_cancel`) is swapped to the platform SDK (`sceHttp`, `WinHTTP`, etc.).

---

## 5. Native Plugin Loader

Optional native addons (`@partsandpatterns/physics-2d`, `@partsandpatterns/physics-3d`, `@partsandpatterns/net`, etc.) register capabilities at host startup through a versioned C ABI:
- **Desktop targets:** Load configured shared libraries at launch and invoke `parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api)`. The loaded set stays fixed for the lifetime of the process.
- **Console / static targets:** Link the same plugin C/C++ modules at build time via a generated static registry.
- TypeScript `Feature` wrappers look up native capabilities identically in both modes, failing cleanly at `game.start()` if a required native capability is missing or version-mismatched.

---

## 6. Hot-Reload as a Core Invariant

Designed into the dev workflow from day one:

1. **Asset Hot-Reload:**
   - The dev CLI watches the project's `assets/` directory (textures, `.wgsl` shaders, `.glb` models, `.ttf` fonts, audio).
   - On file change, shaders recompile automatically and `AssetServer` reloads the underlying GPU/audio resource **in place behind the existing `Handle<T>` ID**. Zero JS restart required.
2. **System / Script Hot-Reload:**
   - Because game state lives in data-oriented ECS `World` tables and `Resources` rather than tangled class instances, dev mode rebuilds the game bundle, evaluates the updated module, and swaps the registered system function pointers in the active schedule while preserving `World`, `Resources`, and `Assets`.
   - Active `Fiber` iterators cleanly cancel (running `Scope` cleanup) on script reload; new fibers run the updated code immediately.
   - If a reloaded system throws, `ErrorHandler.devOverlay` pauses the tick and displays the error until the next save fixes it.

---

## 7. CLI & Game Project Contract

### Expected Project Layout
```text
my-game/
├── partsandpatterns.config.ts   # Window defaults, native plugins, target profiles
├── assets/            # Source assets (PNG, GLB, TTF, OGG)
├── src/
│   └── main.ts        # Default-exports a configured `Game`
└── dist/              # Build output (game executable, data/*.pak and optional plugins/)
```

### CLI Commands (`partsandpatterns`)
- **`partsandpatterns init <name>`** — Scaffolds a minimal project with `partsandpatterns.config.ts`, `src/main.ts`, and `assets/`.
- **`partsandpatterns dev`** — Launches the native host against `src/main.ts`, watches `src/` and `assets/`, compiles `.wgsl` shaders on the fly, and pushes live asset/system hot-reloads to the running host.
- **`partsandpatterns build`** — Exports a playable directory for the installed native host platform. See [Exporting a game](../README.md#exporting-a-game).

### Physics synchronization

Rebuild both plugins with `bun run build:physics` when updating the physics packages. The binary protocol is internal. Direct body commands carry the world handle followed by the body handle. The normal fixed step submits one command batch containing removals, creations, property changes and impulses. A query that needs pending changes can flush them earlier. If the result is too large, the caller reads the retained result into a larger buffer without advancing simulation again.

Body handles use a 12-bit slot index and a 20-bit generation. Slots retire at generation exhaustion. Each plugin shares its 4,096 body slots across worlds. A step returns creation handles, motion records from the physics engine and contact and sensor transitions. The ECS still checks component edits each step. Static and sleeping bodies no longer require repeated transform writebacks. Backend step results use reusable arrays, so copy records before retaining them across steps.

Run `BUILD_TYPE=Release bun run build`, then `bun scripts/bench-physics.ts`. The benchmark runs the native QuickJS host in both dimensions with a settled scene of 1,211 bodies and a scene with per-step creates, destroys and impulses. Each measurement covers 120 fixed steps after warmup. The timings include ECS and transform work. The transport counts include the input payload length and returned bytes, excluding unused buffer capacity.

### Allocation counting

Run the host with `--count-allocations` to measure what a piece of code allocates. QuickJS frees by reference count, so the heap size misses short-lived garbage. The counter is cumulative and never goes down. `readAllocations(out)` on the host global writes the number of allocations to `out[0]` and the bytes requested to `out[1]` of a `Float64Array`. The read allocates nothing, so subtract two reads to measure the code between them.

The counter covers memory the QuickJS runtime takes from its allocator, starting when the runtime is created. Each successful `malloc` or `calloc` counts once, with the requested size. A `realloc` counts only when it asks for more than the block's previous request, and only the difference is added. A shrink is not counted. Frees are not counted. Neither is memory that SDL or the host bindings allocate for themselves. One JavaScript object can take several allocations, and the number can depend on which objects are already alive, because QuickJS shares their layouts. Sizes depend on the pointer width. Repeated passes over the same code can differ by a few allocations, because the cycle collector runs at different points and can discard layouts that must then be rebuilt. QuickJS also grows some buffers into whatever slack the C library returns. Average several passes.

Without the flag the host creates the runtime with `JS_NewRuntime` and `readAllocations` is absent. Benchmarks take timings from such a host and gather allocations in a separate run. See `scripts/bench-allocations.ts`.
