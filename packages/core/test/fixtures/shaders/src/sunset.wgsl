@group(1) @binding(0) var<uniform> vp: mat4x4<f32>;
@group(1) @binding(1) var<uniform> model: mat4x4<f32>;
@group(2) @binding(0) var sky: texture_2d<f32>;
@group(2) @binding(1) var<storage, read> height: array<vec4<f32>>;
@group(2) @binding(2) var sky_sampler: sampler;
@group(3) @binding(0) var<uniform> tint: vec4<f32>;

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
  let uv = in.uv;
  var rgb = textureSample(sky, sky_sampler, vec2<f32>(0.5, uv.y)).rgb * tint.rgb;
  let d = length((uv - vec2<f32>(0.62, 0.42)) * vec2<f32>(1.6, 1.0));
  rgb += 0.25 * vec3<f32>(1.0, 0.67, 0.2) * exp(-5.0 * d);
  if (d < 0.161) { rgb = vec3<f32>(1.0, 0.94, 0.75); }
  let h = height[min(511u, u32(uv.x * 512.0))];
  if (uv.y > h.x) { rgb = vec3<f32>(0.78, 0.32, 0.38); }
  if (uv.y > h.y) { rgb = vec3<f32>(0.46, 0.20, 0.35); }
  if (uv.y > h.z) { rgb = vec3<f32>(0.23, 0.14, 0.29); }
  if (uv.y > h.w) { rgb = vec3<f32>(0.08, 0.07, 0.18); }
  return vec4<f32>(rgb, tint.a);
}
