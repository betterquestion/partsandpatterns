import { enableComponentRevisionTracking } from "../ecs/component.ts";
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
  type Handle,
  type ComponentInput
} from "../ecs/index.ts";
import {
  Color,
  Mat4,
  Ray,
  Vec2,
  Vec3,
  type QuatLike,
  type Vec2Like,
  type Vec3Like
} from "../math/index.ts";
import { GlobalTransform, Transform, type TransformInstance } from "../transform/index.ts";
import type { StandardMaterialData } from "./material.ts";
import type { MeshData, TextureData } from "./mesh.ts";

export type VisibilityMode = "inherited" | "visible" | "hidden";

export const InheritedVisibility = Component.Struct("InheritedVisibility", {
  visible: bool(true)
});
enableComponentRevisionTracking(InheritedVisibility);

export const Visibility = Component.Struct(
  "Visibility",
  {
    mode: managed<VisibilityMode>(() => "inherited")
  },
  {
    requires: [() => InheritedVisibility({ visible: true })]
  }
);
enableComponentRevisionTracking(Visibility);

export const RenderLayers = Component.Struct("RenderLayers", {
  mask: u32(1)
});

export type ProjectionType = "perspective" | "orthographic";

export interface ViewportSize {
  readonly width: number,
  readonly height: number
}

export interface Camera2DProjectionInput {
  readonly zoom: number,
  readonly near?: number,
  readonly far?: number
}

export interface Camera3DProjectionInput {
  readonly projectionType: ProjectionType,
  readonly fovY: number,
  readonly near: number,
  readonly far: number,
  readonly orthoScale: number
}

export type CameraTransformInput =
  | Mat4
  | { readonly matrix: { toMat4(): Mat4 } | Mat4 }
  | { readonly position: Vec3Like, readonly rotation: QuatLike, readonly scale: Vec3Like };

function resolveCameraWorldMatrix(transform: CameraTransformInput): Mat4 {
  if(transform instanceof Mat4) {
    return transform;
  }
  if("matrix" in transform) {
    return transform.matrix instanceof Mat4 ? transform.matrix : transform.matrix.toMat4();
  }
  return Mat4.fromTRS(transform.position, transform.rotation, transform.scale);
}

function readScreenX(point: Vec2Like): number {
  return Array.isArray(point) ? point[0] : (point as { readonly x: number }).x;
}

function readScreenY(point: Vec2Like): number {
  return Array.isArray(point) ? point[1] : (point as { readonly y: number }).y;
}

const BaseCamera3D = Component.Struct(
  "Camera3D",
  {
    projectionType: managed<ProjectionType>(() => "perspective"),
    fovY: f32(Math.PI / 3),
    near: f32(0.1),
    far: f32(1000),
    orthoScale: f32(10),
    clearColor: color(0.05, 0.06, 0.09, 1),
    target: handle<TextureData>(),
    msaa: bool(false),
    environment: handle<TextureData>(),
    environmentIntensity: f32(1),
    skybox: bool(true),
    upscaling: managed<"bilinear" | "fsr1">(() => "bilinear"),
    renderScale: f32(1),
    shadowDistance: f32(120),
    order: i32(0),
    active: bool(true)
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

export const Camera3D = Object.assign(BaseCamera3D, {
  /** Convert logical screen coordinates (top-left origin) into a world-space picking ray. */
  screenToRay(
    camera: Camera3DProjectionInput,
    transform: CameraTransformInput,
    screenPoint: Vec2Like,
    viewport: ViewportSize
  ): Ray {
    const width = viewport.width > 0 ? viewport.width : 1;
    const height = viewport.height > 0 ? viewport.height : 1;
    const aspect = width / height;
    const ndcX = (readScreenX(screenPoint) / width) * 2 - 1;
    const ndcY = 1 - (readScreenY(screenPoint) / height) * 2;
    const worldMat = resolveCameraWorldMatrix(transform);
    const viewMat = worldMat.invert() ?? Mat4.identity();
    const projMat =
      camera.projectionType === "orthographic"
        ? Mat4.orthographic(
          -camera.orthoScale * aspect,
          camera.orthoScale * aspect,
          -camera.orthoScale,
          camera.orthoScale,
          camera.near,
          camera.far
        )
        : Mat4.perspective(camera.fovY, aspect, camera.near, camera.far);
    const invVP = projMat.multiply(viewMat).invert();
    const cameraPos = new Vec3(worldMat.data[12]!, worldMat.data[13]!, worldMat.data[14]!);
    if(!invVP) {
      return new Ray(cameraPos, worldMat.transformVector([0, 0, -1]));
    }
    const nearPoint = invVP.transformPoint([ndcX, ndcY, 0]);
    const farPoint = invVP.transformPoint([ndcX, ndcY, 1]);
    const direction = farPoint.sub(nearPoint);
    const origin = camera.projectionType === "orthographic" ? nearPoint : cameraPos;
    return new Ray(origin, direction);
  }
});

const BaseCamera2D = Component.Struct(
  "Camera2D",
  {
    zoom: f32(1),
    near: f32(-1000),
    far: f32(1000),
    clearColor: color(0.05, 0.06, 0.09, 1),
    target: handle<TextureData>(),
    msaa: bool(false),
    order: i32(0),
    active: bool(true)
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

export const Camera2D = Object.assign(BaseCamera2D, {
  /** Convert logical screen coordinates (top-left origin) into 2D world coordinates. */
  screenToWorld(
    camera: Camera2DProjectionInput,
    transform: CameraTransformInput,
    screenPoint: Vec2Like,
    viewport: ViewportSize
  ): Vec2 {
    const width = viewport.width > 0 ? viewport.width : 1;
    const height = viewport.height > 0 ? viewport.height : 1;
    const zoom = Math.max(0.001, camera.zoom);
    const localX = (readScreenX(screenPoint) - width * 0.5) / zoom;
    const localY = (height * 0.5 - readScreenY(screenPoint)) / zoom;
    const worldMat = resolveCameraWorldMatrix(transform);
    const worldPoint = worldMat.transformPoint([localX, localY, 0]);
    return new Vec2(worldPoint.x, worldPoint.y);
  }
});

export type FogMode = "linear" | "exp" | "exp2";

export const Fog = Component.Struct(
  "Fog",
  {
    mode: managed<FogMode>(() => "linear"),
    color: color(0.6, 0.7, 0.8, 1),
    start: f32(0),
    end: f32(100),
    density: f32(0.02)
  },
  { requires: [() => Camera3D()] }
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

/** Temporal AA on a 3D camera. Increment reset on cuts. */
export const TAA = Component.Struct("TAA", {
  jitterScale: f32(1),
  sequenceLength: i32(8),
  historyWeight: f32(0.875),
  sharpness: f32(0),
  reset: i32(0)
});

export const Fxaa = Component.Tag("Fxaa");

/** Opt into transform history. Increment reset on a camera cut. Jitter alone does not resolve aliases. */
export const TemporalSampling = Component.Struct("TemporalSampling", {
  debugView: managed<"off" | "depth" | "motion" | "reactive">(() => "off"),
  jitterScale: f32(0),
  sequenceLength: i32(8),
  reset: i32(0)
});

export type TonemappingMode = "none" | "reinhard" | "aces" | "agx";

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
  readonly target?: Handle<TextureData>,
  readonly order?: number,
  readonly active?: boolean,
  readonly fog?: {
    readonly mode?: FogMode,
    readonly color?: Color,
    readonly start?: number,
    readonly end?: number,
    readonly density?: number
  },
  readonly bloom?: { readonly intensity?: number, readonly threshold?: number },
  readonly colorGrading?: { readonly exposure?: number, readonly saturation?: number },
  readonly upscaling?: "bilinear" | "fsr1",
  /** Fraction of window resolution per axis, in (0, 1]. */
  readonly renderScale?: number,
  readonly fxaa?: boolean,
  readonly msaa?: boolean,
  readonly environment?: Handle<TextureData>,
  readonly environmentIntensity?: number,
  readonly skybox?: boolean,
  readonly shadowDistance?: number,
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
      target: options.target,
      upscaling: options.upscaling ?? "bilinear",
      renderScale: options.renderScale ?? 1,
      msaa: options.msaa ?? false,
      environment: options.environment,
      environmentIntensity: options.environmentIntensity ?? 1,
      skybox: options.skybox ?? true,
      shadowDistance: options.shadowDistance ?? 120,
      order: options.order ?? 0,
      active: options.active ?? true
    })
  ];

  if(options.transform) {
    components.push(options.transform);
  }
  if(options.fog) components.push(Fog(options.fog));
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
  if(options.fxaa) components.push(Fxaa());
  if(options.tonemapping) {
    components.push(Tonemapping({ mode: options.tonemapping }));
  }

  return components;
}

/** Attach to a mesh with four joint influences per vertex. AnimationFeature supplies the pose. */
export const Skin = Component.Struct("Skin", {
  matrices: managed<Float32Array | null>(() => null)
});

export const MeshMaterial = Component.Struct("MeshMaterial", {
  material: handle<StandardMaterialData>(),
  tint: color(1, 1, 1, 1)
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
