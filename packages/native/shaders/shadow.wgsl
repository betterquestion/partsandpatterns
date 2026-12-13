struct ShadowFrameUniforms {
  light_view_proj: mat4x4<f32>,
};

struct DrawUniforms {
  model: mat4x4<f32>,
};

@group(1) @binding(0) var<uniform> u_shadow: ShadowFrameUniforms;
@group(1) @binding(1) var<uniform> u_draw: DrawUniforms;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) depth: f32,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let clip = u_shadow.light_view_proj * (u_draw.model * vec4<f32>(in.position, 1.0));
  out.clip_position = clip;
  if (abs(clip.w) > 1e-6) {
    out.depth = clip.z / clip.w;
  } else {
    out.depth = 1.0;
  }
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(in.depth, 0.0, 0.0, 1.0);
}
