@group(1) @binding(0) var<uniform> vp: mat4x4<f32>;
@group(1) @binding(1) var<uniform> model: mat4x4<f32>;
@group(3) @binding(0) var<uniform> offset: vec4<f32>;
@group(0) @binding(0) var<storage, read> heights: array<vec4<f32>>;

struct Out {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(instance_index) i: u32, @location(0) pos: vec3<f32>, @location(2) uv: vec2<f32>) -> Out {
  let center = vec2(offset.x, (heights[i].x - 0.5) * 800.0);
  return Out(vp * model * vec4(pos.xy + center, pos.z, 1.0), uv);
}

@fragment
fn fs_main(in: Out) -> @location(0) vec4<f32> {
  let d = length(in.uv - 0.5);
  if (d > 0.5) { discard; }
  let color = mix(vec3(1.0, 0.77, 0.34), vec3(1.0, 0.13, 0.28), in.uv.y);
  return vec4(color * (1.0 - smoothstep(0.48, 0.5, d)), 1.0);
}
