# ECS-Driven Rendering & Engine Subsystems

---

## 1. ECS-Driven Rendering (`partsandpatterns/render`)

Gameplay code describes **what** exists in the world via ECS components; `RenderFeature` handles camera matrices, culling, sorting, lighting, shadow maps, post-processing, and pass submission automatically.

### First-Class Render Components
- **Cameras:** `Camera3D` (perspective/orthographic, clear color, order) and `Camera2D` (orthographic, zoom, pixel scaling). Both declare `requires: [Transform, GlobalTransform, Visibility]`.
  - Built-in post-processing options are discoverable via typed bundle helpers (`camera3D({ transform, projection, bloom, colorGrading, tonemapping })`) while decomposing into plain ECS components underneath.
  - Custom plugin effects attach directly as components (`CustomBlur(...)`) with `requires: [Camera3D]`.
- **3D Meshes:** `Mesh3D`, `MeshMaterial`, `CastShadows`, `ReceiveShadows`, `Visibility` / `InheritedVisibility`, `RenderLayers`.
- **2D Sprites:** `Sprite` (texture handle, optional atlas rect, anchor, flipX/Y, color tint), `Tilemap` (chunked batched layers), automatically Z-sorted by `GlobalTransform.z`.
- **Lights:** `DirectionalLight` (with shadow maps), `PointLight`, `SpotLight`, and `AmbientLight` resource.

### Staged Render Pipeline
```mermaid
flowchart LR
    Extract["Extract<br/>(snapshot visible ECS data)"] --> Prepare["Prepare<br/>(upload dirty uniforms & meshes)"]
    Prepare --> Graph["Render Graph<br/>Shadow -> Opaque 3D -> Transparent 3D<br/>-> 2D Sprites -> Post -> UI -> Gizmos -> Present"]
```
- **Mutable Materials:** `Material` assets live in `Assets(Material)`. Mutating a material's parameters marks it dirty and re-uploads uniforms in `Prepare` without recreating handles.
- **Render callbacks.** Register a `RenderNode` to run game code before or after frame submission. Custom GPU passes are planned.

### Render dependencies

`RenderGraphResource` accepts named render nodes with optional `before` and `after` lists. A node with `before: ["SubmitFrame"]` runs before backend submission even if registered later. The graph rejects unknown names, duplicate names and cycles before invoking any callbacks. Registering a node inside a callback changes the following frame.

For camera passes, declare dependencies as pairs of entities. A pair places the first camera before the second when both are active. Numeric camera order still breaks ties between ready passes. Replace the full list when changing scenes, or pass an empty array to return to numeric ordering.

```ts
const graph = game.world.requireResource(RenderGraphResource);
graph.setCameraDependencies([[worldCamera, overlayCamera]]);
```

Run `bun packages/core/src/cli/index.ts run --root packages/core/test/fixtures/camera-order --width 720 --height 520` from the repository. Press Space to reverse the order of the two overlapping cards and press it again to restore the original order. Escape quits.

### Offscreen cameras

```ts
const target = world.requireResource(Assets(Texture)).add(RenderTexture(512, 256));
const map = world.spawn(Camera2D({ target }), RenderLayers({ mask: 2 }));
const screen = world.spawn(Camera2D());
world.spawn(Sprite({ texture: target, width: 256, height: 128 }));
world.requireResource(RenderGraphResource).setCameraDependencies([[map, screen]]);
```

Both cameras and the `camera3D` bundle accept a texture handle. Leave it unset for the window. Use separate layers for producers and consumers. A camera skips draws that sample its own output. The first pass per target clears color and later passes overlay it with fresh depth. Offscreen cameras use the target dimensions for projection. They write linear scene color (RGBA16F with RGBA8 fallback) before display effects, UI and gizmos. Texture pixels stay on the GPU. The accompanying depth buffer is private to the target.

Removing the texture releases both attachments. A camera with a stale or ordinary texture handle is skipped. Run `bun packages/core/src/cli/index.ts run --root packages/core/test/fixtures/targets --width 720 --height 520` and press Space to switch meshes. The thumbnail shows the 2D pattern used by the 3D camera, whose output appears on the large sprite.

### WGSL Shader Pipeline
- **Canonical language:** **WGSL** (`.wgsl` files).
- **Compilation:** Dev and build tooling invoke `naga` + `SDL3_shadercross` on the developer's machine to emit target-native bytecode:
  - **SPIR-V** (Linux, Windows/Vulkan, Android, Switch)
  - **MSL** (macOS, iOS)
  - **DXIL / HLSL** (Windows/D3D12, Xbox)
- Game bundles ship precompiled shader bytecode + reflection metadata (uniform bindings, samplers, vertex layout)—no shader compiler is required on target devices.

---

## 2. Audio Subsystem (`partsandpatterns/audio`)

Backed by **`SDL3_mixer`** via the `platform.audio` capability:
- **Components:**
  - `AudioPlayer({ clip: Handle<AudioClip>, mode: "once" | "loop" | "despawn", volume, pitch, bus })`
  - `SpatialAudio({ minDistance, maxDistance, rolloff })` (uses `GlobalTransform`)
  - `AudioListener` (typically attached to the active camera or player entity)
- **Mixer Buses:** `AudioBuses` resource (`master`, `sfx`, `music`, `ui`, plus custom buses) with volume, mute, and automatic pause/resume on `Application` backgrounding.

---

## 3. UI & Text Rendering (`partsandpatterns/ui`)

A retained ECS UI tree built on the standard `ChildOf` hierarchy:
- **Layout:** `UiNode` (Flexbox-style `direction`, `justify`, `align`, `padding`, `margin`, `gap`, `width`/`height` in px/%/auto, `overflow: "clip"`), computed by **`Clay`** or **`Yoga`** in `PostUpdate`.
- **Visuals:** `BackgroundColor`, `Border`, `UiImage`, `UiText` (font handle, size, color, line wrap, alignment).
- **Typography:** **`SDL3_ttf`** (FreeType + HarfBuzz) for crisp DPI-scaled glyph atlases, kerning, and Unicode shaping, with optional MSDF atlas support for world-space/zoomed text.
- **Interaction & Focus:** Hit-testing system updates `Interaction` (`"none" | "hovered" | "pressed"`) and emits `PointerEnter`, `PointerLeave`, `Click`, and `FocusChanged` events; supports mouse, keyboard tab/arrow navigation, gamepad focus, and `TextInput`/IME fields.

---

## 4. Physics & Collision (Optional Addons)

Shipped as independent packages (`@partsandpatterns/physics-2d` backed by **Box2D v3**, `@partsandpatterns/physics-3d` backed by **Box3D**) using the native plugin ABI:
- **Components:** `RigidBody` (`dynamic` | `kinematic` | `static`), `Collider` (circle/sphere, box, capsule, convex, trimesh), `LinearVelocity`, `AngularVelocity`, `Friction`, `Restitution`, `CollisionLayers`, `Sensor`.
- **Events:** `CollisionStarted`, `CollisionEnded`, `SensorEntered`, `SensorExited`.
- **Spatial Queries:** `SpatialQuery` resource (`raycast`, `shapeCast`, `overlapPoint`, `overlapShape` with layer filters).
- **Loop Sync:** Syncs `Transform` ↔ physics in `FixedPreUpdate` / `FixedPostUpdate`, with optional render interpolation via `FixedTime.alpha`.

---

## 5. Animation, Scenes/Serialization & Diagnostics

- **Animation (`partsandpatterns/animation`):**
  - Easing curves (`Ease.*`), interpolation helpers, and Fiber tweens (`yield* tween(ctx, duration, ease, fn)` / `tweenValue(...)`). Bespoke component tweens remain user-space.
  - 2D sprite-sheet animation clips (`SpriteAnimation`).
  - 3D keyframe & skeletal animation tracks imported from glTF 2.0, with skinning matrices.
- **Scenes & Serialization (`partsandpatterns/scene`) *(deferred)*:**
  - Component schema metadata for JSON/binary serialization of entities, component columns, and `ChildOf`/relation graphs (with automatic `Entity` ID remapping on load), plus glTF/prefab `SceneRoot(handle)`.
- **Diagnostics & Debug Draw (`partsandpatterns/diagnostics`):**
  - `DiagnosticsFeature`: tracks FPS, frame time, fixed ticks/frame, entity/archetype counts, draw calls, and active fiber count.
  - `Gizmos`: immediate-mode debug drawing (`gizmos.line`, `gizmos.rect`, `gizmos.circle`, `gizmos.box`, `gizmos.sphere`, `gizmos.ray`, `gizmos.axes`) rendered in the final overlay pass—zero setup required for prototyping and debugging physics/AI.

### Direct light and camera post-processing

Directional, point and spot lights use Cook–Torrance reflection with GGX, height-correlated Smith visibility and Schlick Fresnel. The metallic factor reduces the diffuse response and tints specular reflections. Existing light intensity units are unchanged.

```ts
commands.spawn(camera3D({
  transform: Transform.fromXYZ(0, 4, 7).lookingAt(0, 0, 0),
  tonemapping: "agx",
  fxaa: true,
  bloom: { intensity: 0.4, threshold: 1 }
}));
```

The default 3D tone mapper remains ACES. Set `Tonemapping({ mode: "agx" })` for a softer highlight roll-off or add `Fxaa()` to a camera for edge smoothing. Each option enables the HDR composite independently. The bloom blur runs only for positive bloom intensity. UI and gizmos are composited afterwards.

The AgX approximation uses Rec.2020 primaries, the [AgX base transform](https://github.com/google/filament/pull/7236) and a [polynomial contrast fit](https://iolite-engine.com/blog_posts/minimal_agx_implementation). See also the [three.js tone mapping reference](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/tonemapping_pars_fragment.glsl.js).

### Material textures

`StandardMaterial` and glTF scenes share the same texture bindings. Base color and emission are decoded from sRGB. Roughness multiplies green, metallic multiplies blue, and occlusion uses red to attenuate indirect light. Normal maps use a tangent frame derived from position and UV gradients, with geometric normals for degenerate UVs. Use `normalScale` for bump strength and `occlusionStrength` for occlusion. Set the metallic and emissive factors above zero when using those maps.

`alphaMode: "mask"` discards fragments below `alphaCutoff` (default 0.5) in both the surface and directional shadow passes. `"opaque"` ignores coverage, and `"blend"` retains transparency without writing depth.

Run `bun packages/core/src/cli/index.ts run --root packages/core/test/fixtures/maps --width 960 --height 640` and press Space. The four spheres demonstrate normal, metallic/roughness, occlusion and emission maps from left to right. The foreground card switches between solid and masked.
