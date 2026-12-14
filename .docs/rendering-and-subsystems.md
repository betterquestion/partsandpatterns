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
- **Render callbacks.** Register a `RenderNode` to run game code before or after frame submission. Use a `ComputePass` to dispatch work on the GPU or a `CustomMaterial` to sample another camera’s output.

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
Import a graphics shader from a `.wgsl` file or a compute shader from a `.compute.wgsl` file in the game source tree. Install Naga 31.0.1, `glslangValidator`, `spirv-cross` and `dxc` on the developer PATH. The CLI compiles imported shaders during run, dev and build. The game ships SPIR-V, Metal source and DXIL with reflection metadata and selects the format at runtime. Players need no shader tools. During development, editing an imported shader under `src/` triggers a world reset on successful recompilation. A failed compilation leaves the running game intact.

```ts
import ridges from "./ridges.compute.wgsl";
import sunset from "./sunset.wgsl";
import { AssetServer } from "partsandpatterns/assets";
import {
  ComputePass, CustomMaterial, Material, RenderGraphResource, Shader, StorageBuffer
} from "partsandpatterns/render";

const assets = world.requireResource(AssetServer);
const height = assets.add(StorageBuffer, new Uint8Array(512 * 16));
const phase = assets.add(StorageBuffer, new Uint8Array(new Float32Array([0.3, 1.2, 3, 4]).buffer));
world.requireResource(RenderGraphResource).addNode(ComputePass({
  name: "Ridges",
  shader: assets.add(Shader, ridges),
  inputs: [phase],
  outputs: [height],
  uniforms: new Float32Array([0, 0.082, 0, 0]),
  groups: [16, 1, 1]
}));
const material = assets.add(Material, CustomMaterial({
  shader: assets.add(Shader, sunset),
  inputs: [height],
  textures: [{ texture: sky, sampler: "clamp" }],
  uniforms: new Float32Array([1, 1, 1, 1]),
  cull: "none",
  depthWrite: false
}));
```

Use the returned material handle on `MeshMaterial`. For the complete [runnable scene](../packages/core/test/fixtures/shaders/src/main.ts), including the sky gradient texture, run `bun packages/core/src/cli/index.ts run --root packages/core/test/fixtures/shaders --width 800 --height 530`. Press Space to change the terrain, P to toggle a second camera pass that pixelates the landscape and swaps red and blue, and Escape to quit.

| Stage | Entry | WGSL contract |
| --- | --- | --- |
| Vertex | `vs_main` | Position, normal and UV at locations 0, 1 and 2. Use group 1 bindings 0 and 1 for view-projection and model matrices (`mat4x4<f32>`). |
| Fragment | `fs_main` | Group 2 contains sampled 2D textures followed by read-only storage buffers. Group 3 binding 0 holds optional uniform data. Write a color at location 0. |
| Compute | `cs_main` | Group 0 contains sampled 2D textures followed by read-only storage buffers. Group 1 contains read-write storage buffers. Group 2 binding 0 holds optional uniform data. |

Start each group at binding zero and use consecutive slots. Place WGSL sampler declarations after the texture and buffer declarations in the same group. Each sampled texture has one sampler, selected by `"repeat"`, `"clamp"` or `"nearest"`. Each pass accepts up to four textures, four input buffers, four output buffers and one uniform block up to 4096 bytes. Match the uniform byte layout to WGSL, including alignment and padding. Use a nonempty multiple of four bytes for storage buffers. Size dynamic arrays for every invocation and guard the last workgroup if needed. Inputs and outputs must use distinct handles.

`ComputePass` runs before `SubmitFrame` by default. Use named `before` and `after` edges to order passes. Outputs remain on the GPU until re-upload or removal. The headless backend skips GPU execution. Custom materials support opaque or alpha blending, front/back/no culling and depth testing and writing. They control their own lighting and do not participate in the built-in shadow pass. Write linear color when rendering to an HDR attachment and display color when rendering directly to the window.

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
