@group(1) @binding(0) var<uniform> vp: mat4x4<f32>;
@group(1) @binding(1) var<uniform> model: mat4x4<f32>;
@group(3) @binding(0) var<uniform> params: vec4<f32>;

@vertex
fn vs_main(@location(0) p: vec3<f32>) -> @builtin(position) vec4<f32> {
  let local = vec4<f32>(p.x + params.x, p.yz, 1.0);
  return vp * (model * local);
}

@fragment
fn fs_main() -> @location(0) vec4<f32> {
  return vec4<f32>(0.2, 0.6, 0.9, params.y);
}
