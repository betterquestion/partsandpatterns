// History is unsharpened linear scene RGB with reversed device depth in alpha.
// Static surfaces reproject from depth + camera matrices; dynamic meshes write
// screen-space velocity into the optional velocity buffer.
alias F = f32;

struct TaaUniforms {
  reproject: mat4x4<f32>,
  // x = history_weight (<= 0 on reset), y = sharpness, z = has_mask, w = camera_stationary
  settings: vec4<f32>,
  // x = velocity_mode (0=none, 1=RG16F dynamic-only, 2=RGBA16F), y = jitter_ndc_x, z = jitter_ndc_y, w = unused
  motion: vec4<f32>,
  // x = exposure, y = saturation, z = tonemap_mode, w = unused
  grading: vec4<f32>,
};

@group(2) @binding(0) var scene: texture_2d<f32>;
@group(2) @binding(1) var history: texture_2d<f32>;
@group(2) @binding(2) var velocity: texture_2d<f32>;
@group(2) @binding(3) var depth: texture_2d<f32>;
@group(2) @binding(4) var mask: texture_2d<f32>;
@group(2) @binding(5) var linear_filter: sampler;
@group(3) @binding(0) var<uniform> taa: TaaUniforms;

struct TaaResult {
  history: vec4<f32>,
  display: vec3<F>,
  alpha: f32,
};

struct CompositeOutput {
  @location(0) history: vec4<f32>,
  @location(1) swapchain: vec4<f32>,
};

fn to_ycocg_weighted(c: vec3<F>) -> vec3<F> {
  let co = c.r - c.b;
  let t = c.b + co * F(0.5);
  let cg = c.g - t;
  let y = t + cg * F(0.5);
  let w = F(1.0) / (F(1.0) + max(y, F(0.0)));
  return vec3<F>(y, co, cg) * w;
}

fn from_ycocg_weighted(c: vec3<F>) -> vec3<F> {
  let u = c / max(F(1.0) - max(c.x, F(0.0)), F(1e-3));
  let t = u.x - u.z * F(0.5);
  let g = u.z + t;
  let b = t - u.y * F(0.5);
  return max(vec3<F>(b + u.y, g, b), vec3<F>(F(0.0)));
}

fn clip_aabb(ext: vec3<F>, center: vec3<F>, sample: vec3<F>) -> vec3<F> {
  let offset = sample - center;
  let units = abs(offset / max(ext, vec3<F>(F(1e-4))));
  let max_unit = max(units.x, max(units.y, units.z));
  return select(sample, center + offset / max_unit, max_unit > F(1.0));
}

fn aces_tonemap(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

// Fast Blackman-Harris-like spatial kernel in FP16 for un-jittering current samples.
fn bh_weight(offset: vec2<F>) -> F {
  let d2 = dot(offset, offset);
  let t = max(F(0.0), F(1.0) - F(0.45) * d2);
  return t * t;
}

fn resolve_taa_common(
  p: vec2<i32>,
  uv: vec2<f32>,
  size: vec2<i32>,
  now: vec3<F>,
  fallback: vec3<F>,
  scene_alpha: f32,
  sub_offset: vec2<F>,
  extra_weight: F
) -> TaaResult {
  let hi_p = size - vec2<i32>(1);
  let raw_d = textureLoad(depth, p, 0).r;
  let z = 1.0 - raw_d;

  if (taa.settings.x <= 0.0) {
    return TaaResult(vec4<f32>(vec3<f32>(fallback), z), fallback, scene_alpha);
  }

  let vel_mode = taa.motion.x;
  let cam_still = taa.settings.w > 0.5;
  var best_p = p;
  var best_d = raw_d;
  var far_d = raw_d;

  // 5-tap closest-depth velocity dilation: gives silhouette edges foreground
  // motion while providing [z_min, z_max] for disocclusion checks at zero extra fetches.
  if (!cam_still || vel_mode > 0.5) {
    let dl = textureLoad(depth, vec2<i32>(max(p.x - 1, 0), p.y), 0).r;
    let dr = textureLoad(depth, vec2<i32>(min(p.x + 1, hi_p.x), p.y), 0).r;
    let du = textureLoad(depth, vec2<i32>(p.x, max(p.y - 1, 0)), 0).r;
    let dd = textureLoad(depth, vec2<i32>(p.x, min(p.y + 1, hi_p.y)), 0).r;
    if (dl < best_d) { best_d = dl; best_p = vec2<i32>(max(p.x - 1, 0), p.y); }
    if (dr < best_d) { best_d = dr; best_p = vec2<i32>(min(p.x + 1, hi_p.x), p.y); }
    if (du < best_d) { best_d = du; best_p = vec2<i32>(p.x, max(p.y - 1, 0)); }
    if (dd < best_d) { best_d = dd; best_p = vec2<i32>(p.x, min(p.y + 1, hi_p.y)); }
    far_d = max(raw_d, max(max(dl, dr), max(du, dd)));
    // Pure interior sky (no geometry at p or any cardinal neighbor): skip
    // reprojection, history lookup, and 5-tap YCoCg neighborhood math.
    if (best_d >= 0.99999) {
      return TaaResult(vec4<f32>(vec3<f32>(fallback), 0.0), fallback, scene_alpha);
    }
  }

  var vel_uv = vec2<f32>(0.0);
  var expected_z = z;
  var has_obj_vel = false;
  var valid = true;

  if (vel_mode > 0.5) {
    let v = textureLoad(velocity, best_p, 0);
    if (vel_mode < 1.5) {
      if (v.x > 1500.0) {
        valid = false;
      } else if (v.x < 512.0) {
        vel_uv = v.xy;
        has_obj_vel = true;
      }
    } else if (v.w > 0.0) {
      vel_uv = v.xy;
      expected_z = 1.0 - v.z;
      has_obj_vel = true;
    } else if (v.x > 1500.0) {
      valid = false;
    }
  }

  if (!has_obj_vel && valid && !cam_still) {
    let curr_ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - taa.motion.yz;
    let prior_clip = taa.reproject * vec4<f32>(curr_ndc, best_d, 1.0);
    if (prior_clip.w <= 0.0) {
      valid = false;
    } else {
      let prior_ndc = prior_clip.xyz / prior_clip.w;
      if (best_d < 0.99999 && (prior_ndc.z < 0.0 || prior_ndc.z > 1.0)) {
        valid = false;
      } else {
        vel_uv = (prior_ndc.xy - curr_ndc) * vec2<f32>(0.5, -0.5);
        expected_z = select(0.0, 1.0 - prior_ndc.z, best_d < 0.99999);
      }
    }
  }

  let prev_uv = uv + vel_uv;
  if (!valid || any(prev_uv < vec2<f32>(0.0)) || any(prev_uv >= vec2<f32>(1.0))) {
    return TaaResult(vec4<f32>(vec3<f32>(fallback), z), fallback, scene_alpha);
  }

  let old = textureSampleLevel(history, linear_filter, prev_uv, 0.0);

  var depth_edge = false;
  if (!cam_still || vel_mode > 0.5) {
    let z_min = min(expected_z, 1.0 - far_d);
    let z_max = max(expected_z, 1.0 - best_d);
    let tol = max(0.002, z_max * 0.04);
    if (old.a > z_max + tol || old.a < z_min - tol) {
      return TaaResult(vec4<f32>(vec3<f32>(fallback), z), fallback, scene_alpha);
    }
    depth_edge = old.a > expected_z + max(0.002, expected_z * 0.04) && z_min == z_max;
  }

  // 5-tap cross neighborhood in tone-weighted YCoCg, shifted by y0 to avoid
  // FP16 cancellation, while accumulating a Blackman-Harris un-jittered sample.
  let y0 = to_ycocg_weighted(now);
  let w0 = bh_weight(-sub_offset);
  var filt_sum = y0 * w0;
  var filt_w = w0;

  let c1 = to_ycocg_weighted(max(vec3<F>(textureLoad(scene, vec2<i32>(max(p.x - 1, 0), p.y), 0).rgb), vec3<F>(F(0.0))));
  let w1 = bh_weight(vec2<F>(F(-1.0), F(0.0)) - sub_offset);
  filt_sum += c1 * w1; filt_w += w1;
  let d1 = c1 - y0;
  var dm = d1;
  var m2 = d1 * d1;
  var d_min = min(vec3<F>(F(0.0)), d1);
  var d_max = max(vec3<F>(F(0.0)), d1);

  let c2 = to_ycocg_weighted(max(vec3<F>(textureLoad(scene, vec2<i32>(min(p.x + 1, hi_p.x), p.y), 0).rgb), vec3<F>(F(0.0))));
  let w2 = bh_weight(vec2<F>(F(1.0), F(0.0)) - sub_offset);
  filt_sum += c2 * w2; filt_w += w2;
  let d2 = c2 - y0;
  dm += d2; m2 += d2 * d2; d_min = min(d_min, d2); d_max = max(d_max, d2);

  let c3 = to_ycocg_weighted(max(vec3<F>(textureLoad(scene, vec2<i32>(p.x, max(p.y - 1, 0)), 0).rgb), vec3<F>(F(0.0))));
  let w3 = bh_weight(vec2<F>(F(0.0), F(-1.0)) - sub_offset);
  filt_sum += c3 * w3; filt_w += w3;
  let d3 = c3 - y0;
  dm += d3; m2 += d3 * d3; d_min = min(d_min, d3); d_max = max(d_max, d3);

  let c4 = to_ycocg_weighted(max(vec3<F>(textureLoad(scene, vec2<i32>(p.x, min(p.y + 1, hi_p.y)), 0).rgb), vec3<F>(F(0.0))));
  let w4 = bh_weight(vec2<F>(F(0.0), F(1.0)) - sub_offset);
  filt_sum += c4 * w4; filt_w += w4;
  let d4 = c4 - y0;
  dm += d4; m2 += d4 * d4; d_min = min(d_min, d4); d_max = max(d_max, d4);

  let current_y = filt_sum / max(filt_w, F(1e-4));

  dm *= F(0.2);
  let m1 = y0 + dm;
  let sigma = sqrt(max(m2 * F(0.2) - dm * dm, vec3<F>(F(0.0))));

  let speed = F(length(vel_uv * vec2<f32>(size)));
  let motion_t = select(clamp(speed * F(0.25), F(0.0), F(1.0)), F(1.0), depth_edge);
  let var_ext = sigma * mix(F(1.5), F(0.85), motion_t);
  let box_min = mix(y0 + d_min, m1 - var_ext, motion_t);
  let box_max = mix(y0 + d_max, m1 + var_ext, motion_t);
  let center = (box_min + box_max) * F(0.5);
  let ext = (box_max - box_min) * F(0.5);

  let old_y = to_ycocg_weighted(max(vec3<F>(old.rgb), vec3<F>(F(0.0))));
  let clipped_y = clip_aabb(ext, center, old_y);

  var weight = min(F(0.96), F(taa.settings.x) + extra_weight);
  if (taa.settings.z > 0.5) {
    weight *= F(1.0) - clamp(F(textureLoad(mask, p, 0).a), F(0.0), F(1.0));
  }
  weight *= mix(F(1.0), F(0.72), clamp(speed * F(0.083333), F(0.0), F(1.0)));

  let resolved_y = mix(current_y, clipped_y, weight);
  let resolved = from_ycocg_weighted(resolved_y);

  var display = resolved;
  if (taa.settings.y > 0.0) {
    let sharp_y = clamp(resolved_y + (y0 - m1) * (F(taa.settings.y) * weight), m1 - ext, m1 + ext);
    display = from_ycocg_weighted(sharp_y);
  }
  return TaaResult(vec4<f32>(vec3<f32>(resolved), z), display, scene_alpha);
}

fn resolve_native(pos: vec4<f32>, uv: vec2<f32>) -> TaaResult {
  let p = vec2<i32>(pos.xy);
  let size = vec2<i32>(textureDimensions(scene));
  let now_rgba = textureLoad(scene, p, 0);
  let now = max(vec3<F>(now_rgba.rgb), vec3<F>(F(0.0)));
  let jitter_px = vec2<F>(vec2<f32>(taa.motion.y * 0.5, -taa.motion.z * 0.5) * vec2<f32>(size));
  return resolve_taa_common(p, uv, size, now, now, now_rgba.a, jitter_px, F(0.0));
}

fn resolve_upscale(uv: vec2<f32>) -> TaaResult {
  let size = vec2<i32>(textureDimensions(scene));
  let hi_p = size - vec2<i32>(1);
  let jitter_uv = vec2<f32>(taa.motion.y * 0.5, -taa.motion.z * 0.5);
  let scene_uv = clamp(uv + jitter_uv, vec2<f32>(0.0), vec2<f32>(1.0));
  let scene_pos = scene_uv * vec2<f32>(size);
  let p = clamp(vec2<i32>(floor(scene_pos)), vec2<i32>(0), hi_p);
  let delta = scene_pos - (vec2<f32>(p) + vec2<f32>(0.5));
  let sub_d2 = F(dot(delta, delta));
  let now_rgba = textureLoad(scene, p, 0);
  let now = max(vec3<F>(now_rgba.rgb), vec3<F>(F(0.0)));
  let fallback = select(now, max(vec3<F>(textureSampleLevel(scene, linear_filter, scene_uv, 0.0).rgb), vec3<F>(F(0.0))), taa.settings.x <= 0.0);
  let hit = exp(-F(5.0) * sub_d2);
  let extra_weight = (F(0.985) - F(taa.settings.x)) * (F(1.0) - hit);
  return resolve_taa_common(p, uv, size, now, fallback, now_rgba.a, vec2<F>(delta), extra_weight);
}

fn composite_output(res: TaaResult) -> CompositeOutput {
  let tonemap_mode = taa.grading.z;
  if (tonemap_mode < -0.5) {
    return CompositeOutput(res.history, vec4<f32>(max(vec3<f32>(res.display), vec3<f32>(0.0)), res.alpha));
  }
  let base = max(vec3<f32>(res.display), vec3<f32>(0.0)) * max(taa.grading.x, 0.0);
  let luma = dot(base, vec3<f32>(0.2126, 0.7152, 0.0722));
  let color = max(mix(vec3<f32>(luma), base, max(taa.grading.y, 0.0)), vec3<f32>(0.0));

  var mapped = color;
  if (tonemap_mode > 1.5) {
    mapped = aces_tonemap(color);
  } else if (tonemap_mode > 0.5) {
    mapped = color / (color + vec3<f32>(1.0));
  } else {
    mapped = clamp(color, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  let srgb = pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  return CompositeOutput(res.history, vec4<f32>(srgb, 1.0));
}

@fragment
fn fs_main(@builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return resolve_native(pos, uv).history;
}

@fragment
fn fs_composite(@builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>) -> CompositeOutput {
  return composite_output(resolve_native(pos, uv));
}

@fragment
fn fs_upscale(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return resolve_upscale(uv).history;
}

@fragment
fn fs_upscale_composite(@location(0) uv: vec2<f32>) -> CompositeOutput {
  return composite_output(resolve_upscale(uv));
}
