// Frame-local diagnostics use one nearest texel per output pixel.
@group(2) @binding(0) var source: texture_2d<f32>;
@group(2) @binding(1) var reactive: texture_2d<f32>;
@group(3) @binding(0) var<uniform> params: vec4<f32>;

@fragment
fn fs_main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let size = textureDimensions(source, 0);
  let coord = min(vec2<u32>(uv * vec2<f32>(size)), size - vec2<u32>(1u));
  let value = textureLoad(source, vec2<i32>(coord), 0);
  if (params.x == 0.0) {
    // Expand differences near the far plane for perspective projections.
    let depth = max(0.0, 1.0 - value.x);
    let shade = select(depth, 1.0 - exp(-8.0 * sqrt(depth)), params.y > 0.0);
    return vec4<f32>(vec3<f32>(shade), 1.0);
  }
  var mask = 0.0;
  if (params.z > 0.0) { mask = clamp(textureLoad(reactive, vec2<i32>(coord), 0).a, 0.0, 1.0); }
  if (params.x == 2.0) { return vec4<f32>(vec3<f32>(mask), 1.0); }
  if (value.w == 0.0) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
  let pixels = value.xy * vec2<f32>(size);
  let color = vec3<f32>(vec2<f32>(0.5) + pixels / 32.0, 0.5);
  return vec4<f32>(color * (1.0 - mask), 1.0);
}
