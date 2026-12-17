// History is unsharpened linear scene RGB with reversed device depth in alpha.
// Static surfaces reproject from depth + camera matrices; dynamic meshes write
// screen-space velocity into the optional velocity buffer.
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
  display: vec3<f32>,
};

struct CompositeOutput {
  @location(0) history: vec4<f32>,
  @location(1) swapchain: vec4<f32>,
};

fn luma_rgb(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn to_ycocg_weighted(c: vec3<f32>) -> vec3<f32> {
  let w = 1.0 / (1.0 + max(luma_rgb(c), 0.0));
  let wc = c * w;
  let co = wc.r - wc.b;
  let t = wc.b + co * 0.5;
  let cg = wc.g - t;
  return vec3<f32>(t + cg * 0.5, co, cg);
}

fn from_ycocg_weighted(c: vec3<f32>) -> vec3<f32> {
  let t = c.x - c.z * 0.5;
  let g = c.z + t;
  let b = t - c.y * 0.5;
  let rgb = vec3<f32>(b + c.y, g, b);
  return max(rgb / max(1.0 - max(luma_rgb(rgb), 0.0), 1e-4), vec3<f32>(0.0));
}

fn clip_aabb(ext: vec3<f32>, center: vec3<f32>, sample: vec3<f32>) -> vec3<f32> {
  let offset = sample - center;
  let units = abs(offset / max(ext, vec3<f32>(1e-5)));
  let max_unit = max(units.x, max(units.y, units.z));
  return select(sample, center + offset / max_unit, max_unit > 1.0);
}

fn aces_tonemap(x: vec3<f32>) -> vec3<f32> {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn resolve_taa_core(pos: vec4<f32>, uv: vec2<f32>) -> TaaResult {
  let p = vec2<i32>(pos.xy);
  let size = vec2<i32>(textureDimensions(scene));
  let hi_p = size - vec2<i32>(1);
  let now = max(textureLoad(scene, p, 0).rgb, vec3<f32>(0.0));
  let raw_d = textureLoad(depth, p, 0).r;
  let z = 1.0 - raw_d;

  if (taa.settings.x <= 0.0) {
    return TaaResult(vec4<f32>(now, z), now);
  }

  let vel_mode = taa.motion.x;
  var vel_uv = vec2<f32>(0.0);
  var expected_z = z;
  var has_obj_vel = false;
  var valid = true;

  if (vel_mode > 0.5) {
    let v = textureLoad(velocity, p, 0);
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

  let cam_still = taa.settings.w > 0.5;
  if (!has_obj_vel && valid && !cam_still) {
    let curr_ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - taa.motion.yz;
    let prior_clip = taa.reproject * vec4<f32>(curr_ndc, raw_d, 1.0);
    if (prior_clip.w <= 0.0) {
      valid = false;
    } else {
      let prior_ndc = prior_clip.xyz / prior_clip.w;
      if (prior_ndc.z < 0.0 || prior_ndc.z > 1.0) {
        valid = false;
      } else {
        vel_uv = (prior_ndc.xy - curr_ndc) * vec2<f32>(0.5, -0.5);
        expected_z = 1.0 - prior_ndc.z;
      }
    }
  }

  let prev_uv = uv + vel_uv;
  if (!valid || any(prev_uv < vec2<f32>(0.0)) || any(prev_uv >= vec2<f32>(1.0))) {
    return TaaResult(vec4<f32>(now, z), now);
  }

  let old = textureSampleLevel(history, linear_filter, prev_uv, 0.0);

  let tol = max(0.002, expected_z * 0.04);
  if (old.a > expected_z + tol) {
    return TaaResult(vec4<f32>(now, z), now);
  }
  if (!cam_still && !has_obj_vel && abs(old.a - expected_z) > tol) {
    return TaaResult(vec4<f32>(now, z), now);
  }

  // 5-tap cross variance clipping in tone-weighted YCoCg (minimal live registers).
  let y0 = to_ycocg_weighted(now);
  var m1 = y0;
  var m2 = y0 * y0;

  let c1 = to_ycocg_weighted(max(textureLoad(scene, vec2<i32>(max(p.x - 1, 0), p.y), 0).rgb, vec3<f32>(0.0)));
  m1 += c1; m2 += c1 * c1;
  let c2 = to_ycocg_weighted(max(textureLoad(scene, vec2<i32>(min(p.x + 1, hi_p.x), p.y), 0).rgb, vec3<f32>(0.0)));
  m1 += c2; m2 += c2 * c2;
  let c3 = to_ycocg_weighted(max(textureLoad(scene, vec2<i32>(p.x, max(p.y - 1, 0)), 0).rgb, vec3<f32>(0.0)));
  m1 += c3; m2 += c3 * c3;
  let c4 = to_ycocg_weighted(max(textureLoad(scene, vec2<i32>(p.x, min(p.y + 1, hi_p.y)), 0).rgb, vec3<f32>(0.0)));
  m1 += c4; m2 += c4 * c4;

  m1 *= 0.2;
  m2 *= 0.2;
  let sigma = sqrt(max(m2 - m1 * m1, vec3<f32>(0.0)));

  let speed = length(vel_uv * vec2<f32>(size));
  let gamma = mix(1.25, 0.85, clamp(speed / 8.0, 0.0, 1.0));
  let ext = sigma * gamma;

  let old_y = to_ycocg_weighted(max(old.rgb, vec3<f32>(0.0)));
  let clipped_y = clip_aabb(ext, m1, old_y);

  var weight = taa.settings.x;
  if (taa.settings.z > 0.5) {
    weight *= 1.0 - clamp(textureLoad(mask, p, 0).a, 0.0, 1.0);
  }
  weight *= mix(1.0, 0.72, clamp(speed / 12.0, 0.0, 1.0));

  let resolved_y = mix(y0, clipped_y, weight);
  let resolved = from_ycocg_weighted(resolved_y);

  var display = resolved;
  if (taa.settings.y > 0.0) {
    let sharp_y = clamp(resolved_y + (y0 - m1) * (taa.settings.y * weight), m1 - ext, m1 + ext);
    display = from_ycocg_weighted(sharp_y);
  }
  return TaaResult(vec4<f32>(resolved, z), display);
}

@fragment
fn fs_main(@builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return resolve_taa_core(pos, uv).history;
}

@fragment
fn fs_composite(@builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>) -> CompositeOutput {
  let res = resolve_taa_core(pos, uv);
  let exposure = max(taa.grading.x, 0.0);
  let saturation = max(taa.grading.y, 0.0);
  let tonemap_mode = taa.grading.z;

  var color = max(res.display, vec3<f32>(0.0)) * exposure;
  let luma = luma_rgb(color);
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
  return CompositeOutput(res.history, vec4<f32>(srgb, 1.0));
}
