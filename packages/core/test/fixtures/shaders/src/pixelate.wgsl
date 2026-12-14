@group(1) @binding(0) var<uniform> vp: mat4x4<f32>;
@group(1) @binding(1) var<uniform> model: mat4x4<f32>;
@group(2) @binding(0) var scene: texture_2d<f32>;
@group(2) @binding(1) var scene_sampler: sampler;

struct Out {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@location(0) pos: vec3<f32>, @location(2) uv: vec2<f32>) -> Out {
  return Out(vp * model * vec4<f32>(pos, 1.0), uv);
}

@fragment
fn fs_main(in: Out) -> @location(0) vec4<f32> {
  let grid = vec2<f32>(144, 90);
  let uv = (floor(in.uv * grid) + 0.5) / grid;
  let base = textureSample(scene, scene_sampler, uv).rgb;
  return vec4<f32>(base.bgr, 1.0);
}
