# ECS-Driven Rendering & Engine Subsystems

---

## 1. ECS-Driven Rendering (`partsandpatterns/render`)

Gameplay code describes **what** exists in the world via ECS components; `RenderFeature` handles camera matrices, culling, sorting, lighting, shadow maps, post-processing, and pass submission automatically.

### First-Class Render Components

Use `MeshMaterial({ material, tint: Color.linear(1, 0.5, 0.25, 1) })` to multiply a shared standard material’s base RGBA per entity. The default white tint leaves the base color unchanged. Tint uses the existing instance buffer so compatible meshes can still batch.
- **Cameras:** `Camera3D` (perspective/orthographic, clear color, order) and `Camera2D` (orthographic, zoom, pixel scaling). Both declare `requires: [Transform, GlobalTransform, Visibility]`.
  - Built-in post-processing options are discoverable via typed bundle helpers (`camera3D({ transform, projection, bloom, colorGrading, tonemapping })`) while decomposing into plain ECS components underneath.
  - Custom plugin effects attach directly as components (`CustomBlur(...)`) with `requires: [Camera3D]`.
- **3D Meshes:** `Mesh3D`, `MeshMaterial`, `CastShadows`, `ReceiveShadows`, `Visibility` / `InheritedVisibility`, `RenderLayers`.
- **2D Sprites:** `Sprite` (texture handle, optional atlas rect, anchor, flipX/Y, color tint), `Tilemap` (chunked batched layers), automatically Z-sorted by `GlobalTransform.z`.
- **Lights:** `DirectionalLight`, `PointLight` and `SpotLight` with optional shadows, plus the `AmbientLight` resource.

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

### Instanced custom materials

Use `CustomMaterial({ shader, inputs: [transforms], instanceCount: 24 })` to draw a mesh 24 times in one submission. Read `@builtin(instance_index) i: u32` in the vertex stage and index the corresponding storage buffer with `i`. Provide data for every instance and keep the mesh bounds large enough for the full group. Each entity keeps its own bindings and model transform. The count defaults to one.

### WGSL Shader Pipeline
Import a graphics shader from a `.wgsl` file or a compute shader from a `.compute.wgsl` file in the game source tree. The Linux x64 package includes the tools for Vulkan development. For a source checkout, install Naga 31.0.1, `glslangValidator` and `spirv-cross` (for reflection) on the developer PATH. Direct3D and portable builds also need `dxc`. The CLI targets Vulkan on Linux, Metal on macOS and Direct3D 12 on Windows during run and dev. Set `SDL_GPU_DRIVER` to `vulkan`, `metal` or `direct3d12` to override the default. Builds ship SPIR-V, Metal source and DXIL with reflection metadata and select the format at runtime. Players need no shader tools. During development, editing an imported shader under `src/` triggers a world reset on successful recompilation. A failed compilation leaves the running game intact.

`run` and `dev` reuse compiled shader data from `.cache/shaders/` under the project root. Cache keys include source, shader stage, target, compiler binaries and pipeline code. Delete the directory to force a fresh compilation. Portable builds always compile from source.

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
| Vertex | `vs_main` | Position, normal and UV at locations 0, 1 and 2. Use group 1 bindings 0 and 1 for view-projection and model matrices (`mat4x4<f32>`). Read the material uniform at group 3 binding 0 and read-only storage at group 0 starting at binding 0. |
| Fragment | `fs_main` | Group 2 contains sampled 2D textures followed by read-only storage buffers. Group 3 binding 0 holds optional uniform data. Write a color at location 0. |
| Compute | `cs_main` | Group 0 contains sampled 2D textures followed by read-only storage buffers. Group 1 contains read-write storage buffers. Group 2 binding 0 holds optional uniform data. |

Both graphics stages can use the same `@group(3) @binding(0) var<uniform>` declaration. The compiler maps it to vertex uniform slot 2 and fragment slot 0. Each stage reads its own prefix of the same `CustomMaterial.inputs` list. For example, declare the first buffer at group 0 binding 0 in the vertex stage and group 2 binding 1 in a fragment stage with one texture. Supply enough bytes for the larger of the two layouts. See [vertex displacement from a compute buffer](../packages/core/test/fixtures/shaders/src/vertex-resources.wgsl).

For optional per-camera globals, declare this block in a graphics shader. Either stage can use it independently of the material uniform. The renderer supplies world-space camera position, scaled game time in seconds, the window or render target size in pixels, and reciprocal dimensions.

```wgsl
struct Frame {
  cameraPos: vec3<f32>,
  time: f32,
  viewportSize: vec2<f32>,
  inverseViewport: vec2<f32>,
}
@group(3) @binding(1) var<uniform> frame: Frame;
```

The reserved frame binding can be used without binding 0. For other resources, start each group at binding zero and use consecutive slots. Place WGSL sampler declarations after the texture and buffer declarations in the same group. Each sampled texture has one sampler, selected by `"repeat"`, `"clamp"` or `"nearest"`. Each pass accepts up to four textures, four input buffers, four output buffers and one uniform block up to 4096 bytes. Match the uniform byte layout to WGSL, including alignment and padding. Use a nonempty multiple of four bytes for storage buffers. Size dynamic arrays for every invocation and guard the last workgroup if needed. Inputs and outputs must use distinct handles.

`ComputePass` runs before `SubmitFrame` by default. Use named `before` and `after` edges to order passes. Outputs remain on the GPU until re-upload or removal. The headless backend skips GPU execution. Custom materials support opaque or alpha blending, front/back/no culling and depth testing and writing. They control their own lighting and do not participate in the built-in shadow pass. Write linear color when rendering to an HDR attachment and display color when rendering directly to the window.

---

## 2. Audio Subsystem (`partsandpatterns/audio`)

Backed by **`SDL3_mixer`** via the `platform.audio` capability:
- **Components:**
  - `AudioPlayer({ clip: Handle<AudioClip>, mode: "once" | "loop" | "despawn", volume, pitch, bus })`
  - `SpatialAudio({ minDistance, maxDistance, rolloff })` (uses `GlobalTransform`)
  - `AudioListener` (typically attached to the active camera or player entity)
- **Mixer Buses:** `AudioBuses` resource rooted at `AudioBus.Master`, with arbitrary user-defined hierarchical submix buses (`new AudioBus("sfx")`, `new AudioBus("weapons", SfxBus)`), per-bus volume, mute, DSP effects, and automatic pause/resume on `Application` backgrounding.

---

## 3. UI & Text Rendering (`partsandpatterns/ui`)

A retained ECS UI tree built on the standard `ChildOf` hierarchy:
- **Layout:** `UiNode` (Flexbox-style `direction`, `justify`, `align`, `padding`, `margin`, `gap`, `width`/`height` in px/%/auto, `overflow: "clip"`), computed by **`Clay`** or **`Yoga`** in `PostUpdate`.
- **Visuals:** `BackgroundColor`, `Border`, `UiImage`, `UiText` (`font`, `fontSize`, `fontStyle`, `color`, `wrap`, `align`, `verticalAlign`, `text`).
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
  - 3D keyframe and skeletal animation with joint matrices and GPU linear-blend skinning.
- **Scenes & Serialization (`partsandpatterns/scene`) *(deferred)*:**
  - Component schema metadata for JSON/binary serialization of entities, component columns, and `ChildOf`/relation graphs (with automatic `Entity` ID remapping on load), plus glTF/prefab `SceneRoot(handle)`.
- **Diagnostics & Debug Draw (`partsandpatterns/diagnostics`):**
  - `DiagnosticsFeature`: tracks FPS, frame time, fixed ticks/frame, entity/archetype counts, draw calls, and active fiber count.
  - `Gizmos`: immediate-mode debug drawing (`gizmos.line`, `gizmos.rect`, `gizmos.circle`, `gizmos.box`, `gizmos.sphere`, `gizmos.ray`, `gizmos.axes`) rendered in the final overlay pass—zero setup required for prototyping and debugging physics/AI.

### glTF morph targets

Read `MeshData.morphTargets` from a mesh asset or a scene primitive’s mesh handle. Each entry can include `positions`, `normals` and `tangents` as XYZ deltas per vertex. The target order follows the file. Merged meshes fill missing channels with zero deltas for the affected vertices. Loading keeps the base pose unchanged. Applications supply their own weights and deformation.

### GPU skinning

Register `AnimationFeature` and `RenderFeature` with their asset and transform dependencies. A `SkinnedMeshData` has the usual bind-pose mesh attributes plus four joint indices (`Uint16Array`) and four nonnegative weights (`Float32Array`) per vertex. Weights must sum to one. Every joint with positive weight must exist in the skeleton.

```ts
import { AnimationPlayer3D } from "partsandpatterns/animation";
import { Mesh, Mesh3D, MeshMaterial, Skin } from "partsandpatterns/render";

const mesh = assets.add(Mesh, bindMesh);
world.spawn(
  Mesh3D({ mesh }),
  MeshMaterial({ material }),
  Skin(),
  AnimationPlayer3D({ skeleton, clip, loop: true })
);
```

`Skin()` opts into deformation for built-in materials and their shadow passes. The animation system evaluates the pose in TypeScript. The native renderer uploads influences with the mesh and copies joint matrices into a shared storage buffer each frame. Compatible characters can share a draw even when their animation times differ. A missing pose uses the bind mesh.

For procedural animation, omit the player and pass `Skin({ matrices })` with consecutive column-major 4×4 matrices in joint order, each computed as the world joint transform times its inverse bind matrix. The native frame budget is 64 MiB for current palettes, including repeated camera submissions. Motion draws can upload up to another 64 MiB of matching previous poses. Animated visibility uses a conservative bound covering the transformed bind sphere for every joint.

Custom shaders own their vertex deformation. The CPU helper `applyLinearBlendSkinning` remains available for tools and CPU geometry queries. This example assumes mesh influences, skeleton and clip data are already available.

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

The default 3D tone mapper remains ACES. Set `Tonemapping({ mode: "agx" })` for a softer highlight roll-off or add `Fxaa()` to a camera for edge smoothing. Each option enables the HDR composite independently. The bloom blur runs only for positive bloom intensity. UI is composited afterwards.

The AgX approximation uses Rec.2020 primaries, the [AgX base transform](https://github.com/google/filament/pull/7236) and a [polynomial contrast fit](https://iolite-engine.com/blog_posts/minimal_agx_implementation). See also the [three.js tone mapping reference](https://github.com/mrdoob/three.js/blob/dev/src/renderers/shaders/ShaderChunk/tonemapping_pars_fragment.glsl.js).

### Window render scale

Use `camera3D({ renderScale: 0.75 })` or set the same field on `Camera3D`. At 1920×1080 the scene renders at 1440×810. UI and text still render at 1920×1080. The projection retains the window aspect ratio. Each internal dimension rounds to the nearest pixel with a minimum of one. Values outside (0, 1] and non-finite values use the default of 1. Explicit texture targets retain their requested dimensions and 2D cameras are unchanged.

Scaled cameras render into a smaller HDR color and depth pair. Custom material frame globals report the internal viewport. MSAA and bloom use scene dimensions. By default the final WGSL composite samples scene color with a clamped bilinear filter and applies grading before drawing the UI. FXAA uses source texels for edge detection. This is a portable spatial filter with no history or motion vectors. If the required targets or pipelines are unavailable the renderer falls back to direct window rendering.

Scaling enables the same HDR path as FXAA. It tone maps the clear color, whereas a direct window pass writes that color unchanged. Keep the same HDR effects enabled at both scales when comparing quality. The composite adds work at output resolution, so measure frame times before choosing a scale. Cameras with different internal sizes currently share one set of post-processing targets and may trigger reallocations.

#### FSR 1 spatial upscaling

Select `camera3D({ renderScale: 0.75, upscaling: "fsr1", fxaa: true })` for the WGSL adaptation of [AMD’s FP32 reference](https://github.com/GPUOpen-Effects/FidelityFX-FSR/blob/master/ffx-fsr/ffx_fsr1.h). Use anti-aliasing to reduce edge artifacts. The renderer grades and tone maps at scene resolution, runs edge-adaptive spatial upsampling (EASU) at window resolution, then applies robust contrast-adaptive sharpening (RCAS) with half a stop of attenuation before UI. Native scale bypasses both passes. If either intermediate target cannot be created, the camera retains bilinear upscaling. The first intermediate uses the HDR target format to preserve gradients for edge detection. The second stores display-referred color in RGBA8.

EASU and RCAS use separate fragment shaders. Where the central four texels differ by at most two 8-bit levels in every channel, EASU uses bilinear interpolation within the same clamp range. The filter gathers the central four texels by channel and returns immediately for constant blocks. At edges it samples the other eight texels with fixed offsets and shares the rotated distance calculation across all twelve taps. Alpha uses bilinear interpolation. RCAS skips sharpening on constant neighborhoods. These are local adaptations of the reference algorithm.

On Linux with SDL 3.4.22, the renderer requests Vulkan 1.2 with `shaderFloat16` at device creation. If the request or window claim fails, it retries ordinary SDL device creation. The Vulkan shader uses half precision for the filter taps and running sum. Coordinates, edge detection, final clamping and RCAS remain full precision. If the half shader or pipeline fails to initialize, the renderer tries the full-precision shader. Other backends use FP32.

Set `PP_GPU_FP16=0` before launch to force the standard path. Set `PP_GPU_DIAGNOSTICS=1` to print the selected EASU pipeline precision at startup. The pipeline is only used when a scaled camera requests FSR 1.

With SDL 3.4.22 at 720p on the N100, median combined EASU and RCAS time at 50% scale went from 1.832 ms with FP32 to 1.772 ms with mixed precision. The largest observed RGB channel difference across the three scaled gallery captures was 3 out of 255. Performance and rounding can vary by GPU.

Reference FP32 median summed GPU pass times on the Intel N100 with Mesa Vulkan at 1280×720, FXAA on, development build:

| Render scale | Source | Gallery, bilinear | Gallery, FSR 1 | Eight lights, FSR 1 |
| --- | --- | ---: | ---: | ---: |
| Native | 1280×720 | 4.72 ms | 4.72 ms | 9.04 ms |
| 75% | 960×540 | 3.43 ms | 4.67 ms | 7.28 ms |
| 50% | 640×360 | 2.46 ms | 3.36 ms | 4.64 ms |
| 25% | 320×180 | 1.83 ms | 2.57 ms | 2.97 ms |

Native bypasses reconstruction. The optimized EASU and RCAS passes together took 1.79–1.93 ms in these scenes. The 25% case is a stress test outside the usual FSR 1 presets. Highlights and silhouettes degrade substantially. Texture detail, output size and lighting cost affect the break-even point.

To repeat, disable the two animation systems in Materials Gallery, enable FXAA on the camera and vary the scale and filter. For the heavier variant add seven point lights with intensity 80 and range 14 at positions `[i - 3, 2, i % 2 ? 2 : -2]` for indices 0 through 6. Run each setting three times with `--width 1280 --height 720 --no-vsync --profile --frames 90 --screenshot frame.png`. Sum GPU counters for each submission in the trace, exclude the first 20 frames and the final capture frame, and take the median across all three runs. These figures exclude presentation and CPU work.

#### Temporal sampling for render graph nodes

Attach `TemporalSampling()` to a 3D camera to track transforms without moving the image. For a jitter diagnostic use the following setup.

```ts
const camera = world.spawn(
  ...camera3D({ renderScale: 0.75 }),
  TemporalSampling({ jitterScale: 1, sequenceLength: 8 })
);
```

Each sampled camera pass exposes `pass.temporal`. Its `width` and `height` describe the internal image in pixels. `outputWidth` and `outputHeight` describe the presentation surface or texture target. Explicit targets always use their full size. The current and previous samples contain exposure, the stable view-projection matrix and the raster matrix. Halton bases 2 and 3 generate offsets in internal pixels, positive right and down. Culling and picking use the stable projection. Standalone sampling defaults to zero jitter. Use TAA for accumulation. Enabling jitter alone can cause visible shimmer.

Use `pass.temporal.previousModel(draw)` for the previous model transform and `pass.temporal.previousSkin(draw)` for the previous joint matrices of a visible skinned mesh. The renderer snapshots poses before animation can overwrite them. Adding or removing a pose, changing the joint count or swapping the mesh handle invalidates the match. Reset the camera history manually if you reorder joints without changing their count or mesh handle. Tile chunks, sprites and custom instances have no tracked pose. Use stable matrices to compute motion so that jitter does not register as movement.

Increment `world.get(camera, TemporalSampling)!.reset` on a camera cut. A missing previous sample also signals a first frame, skipped camera, failed submission, target or size change, projection type switch, or sampling configuration change. Continuous camera motion and exposure changes preserve history. A custom backend can return `false` from `renderFrame` to discard the frame.

#### Inspecting depth, motion and reactive coverage

Set `TemporalSampling({ debugView: "depth" })`, `TemporalSampling({ debugView: "motion", jitterScale: 1 })` or `TemporalSampling({ debugView: "reactive" })` on a 3D window camera. Change `world.get(camera, TemporalSampling)!.debugView` to `"off"` to restore the scene. This is the default. Texture-target cameras continue to render normally.

- **Depth** samples the stored hardware depth at internal resolution. Near surfaces are bright. The diagnostic expands the far end of the perspective depth range for visibility.
- **Motion** draws visible opaque rigid and skinned meshes against that depth with an equality test. Gray means stationary. Red and green encode horizontal and vertical offsets from the current pixel to its previous location, with positive directions right and down. The display saturates at ±16 internal pixels. Black indicates no valid correspondence, including the first sampled frame and camera cuts. A static scene should stay gray even when jitter changes.
- The underlying RGBA16F texture stores signed UV displacement, previous projected depth and a validity flag. Add the displacement to the current stable UV to find the previous stable UV. Check image bounds before reading history. The shader excludes projection jitter from displacement. TAA stores reversed depth alongside the previous linear color for disocclusion tests.
- **Reactive** shows the per-pixel weight for reducing history reuse. Black means zero and white means one. The renderer replays alpha-blended and additive draws over transparent black against scene depth, including custom materials, 3D camera sprites and particles. The mask is the alpha channel of that separate HDR target. Two visible 50% layers produce 75% coverage. Fully occluded or zero-alpha fragments contribute nothing. Add `reactive: true` to a standard or custom opaque material for animated surface effects. A custom shader controls its coverage through output alpha.
- The motion pass draws each eligible mesh separately. Transparent layers keep the underlying opaque velocity. The motion visualization darkens it by the reactive coverage without modifying the stored vector. TAA reads both textures. Sprites, sky and tile chunks have no individual vectors. The views use single-sample depth and bypass bloom, grading, FXAA, FSR and gizmos. UI stays at output resolution. The renderer releases the extra textures after a submitted frame no longer needs them. A failed diagnostic allocation falls back to scene color.

The Vulkan test in `packages/core/test/cli.test.ts` compares frames with identical final poses and different previous camera, model and joint transforms. The two-joint fixture at `packages/core/test/fixtures/motion` shows uniform motion at frames 4 and 12, a bend at frames 13 and 14, and a stationary mesh at frame 16. Run it on a Vulkan desktop with `PP_TEST_VULKAN=1 bun test packages/core/test/cli.test.ts -t "captures rigid motion"`.

#### Custom material motion

Custom materials default to `motion: "off"`. Choose `motion: "rigid"` for one opaque depth-writing mesh whose vertex shader applies only the model and camera transforms. For vertex deformation or procedural instances, supply a companion graphics shader. Both paths require depth testing and depth writes. The renderer tests against the scene depth and leaves velocity invalid when history is missing.

```ts
const surface = CustomMaterial({
  shader: surfaceShader,
  uniforms: displacement,
  motion: { shader: velocityShader }
});
```

Use the [surface shader](../packages/core/test/fixtures/custom-motion/src/surface.wgsl) and [companion shader](../packages/core/test/fixtures/custom-motion/src/velocity.wgsl) together. The companion receives the same jittered view-projection and model bindings as the color pass. Match its raster position exactly. The material block at group 3 binding 0 contains the following fields in order.

| Byte offset | Data |
| --- | --- |
| 0 | Current stable view-projection matrix |
| 64 | Previous stable view-projection matrix |
| 128 | Previous model matrix |
| 192 | Four floats holding current time, previous time in seconds, internal width and height |
| 208 | Current material uniform bytes |
| 208 + stride | Previous material uniform bytes |

The stride rounds the source uniform size up to 16 bytes. Each snapshot can occupy up to 1,936 bytes within the 4,096-byte block. The renderer snapshots typed array slices before the next update. Changing the shader handles, instance count or uniform size invalidates the match. Supply textures and storage buffers explicitly in `motion.textures` and `motion.inputs`. The renderer does not snapshot those resources or remap reordered instances. Keep instance identity stable or reset history.

Interpolate both stable clip positions, divide each by its own W in the fragment stage and output the previous UV minus the current UV, previous projected depth and validity. The [test scene](../packages/core/test/fixtures/custom-motion/src/main.ts) compares rigid motion at frame 4 with shader displacement at frame 8. Frames 10 through 24 exercise occlusion, overlap, additive blending and explicit masks. Run `PP_TEST_VULKAN=1 bun test packages/core/test/cli.test.ts -t "captures custom motion"` with the shader tools on the path.

#### Temporal anti-aliasing and temporal upscaling

Attach `TAA()` to any 3D camera (primary window, secondary overlay, or offscreen render target). The default eight-sample Halton (2, 3) sequence uses a jitter scale of 1, history weight of 0.875 and sharpness of 0. Increment `world.get(camera, TAA)!.reset` on a camera cut. A diagnostic view takes priority over TAA. TAA takes priority over FXAA and MSAA. Each camera/target pair owns its own ping-pong RGBA16F history slot, and removing `TAA()`, despawning a camera, or switching targets releases unused history slots on the next submitted frame. Custom shaders declaring a 48-byte `Frame` uniform at `@group(3) @binding(1)` receive per-frame `jitter` (internal pixels) and `jitterNdc` alongside camera position, time, and viewport dimensions (32-byte `Frame` blocks remain supported).

When `renderScale < 1` is combined with `TAA()` (without `upscaling: "fsr1"`), the renderer runs output-resolution temporal upscaling (TAAU) directly into swapchain-sized history. Both TAA and TAAU use closest-depth 5-tap velocity dilation, Blackman-Harris un-jittering, Karis tone-weighted YCoCg variance clipping, neighborhood depth-bound disocclusion rejection, and display-only sharpening (leaving history unsharpened in both the fused TAA+Composite MRT pass and the unfused bloom/AgX/overlay Composite pass).

#### Native reconstruction plugins and SDL 3.4 GPU interop

Native plugins can participate in the linear-HDR reconstruction stage (after scene/depth/motion/reactive passes and before bloom, grading, tone mapping, and UI) by registering a `PartsAndPatternsReconstructionVtable` under `PARTS_AND_PATTERNS_CAP_RECONSTRUCTION` (`packages/native/include/parts_and_patterns_plugin_abi.h`):

- **Lifecycle:** `init(user_data, &device_info)` runs lazily once `SDL_GPUDevice` is created; `reconstruct(user_data, &frame)` runs per eligible camera and returns `0` when it writes linear HDR output to `frame->output` (or non-zero to fall back cleanly to built-in TAA/TAAU/FSR 1); `reset_camera(user_data, camera_id, target_id)` notifies the plugin when a camera's temporal history is evicted; `shutdown(user_data)` runs during `parts_and_patterns_gpu_shutdown()` before `SDL_DestroyGPUDevice`.
- **Frame inputs:** `PartsAndPatternsReconstructionFrame` provides internal and output dimensions, camera/target IDs, flags (`RESET`, `HAS_MOTION`, `HAS_REACTIVE`, `IS_OVERLAY`, `LINEAR_OUTPUT`, `CAMERA_STATIC`), `jitter_px`, `jitter_ndc`, `exposure`, `sharpness`, `history_weight`, `elapsed_time`, current/previous/reproject matrices, and handles for `color`, `depth`, `motion`, `reactive`, and `output` (allocated with `COMPUTE_STORAGE_WRITE` when supported by the HDR format).
- **SDL 3.4 GPU backend interop and synchronization:**
  - **SDL_GPU path (all backends):** `frame->sdl_command_buffer` and `*.sdl_texture` are valid outside any active render pass. Plugins recording SDL_GPU render or compute passes receive automatic layout transitions and barriers from SDL_GPU.
  - **Vulkan (`PP_VULKAN_TIMESTAMPS=1`):** SDL 3.4.22 has no public native-handle getter; the pinned Vulkan adapter (`packages/native/src/vulkan_timestamps.c.in`) populates `VkInstance`, `VkPhysicalDevice`, `VkDevice`, `VkQueue`, `queueFamilyIndex`, `vkGetInstanceProcAddr`/`vkGetDeviceProcAddr`, `VkCommandBuffer`, `VkImage`, `VkImageView`, and `VkFormat` without patching the vendored SDL checkout. External Vulkan SDKs recording raw commands onto `native_command_buffer` must respect SDL_GPU's active command buffer state (no open render pass) and leave `frame->output` readable by subsequent SDL_GPU passes. Device-level Vulkan extension requests for vendor SDKs can be threaded through `SDL_GPUVulkanOptions` (`SDL_PROP_GPU_DEVICE_CREATE_VULKAN_OPTIONS_POINTER`) during device creation in #128/#130.
  - **Direct3D 12 and Metal:** SDL 3.4.22 likewise keeps `ID3D12Device`/`ID3D12GraphicsCommandList`/`ID3D12Resource` and `id<MTLDevice>`/`id<MTLCommandBuffer>`/`id<MTLTexture>` internal. `PartsAndPatternsGpuDeviceInfo` and `PartsAndPatternsGpuTextureHandle` reserve the same native-handle slots (`native_device`, `native_queue`, `native_command_buffer`, `native_handle`, `native_format`) so pinned D3D12/Metal adapters (following the same opt-in pattern as `vulkan_timestamps.c.in`) or future public SDL_GPU interop properties can populate them without breaking plugin ABI. Until those adapters are enabled on Windows/macOS, `native_*` fields are `NULL` and plugins can use SDL_GPU passes or decline cleanly for portable fallback.

For [#128](https://github.com/betterquestion/partsandpatterns/issues/128) and [#130](https://github.com/betterquestion/partsandpatterns/issues/130), build platform-specific plugin packaging, runtime capability checks, and vendor SDK providers (DLSS, FSR, XeSS, MetalFX) on top of this reconstruction stage while keeping the portable WGSL paths available as fallback.

### Distance fog

Add `Fog({ mode: "linear", start: 5, end: 80, color: Color.linear(0.5, 0.6, 0.7) })` to a 3D camera or pass the same options as `camera3D({ fog: { ... } })`. Linear fog increases from zero at `start` to full coverage at `end` in world units. For exponential haze, set `mode` to `"exp"` or `"exp2"` and use `density` in inverse world units (default 0.02). The latter squares the distance-density product before exponential attenuation. Standard materials mix toward the fog color before tone mapping. Skyboxes and sprites keep their original color.

### Material textures

`StandardMaterial` and glTF scenes share the same texture bindings. Base color and emission are decoded from sRGB. Roughness multiplies green, metallic multiplies blue, and occlusion uses red to attenuate indirect light. Normal maps use a tangent frame derived from position and UV gradients, with geometric normals for degenerate UVs. Use `normalScale` for bump strength and `occlusionStrength` for occlusion. Set the metallic and emissive factors above zero when using those maps.

`alphaMode: "mask"` discards fragments below `alphaCutoff` (default 0.5) in both the surface and shadow passes. `"opaque"` ignores coverage, and `"blend"` retains transparency without writing depth.

Run `bun packages/core/src/cli/index.ts run --root packages/core/test/fixtures/maps --width 960 --height 640` and press Space. The four spheres demonstrate normal, metallic/roughness, occlusion and emission maps from left to right. The foreground card switches between solid and masked.

### Environment lighting

Use `bakeEnvironment` from `partsandpatterns/render` to create a reusable texture. This example assumes `faces` contains six decoded square sRGB images of equal size, ordered +X, −X, +Y, −Y, +Z, −Z. The side faces have +Y at the top. The +Y and −Y faces have −Z and +Z at the top respectively.

```ts
const environment = assets.add(Texture, bakeEnvironment(faces));
world.spawn(...camera3D({
  environment,
  environmentIntensity: 0.85,
  skybox: true,
  shadowDistance: 90,
  msaa: true
}));
```

Alternatively pass a function `(x, y, z) => [red, green, blue]` receiving a unit direction and returning linear radiance. The optional second argument sets the sky face size from 8 to 128 texels, defaulting to 32. Bake once during loading or save the resulting width, height and RGBA bytes for reuse. The synchronous CPU cost grows with the square of the face size.

The texture packs the six sky faces, four additional GGX roughness levels, diffuse irradiance divided by π and a split-sum BRDF lookup table. Radiance is square-root encoded up to 16 per channel. `StandardMaterial` applies ambient occlusion to both diffuse and specular environment light. Set `skybox: false` to keep the lighting with a plain background. The ambient resource is additive, so reduce its brightness if the sky already supplies enough fill light.

### Shadow atlas and multisampling

Enable `shadows: true` on a light, add `CastShadows()` to occluders and `ReceiveShadows()` to shaded meshes. Each camera selects the first eligible shadow-casting light of each type on its layers. Other lights still contribute direct illumination. A shared 2048×2048 depth atlas holds up to ten views.

- Directional light uses three camera-fitted cascades. The last ends at the nearer of the camera far plane and `shadowDistance` (default 120 world units).
- Point light uses six 90° faces. Spot light uses a perspective projection fitted to its cone. A shadowed spot needs an outer half-angle strictly between zero and π/2. Both local lights need a positive range.
- Each view redraws the casters, including offscreen meshes. Alpha masks apply in every view. The renderer clamps the 3×3 depth comparison filter to its tile.

`Camera2D`, `Camera3D` and `camera3D` accept `msaa: true` to request four samples per pixel. The renderer resolves linear color before the post-processing chain or before another camera samples a render texture. Unsupported devices, allocation failures and passes that must load an existing offscreen color attachment use single sampling. UI is drawn after the resolve. Depth-tested gizmos draw into the multisample pass when enabled.

Run `bun packages/core/src/cli/index.ts run --root packages/core/test/fixtures/lighting --width 860 --height 520`. Press E for the environment, B to hide the sky, M for MSAA and S for shadows. Space cycles through directional, point, spot, combined and environment-only lighting. Escape exits.

### Additive blending

Set `StandardMaterial({ alphaMode: "additive" })`, or use `blend: "additive"` on
`CustomMaterial` or `ParticleEmitter`. Each draw adds its RGB multiplied by
source alpha to the existing color. Overlapping glows brighten without dimming
what is behind them. Additive draws depth-test without writing depth by default.
Emitters keep standard alpha blending unless you opt in.
