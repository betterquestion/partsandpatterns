import {
  bool,
  color,
  Component,
  defineResource,
  f32,
  handle,
  i32,
  managed,
  u32,
  vec2,
  vec4,
  type ComponentInput
} from "../ecs/index.ts";
import { Color } from "../math/index.ts";
import { GlobalTransform, Transform, type TransformInstance } from "../transform/index.ts";
import type { StandardMaterialData } from "./material.ts";
import type { MeshData, TextureData } from "./mesh.ts";

export type VisibilityMode = "inherited" | "visible" | "hidden";

export const InheritedVisibility = Component.Struct("InheritedVisibility", {
  visible: bool(true)
});

export const Visibility = Component.Struct(
  "Visibility",
  {
    mode: managed<VisibilityMode>(() => "inherited")
  },
  {
    requires: [() => InheritedVisibility({ visible: true })]
  }
);

export const RenderLayers = Component.Struct("RenderLayers", {
  mask: u32(1)
});

export type ProjectionType = "perspective" | "orthographic";

export const Camera3D = Component.Struct(
  "Camera3D",
  {
    projectionType: managed<ProjectionType>(() => "perspective"),
    fovY: f32(Math.PI / 3),
    near: f32(0.1),
    far: f32(1000),
    orthoScale: f32(10),
    clearColor: color(0.05, 0.06, 0.09, 1),
    order: i32(0),
    active: bool(true)
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

export const Camera2D = Component.Struct(
  "Camera2D",
  {
    zoom: f32(1),
    near: f32(-1000),
    far: f32(1000),
    clearColor: color(0.05, 0.06, 0.09, 1),
    order: i32(0),
    active: bool(true)
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

export const Bloom = Component.Struct(
  "Bloom",
  {
    intensity: f32(0.25),
    threshold: f32(1.0)
  },
  {
    requires: [() => Camera3D()]
  }
);

export const ColorGrading = Component.Struct(
  "ColorGrading",
  {
    exposure: f32(1.0),
    saturation: f32(1.0)
  },
  {
    requires: [() => Camera3D()]
  }
);

export type TonemappingMode = "none" | "reinhard" | "aces";

export const Tonemapping = Component.Struct(
  "Tonemapping",
  {
    mode: managed<TonemappingMode>(() => "aces")
  },
  {
    requires: [() => Camera3D()]
  }
);

export interface Camera3DBundleOptions {
  readonly transform?: TransformInstance | ComponentInput,
  readonly projection?:
    | { readonly type: "perspective", readonly fovY?: number, readonly near?: number, readonly far?: number }
    | { readonly type: "orthographic", readonly scale?: number, readonly near?: number, readonly far?: number },
  readonly clearColor?: Color,
  readonly order?: number,
  readonly active?: boolean,
  readonly bloom?: { readonly intensity?: number, readonly threshold?: number },
  readonly colorGrading?: { readonly exposure?: number, readonly saturation?: number },
  readonly tonemapping?: TonemappingMode
}

/** High-level typed bundle helper decomposing into plain ECS components. */
export function camera3D(options: Camera3DBundleOptions = {}): ComponentInput[] {
  const proj = options.projection;
  const components: ComponentInput[] = [
    Camera3D({
      projectionType: proj?.type ?? "perspective",
      fovY: proj?.type === "perspective" ? (proj.fovY ?? Math.PI / 3) : Math.PI / 3,
      orthoScale: proj?.type === "orthographic" ? (proj.scale ?? 10) : 10,
      near: proj?.near ?? 0.1,
      far: proj?.far ?? 1000,
      clearColor: options.clearColor ?? Color.linear(0.05, 0.06, 0.09, 1),
      order: options.order ?? 0,
      active: options.active ?? true
    })
  ];

  if(options.transform) {
    components.push(options.transform);
  }
  if(options.bloom) {
    components.push(Bloom({
      intensity: options.bloom.intensity ?? 0.25,
      threshold: options.bloom.threshold ?? 1.0
    }));
  }
  if(options.colorGrading) {
    components.push(ColorGrading({
      exposure: options.colorGrading.exposure ?? 1.0,
      saturation: options.colorGrading.saturation ?? 1.0
    }));
  }
  if(options.tonemapping) {
    components.push(Tonemapping({ mode: options.tonemapping }));
  }

  return components;
}

export const MeshMaterial = Component.Struct("MeshMaterial", {
  material: handle<StandardMaterialData>()
});

export const Mesh3D = Component.Struct(
  "Mesh3D",
  {
    mesh: handle<MeshData>()
  },
  {
    requires: [
      () => Transform(),
      () => GlobalTransform(),
      () => MeshMaterial(),
      () => Visibility()
    ]
  }
);

export const CastShadows = Component.Tag("CastShadows");
export const ReceiveShadows = Component.Tag("ReceiveShadows");

export const Sprite = Component.Struct(
  "Sprite",
  {
    texture: handle<TextureData>(),
    color: color(1, 1, 1, 1),
    width: f32(1),
    height: f32(1),
    anchor: vec2(0.5, 0.5),
    uvRect: vec4(0, 0, 1, 1),
    flipX: bool(false),
    flipY: bool(false)
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

export const DirectionalLight = Component.Struct(
  "DirectionalLight",
  {
    color: color(1, 1, 1, 1),
    illuminance: f32(10000),
    shadows: bool(false)
  },
  {
    requires: [() => Transform(), () => GlobalTransform()]
  }
);

export const PointLight = Component.Struct(
  "PointLight",
  {
    color: color(1, 1, 1, 1),
    intensity: f32(800),
    range: f32(20),
    shadows: bool(false)
  },
  {
    requires: [() => Transform(), () => GlobalTransform()]
  }
);

export const SpotLight = Component.Struct(
  "SpotLight",
  {
    color: color(1, 1, 1, 1),
    intensity: f32(1000),
    range: f32(25),
    innerAngle: f32(0.4),
    outerAngle: f32(0.6),
    shadows: bool(false)
  },
  {
    requires: [() => Transform(), () => GlobalTransform()]
  }
);

export interface AmbientLightState {
  color: Color,
  brightness: number
}

export const AmbientLight = defineResource<AmbientLightState>("AmbientLight", () => ({
  color: Color.linear(0.15, 0.17, 0.22, 1),
  brightness: 0.35
}));
export type AmbientLight = Readonly<AmbientLightState>;
