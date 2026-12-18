struct PostUniforms {
  // x = mode (0=bright extract, 1=blur H, 2=blur V, 3=composite)
  // y = threshold (mode 0) / blur_step (modes 1,2) / bloom_intensity (mode 3)
  // z = exposure
  // w = saturation
  params0: vec4<f32>,
  // x = tonemap_mode (0=none, 1=reinhard, 2=aces, 3=agx)
  // y = is_overlay (0=opaque target, 1=overlay blend)
  // z = fxaa
  // w = spatial upscale
  params1: vec4<f32>,
  // x = taa display sharpening (unfused path only; history remains unsharpened)
  // y = derive overlay alpha from TAA history depth (1 - depth > 0)
  params2: vec4<f32>,
};

@group(2) @binding(0) var u_tex0: texture_2d<f32>;
@group(2) @binding(1) var u_tex1: texture_2d<f32>;
@group(2) @binding(2) var u_linear: sampler;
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

// AgX base look, Rec.2020 primaries. Polynomial fit of the sigmoid by
// Benjamin Wrensch (https://iolite-engine.com/blog_posts/minimal_agx_implementation).
fn agx(rgb: vec3<f32>) -> vec3<f32> {
  let to_wide = mat3x3<f32>(
    vec3<f32>(0.6274, 0.0691, 0.0164), vec3<f32>(0.3293, 0.9195, 0.0880), vec3<f32>(0.0433, 0.0113, 0.8956));
  let to_srgb = mat3x3<f32>(
    vec3<f32>(1.6605, -0.1246, -0.0182), vec3<f32>(-0.5876, 1.1329, -0.1006), vec3<f32>(-0.0728, -0.0083, 1.1187));
  let inset = mat3x3<f32>(
    vec3<f32>(0.856627, 0.137319, 0.111898), vec3<f32>(0.095121, 0.761242, 0.076799), vec3<f32>(0.048252, 0.101439, 0.811302));
  let outset = mat3x3<f32>(
    vec3<f32>(1.127101, -0.141330, -0.141330), vec3<f32>(-0.110607, 1.157824, -0.110607), vec3<f32>(-0.016494, -0.016494, 1.251936));
  let ev = log2(max(inset * (to_wide * rgb), vec3<f32>(1e-10)));
  let x = saturate((ev + vec3<f32>(12.47393)) / 16.5);
  let x2 = x * x;
  let x4 = x2 * x2;
  let y = x4 * (15.5 * x2 - 40.14 * x + vec3<f32>(31.96))
        + x2 * (vec3<f32>(0.4298) - 6.868 * x) + 0.1191 * x - vec3<f32>(0.00232);
  return saturate(to_srgb * pow(max(outset * y, vec3<f32>(0.0)), vec3<f32>(2.2)));
}

// Compress HDR luminance for edge detection. Filter RGBA together so
// transparent camera overlays retain their edge coverage.
fn edge_luma(c: vec4<f32>) -> f32 {
  let y = max(0.0, dot(c.rgb, vec3<f32>(0.2126, 0.7152, 0.0722)));
  return sqrt(y / (1.0 + y));
}

fn fxaa(center: vec4<f32>, uv: vec2<f32>, px: vec2<i32>, dims: vec2<i32>) -> vec4<f32> {
  let hi = dims - vec2<i32>(1);
  let nw = edge_luma(textureLoad(u_tex0, clamp(px + vec2<i32>(-1,-1), vec2<i32>(0), hi), 0));
  let ne = edge_luma(textureLoad(u_tex0, clamp(px + vec2<i32>(1,-1), vec2<i32>(0), hi), 0));
  let sw = edge_luma(textureLoad(u_tex0, clamp(px + vec2<i32>(-1,1), vec2<i32>(0), hi), 0));
  let se = edge_luma(textureLoad(u_tex0, clamp(px + vec2<i32>(1,1), vec2<i32>(0), hi), 0));
  let low = min(edge_luma(center), min(min(nw, ne), min(sw, se)));
  let high = max(edge_luma(center), max(max(nw, ne), max(sw, se)));
  if (high - low < max(0.03125, high * 0.125)) { return center; }
  let gradient = vec2<f32>((sw + se) - (nw + ne), (nw + sw) - (ne + se));
  let reduce = max((nw + ne + sw + se) / 32.0, 1.0 / 128.0);
  let scale = min(abs(gradient.x), abs(gradient.y)) + reduce;
  let dir = clamp(gradient / scale, vec2<f32>(-8.0), vec2<f32>(8.0)) / vec2<f32>(dims);
  let near = 0.5 * (textureSampleLevel(u_tex0, u_linear, uv - dir / 6.0, 0.0) + textureSampleLevel(u_tex0, u_linear, uv + dir / 6.0, 0.0));
  let wide = 0.5 * near + 0.25 * (textureSampleLevel(u_tex0, u_linear, uv - dir * 0.5, 0.0) + textureSampleLevel(u_tex0, u_linear, uv + dir * 0.5, 0.0));
  let y = edge_luma(wide);
  return select(wide, near, y < low || y > high);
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
  var hdr: vec4<f32>;
  var source_px = px;
  var uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(hdr_dims);
  if (u_post.params1.w > 0.5) {
    uv = in.uv;
    source_px = clamp(vec2<i32>(uv * vec2<f32>(hdr_dims)), vec2<i32>(0), hdr_max);
    hdr = textureSampleLevel(u_tex0, u_linear, uv, 0.0);
  } else {
    hdr = textureLoad(u_tex0, px, 0);
  }
  if (u_post.params1.z > 0.5) { hdr = fxaa(hdr, uv, source_px, hdr_dims); }
  if (u_post.params2.x > 0.0) {
    let n = max(textureLoad(u_tex0, clamp(source_px + vec2<i32>(0, -1), vec2<i32>(0), hdr_max), 0).rgb, vec3<f32>(0.0));
    let s = max(textureLoad(u_tex0, clamp(source_px + vec2<i32>(0, 1), vec2<i32>(0), hdr_max), 0).rgb, vec3<f32>(0.0));
    let w = max(textureLoad(u_tex0, clamp(source_px + vec2<i32>(-1, 0), vec2<i32>(0), hdr_max), 0).rgb, vec3<f32>(0.0));
    let e = max(textureLoad(u_tex0, clamp(source_px + vec2<i32>(1, 0), vec2<i32>(0), hdr_max), 0).rgb, vec3<f32>(0.0));
    let c = max(hdr.rgb, vec3<f32>(0.0));
    let lo = min(c, min(min(n, s), min(w, e)));
    let hi = max(c, max(max(n, s), max(w, e)));
    let blur = (n + s + w + e) * 0.25;
    hdr = vec4<f32>(clamp(c + (c - blur) * u_post.params2.x, lo, hi), hdr.a);
  }
  var bloom = vec3<f32>(0.0);
  if (u_post.params0.y > 0.0) {
    bloom = textureSampleLevel(u_tex1, u_linear, in.uv, 0.0).rgb;
  }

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
  if (tonemap_mode > 2.5) {
    mapped = agx(color);
  } else if (tonemap_mode > 1.5) {
    mapped = aces_tonemap(color);
  } else if (tonemap_mode > 0.5) {
    mapped = color / (color + vec3<f32>(1.0));
  } else {
    mapped = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  let srgb = pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  let bloom_energy = max(bloom.r, max(bloom.g, bloom.b)) * bloom_intensity;
  let src_alpha = select(hdr.a, select(0.0, 1.0, hdr.a > 1e-5), u_post.params2.y > 0.5);
  let out_alpha = select(1.0, clamp(src_alpha + bloom_energy, 0.0, 1.0), is_overlay > 0.5);
  return vec4<f32>(srgb, out_alpha);
}
