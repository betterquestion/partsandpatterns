struct PostUniforms {
  // x = mode (0=bright extract, 1=blur H, 2=blur V, 3=composite)
  // y = threshold (mode 0) / blur_step (modes 1,2) / bloom_intensity (mode 3)
  // z = exposure
  // w = saturation
  params0: vec4<f32>,
  // x = tonemap_mode (0=none, 1=reinhard, 2=aces)
  // y = is_overlay (0=opaque target, 1=overlay blend)
  // z = reserved
  // w = reserved
  params1: vec4<f32>,
};

@group(2) @binding(0) var u_tex0: texture_2d<f32>;
@group(2) @binding(1) var u_tex1: texture_2d<f32>;
@group(3) @binding(0) var<uniform> u_post: PostUniforms;

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VertexOutput {
  var out: VertexOutput;
  var pos = vec2<f32>(-1.0, -1.0);
  var uv = vec2<f32>(0.0, 1.0);
  if (vid == 1u) {
    pos = vec2<f32>(3.0, -1.0);
    uv = vec2<f32>(2.0, 1.0);
  } else if (vid == 2u) {
    pos = vec2<f32>(-1.0, 3.0);
    uv = vec2<f32>(0.0, -1.0);
  }
  out.clip_position = vec4<f32>(pos, 0.0, 1.0);
  out.uv = uv;
  return out;
}

fn aces_tonemap(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn sample_bilinear_clamped(tex: texture_2d<f32>, uv: vec2<f32>) -> vec4<f32> {
  let dims_i = vec2<i32>(textureDimensions(tex, 0));
  let dims = vec2<f32>(dims_i);
  let max_coord = max(dims_i - vec2<i32>(1, 1), vec2<i32>(0, 0));
  let clamped = clamp(uv, vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0));
  let fcoord = clamped * dims - vec2<f32>(0.5, 0.5);
  let base = vec2<i32>(floor(fcoord));
  let frac = fract(fcoord);

  let c00 = clamp(base, vec2<i32>(0, 0), max_coord);
  let c10 = clamp(base + vec2<i32>(1, 0), vec2<i32>(0, 0), max_coord);
  let c01 = clamp(base + vec2<i32>(0, 1), vec2<i32>(0, 0), max_coord);
  let c11 = clamp(base + vec2<i32>(1, 1), vec2<i32>(0, 0), max_coord);

  let t00 = textureLoad(tex, c00, 0);
  let t10 = textureLoad(tex, c10, 0);
  let t01 = textureLoad(tex, c01, 0);
  let t11 = textureLoad(tex, c11, 0);

  let top = mix(t00, t10, frac.x);
  let bot = mix(t01, t11, frac.x);
  return mix(top, bot, frac.y);
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let mode = i32(round(u_post.params0.x));
  let px = vec2<i32>(floor(in.clip_position.xy));

  if (mode == 0) {
    // Bright-pass threshold + 2x2 box downsample
    let dims = vec2<i32>(textureDimensions(u_tex0, 0));
    let max_c = max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0));
    let base = px * 2;
    let s0 = textureLoad(u_tex0, clamp(base, vec2<i32>(0, 0), max_c), 0).rgb;
    let s1 = textureLoad(u_tex0, clamp(base + vec2<i32>(1, 0), vec2<i32>(0, 0), max_c), 0).rgb;
    let s2 = textureLoad(u_tex0, clamp(base + vec2<i32>(0, 1), vec2<i32>(0, 0), max_c), 0).rgb;
    let s3 = textureLoad(u_tex0, clamp(base + vec2<i32>(1, 1), vec2<i32>(0, 0), max_c), 0).rgb;
    let c = max((s0 + s1 + s2 + s3) * 0.25, vec3<f32>(0.0));
    let threshold = max(u_post.params0.y, 0.0);
    let brightness = max(c.r, max(c.g, c.b));
    let contrib = max(brightness - threshold, 0.0) / max(brightness, 1e-5);
    return vec4<f32>(c * contrib, 1.0);
  }

  if (mode == 1 || mode == 2) {
    // 9-tap separable Gaussian blur (H or V)
    let dims = vec2<i32>(textureDimensions(u_tex0, 0));
    let max_c = max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0));
    let step = max(1, i32(round(u_post.params0.y)));
    let dir = select(vec2<i32>(0, step), vec2<i32>(step, 0), mode == 1);

    let c0 = textureLoad(u_tex0, clamp(px, vec2<i32>(0, 0), max_c), 0).rgb;
    var acc = c0 * 0.22702703;
    acc += (textureLoad(u_tex0, clamp(px + dir, vec2<i32>(0, 0), max_c), 0).rgb +
            textureLoad(u_tex0, clamp(px - dir, vec2<i32>(0, 0), max_c), 0).rgb) * 0.19459459;
    acc += (textureLoad(u_tex0, clamp(px + dir * 2, vec2<i32>(0, 0), max_c), 0).rgb +
            textureLoad(u_tex0, clamp(px - dir * 2, vec2<i32>(0, 0), max_c), 0).rgb) * 0.12162162;
    acc += (textureLoad(u_tex0, clamp(px + dir * 3, vec2<i32>(0, 0), max_c), 0).rgb +
            textureLoad(u_tex0, clamp(px - dir * 3, vec2<i32>(0, 0), max_c), 0).rgb) * 0.05405405;
    acc += (textureLoad(u_tex0, clamp(px + dir * 4, vec2<i32>(0, 0), max_c), 0).rgb +
            textureLoad(u_tex0, clamp(px - dir * 4, vec2<i32>(0, 0), max_c), 0).rgb) * 0.01621622;
    return vec4<f32>(acc, 1.0);
  }

  // Mode 3: Composite HDR + Bloom -> Exposure -> Saturation -> Tonemap -> sRGB
  let hdr_dims = vec2<i32>(textureDimensions(u_tex0, 0));
  let hdr_max = max(hdr_dims - vec2<i32>(1, 1), vec2<i32>(0, 0));
  let hdr = textureLoad(u_tex0, clamp(px, vec2<i32>(0, 0), hdr_max), 0);
  let bloom = sample_bilinear_clamped(u_tex1, in.uv).rgb;

  let bloom_intensity = max(u_post.params0.y, 0.0);
  let exposure = max(u_post.params0.z, 0.0);
  let saturation = max(u_post.params0.w, 0.0);
  let tonemap_mode = u_post.params1.x;
  let is_overlay = u_post.params1.y;

  var color = max(hdr.rgb, vec3<f32>(0.0)) + max(bloom, vec3<f32>(0.0)) * bloom_intensity;
  color = color * exposure;
  let luma = dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
  color = max(mix(vec3<f32>(luma), color, saturation), vec3<f32>(0.0));

  var mapped = color;
  if (tonemap_mode > 1.5) {
    mapped = aces_tonemap(color);
  } else if (tonemap_mode > 0.5) {
    mapped = color / (color + vec3<f32>(1.0));
  } else {
    mapped = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  let srgb = pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  let bloom_energy = max(bloom.r, max(bloom.g, bloom.b)) * bloom_intensity;
  let out_alpha = select(1.0, clamp(hdr.a + bloom_energy, 0.0, 1.0), is_overlay > 0.5);
  return vec4<f32>(srgb, out_alpha);
}
