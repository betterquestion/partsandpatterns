# `@partsandpatterns/upscaling`

Automatic, hardware-aware upscaling for Parts & Patterns 3D cameras.

## Overview

`@partsandpatterns/upscaling` provides a single optional package that detects available upscaling implementations at runtime, selects a suitable default without game-side hardware detection, and lets developers and players inspect or override the active provider and quality preset.

## Installation

Install the `.tgz` asset of an `upscaling@…` [release](https://github.com/betterquestion/partsandpatterns/releases) next to `partsandpatterns`:

```bash
bun add <asset-url>
```

## Quick start

```ts
import { createGame, DefaultFeatures, Startup, system } from "partsandpatterns";
import { Commands } from "partsandpatterns/ecs";
import { camera3D } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";
import { Upscaler, Upscaling, UpscalingFeature } from "@partsandpatterns/upscaling";

const game = createGame()
  .use(DefaultFeatures)
  .use(new UpscalingFeature({ quality: "quality" }))
  .addSystem(
    Startup,
    system({ commands: Commands, upscaling: Upscaling }, ({ commands, upscaling }) => {
      console.log("Available upscalers:", upscaling.available());
      console.log("Active upscaler:", upscaling.active());

      commands.spawn(
        ...camera3D({
          transform: Transform.fromXYZ(0, 4, 8).lookingAt(0, 0, 0),
          tonemapping: "aces"
        }),
        Upscaler({ method: "auto", quality: "quality" })
      );
    })
  );

export default game;
```

## Dynamic resolution

Opt in on a window camera by passing an options object. An empty object uses the defaults shown here.

```ts
Upscaler({
  method: "auto",
  quality: "quality",
  dynamicResolution: { targetFps: 60, minScale: 0.5, maxScale: 1 }
})
```

The camera starts at the preset scale, clamped to the configured range. Changing the preset scale, scale limits, or FPS target restarts adaptation. Set `dynamicResolution` to `null` to return to fixed quality. The FPS target must be finite and positive, with `0 < minScale <= maxScale <= 1`. Render textures retain their fixed dimensions.

Every 12 valid frames, the controller discards the fastest and slowest samples and averages the remaining unscaled frame times. It lowers scale by 0.05 above 105% of the frame budget and raises it by 0.05 below 90%. Between those thresholds it holds steady.

All cameras observe the same total frame time. CPU bottlenecks can drive scale down without improving FPS, and a frame cap at the target can prevent recovery. Choose a target below the cap to leave room for recovery.

## Runtime selection and diagnostics

Use the `Upscaling` ECS resource to inspect available providers and switch implementations at runtime:

```ts
upscaling.available();     // e.g. ["taau", "fsr1", "bilinear"]
upscaling.active();        // e.g. "taau"
upscaling.set("fsr1");     // override active provider
upscaling.set("auto");     // return to automatic hardware-aware selection
upscaling.setQuality("balanced");

upscaling.inspect("dlss");
// {
//   id: "dlss",
//   label: "NVIDIA DLSS Super Resolution",
//   implemented: false,
//   supported: false,
//   available: false,
//   reason: "unsupported-gpu",
//   detail: "..."
// }
```

Per-camera overrides can be configured on `Upscaler`:

- `method`: `"auto"` (inherits global `Upscaling` selection) or a specific provider ID. Unavailable methods fall back gracefully to the highest-priority available provider.
- `quality`: `"native"`, `"quality"`, `"balanced"`, `"performance"`, `"ultra-performance"`, or `null` to inherit `Upscaling.quality()`.
- `sharpness`: sharpening strength for temporal providers (default `0.2`).
- `enabled`: toggle upscaling on or off without removing the component.
- `reset`: increment on camera cuts to invalidate temporal history.

## Quality presets

| Preset | Per-axis scale | 1080p internal | 720p internal |
| --- | ---: | --- | --- |
| `native` | 1.000× | 1920×1080 | 1280×720 |
| `quality` | 0.667× (1/1.5) | 1280×720 | 853×480 |
| `balanced` | 0.588× (1/1.7) | 1129×635 | 753×424 |
| `performance` | 0.500× (1/2.0) | 960×540 | 640×360 |
| `ultra-performance` | 0.333× (1/3.0) | 640×360 | 427×240 |

## Providers

Default auto-selection priority: `dlss` → `metalfx` → `xess` → `fsr` → `taau` → `fsr1` → `bilinear`.

| ID | Implementation | Kind | Status | Capability |
| --- | --- | --- | --- | --- |
| `taau` | Portable WGSL TAAU | Temporal | **Implemented** (portable) | Built-in |
| `fsr1` | AMD FSR 1 (WGSL EASU + RCAS) | Spatial | **Implemented** (portable) | Built-in |
| `bilinear` | Portable WGSL Bilinear | Spatial | **Implemented** (portable) | Built-in |
| `dlss` | NVIDIA DLSS Super Resolution | Temporal | Reserved (native plugin) | `upscaling.dlss` |
| `fsr` | AMD FidelityFX FSR 2/3 | Temporal | Reserved (native plugin) | `upscaling.fsr` |
| `xess` | Intel XeSS | Temporal | Reserved (native plugin) | `upscaling.xess` |
| `metalfx` | Apple MetalFX | Temporal | Reserved (native plugin) | `upscaling.metalfx` |

Reserved native providers automatically activate if a compatible native reconstruction plugin registers their capability (`PARTS_AND_PATTERNS_CAP_RECONSTRUCTION` + `report_capability("upscaling.<id>", 1, ...)`) and gracefully decline without blocking startup when unsupported or absent.

## Export configuration

By default, `partsandpatterns build` includes all applicable, redistributable native provider binaries for the target platform. Restrict included providers in `partsandpatterns.config.ts` to reduce distribution size or comply with licensing requirements:

```ts
import { defineConfig } from "partsandpatterns/cli";

export default defineConfig({
  upscaling: {
    include: ["fsr"]
  }
});
```

Use `include: []` (or only portable IDs such as `["taau", "fsr1"]`) to omit all native vendor SDK binaries from exported builds.

## Vendor licensing and redistribution requirements

| Provider | License / Terms | Redistribution notes |
| --- | --- | --- |
| Portable WGSL TAAU & Bilinear | MIT (`partsandpatterns`) | Built into the engine; freely redistributable. |
| AMD FSR 1 (WGSL EASU + RCAS) | MIT ([`packages/native/LICENSE-FSR1.txt`](../native/LICENSE-FSR1.txt)) | Built into the engine; retain AMD's MIT copyright notice. |
| AMD FidelityFX FSR 2 / FSR 3 (`fsr`) | MIT (AMD FidelityFX SDK) | Open-source and freely redistributable with attribution when the native provider is added. |
| NVIDIA DLSS (`dlss`) | NVIDIA DLSS SDK License (proprietary) | Requires accepting the NVIDIA DLSS SDK EULA; redistributable runtime DLLs/SOs (`nvngx_dlss`) must follow NVIDIA's redistribution and branding guidelines. |
| Intel XeSS (`xess`) | Intel XeSS SDK License (proprietary/binary) | Redistributable binary SDK (`libxess`) subject to Intel's SDK license terms and attribution requirements. |
| Apple MetalFX (`metalfx`) | Apple SDK / OS system framework | Provided by macOS/iOS (`MetalFX.framework`); no third-party binary redistribution required. |

When shipping a commercial title, review each enabled vendor SDK's current license and use `upscaling.include` in `partsandpatterns.config.ts` to exclude any provider you do not wish to redistribute.

## Quality, temporal stability, and GPU performance evaluation

Measured at 1280×720 on a 15-object PBR scene (checkerboard floor, directional shadow map, 4 point lights, ACES tonemapping) after 40 frames using `UpscalingFeature` + `Upscaler` against a native 1280×720 TAA reference (Mesa 26.2.5 Vulkan, FP16 enabled):

| Provider | Preset | Internal size | PSNR vs native (dB) | Mean abs RGB error (/255) |
| --- | --- | --- | ---: | ---: |
| `taau` | `native` | 1280×720 | ref | 0.00 |
| `taau` | `quality` | 853×480 | 46.53 | 0.24 |
| `taau` | `balanced` | 753×424 | 45.28 | 0.30 |
| `taau` | `performance` | 640×360 | 44.32 | 0.37 |
| `taau` | `ultra-performance` | 427×240 | 40.26 | 0.60 |
| `fsr1` | `quality` | 853×480 | 40.81 | 0.72 |
| `fsr1` | `balanced` | 753×424 | 40.35 | 0.73 |
| `fsr1` | `performance` | 640×360 | 39.79 | 0.75 |
| `bilinear` | `quality` | 853×480 | 41.46 | 0.38 |
| `bilinear` | `performance` | 640×360 | 39.36 | 0.53 |

- **Temporal stability (`taau` Quality, frame 39 vs frame 40):** 50.42 dB PSNR, 0.14 / 255 mean absolute RGB difference.
- **GPU frame time scaling:** On headless Xvfb Vulkan (`llvmpipe`), `taau` Quality reduced median GPU pass time from 52.06 ms (native) to 27.57 ms (~1.9× faster), Balanced to 26.11 ms (~2.0× faster), and Ultra Performance to 19.05 ms (~2.7× faster). On hardware Intel N100 Mesa Vulkan at 1280×720 (see [`.docs/rendering-and-subsystems.md`](../../.docs/rendering-and-subsystems.md)), 50% scale (`performance`) reduces median summed GPU pass time from 4.72 ms to 2.46 ms (bilinear) / 3.36 ms (FSR 1) in Materials Gallery, and from 9.04 ms to 4.64 ms (FSR 1) under heavier 8-light shading.

