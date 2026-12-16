# Math, Transform Hierarchy, Asset Pipeline & Input

---

## 1. Math Library (`partsandpatterns/math`)

A dedicated, zero-dependency math module supporting both ergonomic construction and zero-allocation `...Into(out)` hot-path operations:

- **Vectors:** `Vec2`, `Vec3`, `Vec4` — add, sub, scale, dot, cross, length, normalize, lerp, reflect, project, distance, min/max/clamp.
- **Rotations:** `Quat` — `fromAxisAngle`, `fromEuler`, `fromRotationArc`, `lookRotation`, `multiply`, `slerp`, `invert`, `rotateVec3`.
- **Matrices:** `Mat4` (`Float32Array(16)`, column-major) — `identity`, `fromTRS`, `decompose`, `multiply`, `invert`, `perspective`, `orthographic`, `lookAt`, `transformPoint`, `transformVector`.
- **Color:** `Color` — `Color.srgb(r, g, b, a?)`, `Color.linear(r, g, b, a?)`, `Color.hex(0xrrggbb)`, `Color.hsl(h, s, l, a?)`, conversions to linear RGBA for GPU uniforms.
- **Geometry & Bounds:** `Rect`, `Ray`, `Plane`, `Aabb2D` / `Aabb3D`, `BoundingSphere`, `Frustum` (for culling and ray-picking).

---

## 2. Unified Transform & Scene Hierarchy (`partsandpatterns/transform`)

2D and 3D share one unified `Transform` component:
- 3D uses a right-handed Y-up coordinate system.
- 2D lives on the XY plane, using `position.z` for depth / draw-order sorting.

### Components
- **`ChildOf`** (`Component.Relation("ChildOf", { onTargetDespawn: "cascade" })`): Standard parent-child hierarchy relation.
- **`Transform`**: Local `position: vec3()`, `rotation: quat()`, `scale: vec3(1, 1, 1)` stored in SoA `Float32Array` columns with ergonomic view helpers (`Transform.translate(t, dx, dy, dz)`, `t.lookAt(target, up?)`, `Transform.fromXYZ(x, y, z)`). Declares `requires: [() => GlobalTransform()]`.
- **`GlobalTransform`**: Computed world-space `Mat4` (16 floats in SoA storage), read-only for gameplay systems and consumed by rendering, audio, and physics.

### Propagation System (`TransformFeature`)
- Runs in `PostUpdate`.
- Traverses root entities and `ChildOf` hierarchies using `changed(Transform)` dirty tracking so static subtrees do zero matrix math.
- Supports a zero-copy native C fast path when entity counts exceed a threshold.

---

## 3. Asset Pipeline & File I/O (`partsandpatterns/assets`)

All heavy resources (textures, meshes, materials, shaders, fonts, audio) are owned by typed asset stores and referenced via handles rather than manual destroy calls.

### Core Types
- **`Handle<T>`:** Lightweight, generational, typed handle stored directly in ECS components (`handle<Mesh>()`). Supports strong handles (ref-counted; asset unloads when last strong handle drops) and weak handles.
- **`Assets<T>`:** Typed storage resource per asset kind (`Assets(Texture)`, `Assets(Mesh)`, `Assets(Material)`, `Assets(AudioClip)`). Supports:
  - `assets.add(value)` for procedural assets (returning a `Handle<T>`).
  - `assets.get(handle)` / `assets.getMut(handle)` (marking the asset dirty for GPU re-upload).
  - `assets.remove(handle)`.
  - `assets.onUnload(listener)` runs after a slot is freed by `remove()` or a release to zero, with the stale handle, its value (if loaded), and path. Native GPU/audio disposal hooks in here.
- **`AssetServer`:** Asynchronous loader resource:
  ```ts
  const setup = system({ assets: AssetServer, commands: Commands }, ({ assets, commands }) => {
    const ballMesh = assets.load(Mesh, "models/ball.glb#Mesh0");
    const ballTex = assets.load(Texture, "textures/ball.png");
    commands.spawn(Mesh3D({ mesh: ballMesh }), /* ... */);
  });
  ```
  - Deduplicates concurrent loads by path. Unloading an asset evicts it from the path cache, so a later `load()` of the same path starts a fresh load under a new handle.
  - Calling `load()` again for a path whose load failed retries it behind the same handle.
  - Ignores completions from superseded or unloaded load attempts.
  - Emits `AssetEvent` (`created`, `modified`, `removed`, `failed`) for hot-reload and loading screens.
  - Supports `assets.loadState(handle)` (`"loading" | "loaded" | "failed"`) and `ctx.await(assets.ready(handle))` in fibers.

### Built-in Loaders
| Asset Type | Formats | Native Decoder |
| :--- | :--- | :--- |
| `Texture` | PNG, JPEG, WebP, AVIF | `SDL3_image` |
| `Mesh` / `Scene` | glTF 2.0 / GLB | `cgltf` |
| `Font` | TTF, OTF | `SDL3_ttf` |
| `AudioClip` | WAV, OGG Vorbis, MP3, FLAC | `SDL3_mixer` via `decode`. Older hosts exposing only `decodeWav` support WAV only. |
| `Shader` | WGSL (precompiled in builds, live-compiled in dev) | `naga`, `glslangValidator`, `spirv-cross`, `dxc` |
| `Text` / `Json` / `Bytes` | Any | `platform.fs` |

---

## 4. Input System (`partsandpatterns/input`)

### Low-Level Device Resources
All devices use consistent `down(...)`, `justPressed(...)`, and `justReleased(...)` queries:
- **`Keyboard`:** Typed `ScanCode` (physical key position, layout-independent for WASD) and `KeyCode` (logical key for shortcuts), plus modifier state (`shift`, `ctrl`, `alt`, `meta`).
- **`Mouse`:** Window & logical coordinates, per-frame `delta`, button state (`left`, `right`, `middle`, `x1`, `x2`), scroll `wheel`, and cursor mode control (`visible`, `hidden`, `locked`, `confined`).
- **`Gamepads`:** Multi-controller registry via SDL3 Gamepad API, typed buttons (`South`, `East`, `LeftShoulder`, etc.), analog sticks & triggers with configurable deadzones, hot-plug events, and rumble/haptics.
- **`TextInput`:** Buffered UTF-8 text & IME composition events (enabled when a UI text field is focused).
- **`Touches`:** Multi-touch finger state & events for touch-capable platforms.

### Frame-Safe Edge Clearing
- Raw device edges (`justPressed` / `justReleased`) are cleared **once per frame in `Last`**, so `Update` and `Render` systems always see accurate per-frame edges regardless of display refresh rate.
- For `FixedUpdate` gameplay systems, an input-buffer layer captures edges between fixed ticks and consumes them on the first fixed tick of each frame, ensuring fast taps are never dropped or double-fired.

### Action Mapping (`ActionMap`)
Declarative, rebindable semantic input bindings across devices:
```ts
const Controls = defineActions({
  move: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: GamepadAxis.LeftStick,
  }),
  jump: digital(ScanCode.Space, GamepadButton.South),
  fire: digital(MouseButton.Left, GamepadAxis.RightTrigger),
});
```
Games query `actions.pressed("jump")` or `actions.vec2("move")` and can serialize/rebind bindings at runtime.
