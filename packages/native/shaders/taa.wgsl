// History is linear scene RGB with reversed device depth in alpha. Stable
// velocity addresses the output grid, so jitter is not added a second time.
@group(2) @binding(0) var scene: texture_2d<f32>;
@group(2) @binding(1) var history: texture_2d<f32>;
@group(2) @binding(2) var velocity: texture_2d<f32>;
@group(2) @binding(3) var depth: texture_2d<f32>;
@group(2) @binding(4) var mask: texture_2d<f32>;
@group(2) @binding(5) var linear_filter: sampler;
@group(3) @binding(0) var<uniform> settings: vec4<f32>;

@fragment
fn fs_main(@builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(pos.xy);
  let size = vec2<i32>(textureDimensions(scene));
  let now = textureLoad(scene, p, 0).rgb;
  let z = 1.0 - textureLoad(depth, p, 0).r;
  let v = textureLoad(velocity, p, 0);
  let stationary = settings.w > 0.0 && all(abs(v.xy) < vec2<f32>(0.000001));
  let prev = uv + v.xy;
  if (settings.x <= 0.0 || (v.w == 0.0 && !(stationary && z == 0.0)) ||
      any(prev < vec2<f32>(0.0)) || any(prev >= vec2<f32>(1.0))) {
    return vec4<f32>(now, z);
  }
  let old = textureSampleLevel(history, linear_filter, prev, 0.0);
  let expected = select(0.0, 1.0 - v.z, v.w > 0.0);
  let mismatch = abs(old.a - expected) > max(0.0006, expected * 0.04);
  if (mismatch && !stationary) { return vec4<f32>(now, z); }
  var lo = now;
  var hi = now;
  var sum = vec3<f32>(0.0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let q = clamp(p + vec2<i32>(x,y), vec2<i32>(0), size - vec2<i32>(1));
      let c = textureLoad(scene, q, 0).rgb;
      lo = min(lo, c);
      hi = max(hi, c);
      sum += c;
    }
  }
  var weight = settings.x;
  if (settings.z > 0.0) { weight *= 1.0 - clamp(textureLoad(mask, p, 0).a, 0.0, 1.0); }
  let result = mix(now, clamp(old.rgb, lo, hi), weight);
  return vec4<f32>(clamp(result + (now - sum / 9.0) * settings.y * weight, lo, hi), z);
}
