struct FrameUniforms {
  view_proj: mat4x4<f32>,
  light_view_proj: mat4x4<f32>,
  camera_pos: vec4<f32>,
};

struct DrawUniforms {
  model: mat4x4<f32>,
};

struct LightUniforms {
  camera_pos: vec4<f32>,
  ambient_and_bright: vec4<f32>,
  // x = dir_count (0..4), y = point_count (0..8), z = spot_count (0..8), w = shadow_dir_index (-1 if none)
  counts_and_shadow: vec4<f32>,
  // x = exposure, y = saturation, z = tonemap_mode (0=none, 1=reinhard, 2=aces), w = hdr_output (0 or 1)
  post_grading: vec4<f32>,
  dir_dir: array<vec4<f32>, 4>,
  dir_color: array<vec4<f32>, 4>,
  point_pos: array<vec4<f32>, 8>,
  point_color: array<vec4<f32>, 8>,
  spot_pos: array<vec4<f32>, 8>,
  spot_dir_inner: array<vec4<f32>, 8>,
  spot_color_outer: array<vec4<f32>, 8>,
};

struct MaterialUniforms {
  base_color: vec4<f32>,
  emissive_and_metallic: vec4<f32>,
  // x = roughness, y = unlit, z = receive_shadows, w = uv_clamp_mode (0=wrap, 1=clamp to uv_rect)
  roughness_unlit_shadows: vec4<f32>,
  // xy = (u0, v0), zw = (u1, v1) with flipX/flipY already applied
  uv_rect: vec4<f32>,
  maps: vec4<f32>,
};

@group(1) @binding(0) var<uniform> u_frame: FrameUniforms;
@group(1) @binding(1) var<uniform> u_draw: DrawUniforms;

@group(2) @binding(0) var u_base_tex: texture_2d<f32>;
@group(2) @binding(1) var u_shadow_map: texture_depth_2d;
@group(2) @binding(2) var u_normal: texture_2d<f32>;
@group(2) @binding(3) var u_mr: texture_2d<f32>;
@group(2) @binding(4) var u_ao: texture_2d<f32>;
@group(2) @binding(5) var u_emission: texture_2d<f32>;
@group(2) @binding(6) var u_base_sampler: sampler;
@group(2) @binding(7) var u_shadow_sampler: sampler_comparison;
@group(2) @binding(8) var u_normal_sampler: sampler;
@group(2) @binding(9) var u_mr_sampler: sampler;
@group(2) @binding(10) var u_ao_sampler: sampler;
@group(2) @binding(11) var u_emission_sampler: sampler;

@group(3) @binding(0) var<uniform> u_lights: LightUniforms;
@group(3) @binding(1) var<uniform> u_material: MaterialUniforms;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) world_pos: vec3<f32>,
  @location(1) world_normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) light_clip_pos: vec4<f32>,
};

fn safe_normalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len_sq = dot(v, v);
  if (len_sq > 1e-12) {
    return v * inverseSqrt(len_sq);
  }
  return fallback;
}

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let world = u_draw.model * vec4<f32>(in.position, 1.0);
  out.clip_position = u_frame.view_proj * world;
  out.world_pos = world.xyz;
  let c0 = u_draw.model[0].xyz;
  let c1 = u_draw.model[1].xyz;
  let c2 = u_draw.model[2].xyz;
  let cof0 = cross(c1, c2);
  let cof1 = cross(c2, c0);
  let cof2 = cross(c0, c1);
  let det = dot(c0, cof0);
  let det_sign = select(1.0, -1.0, det < 0.0);
  let normal_mat = mat3x3<f32>(cof0, cof1, cof2);
  let normal_world = (normal_mat * in.normal) * det_sign;
  out.world_normal = safe_normalize(normal_world, vec3<f32>(0.0, 1.0, 0.0));
  out.uv = in.uv;
  out.light_clip_pos = u_frame.light_view_proj * world;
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

fn apply_grading_and_tonemap(linear_color: vec3<f32>) -> vec3<f32> {
  let exposure = max(u_lights.post_grading.x, 0.0);
  let saturation = max(u_lights.post_grading.y, 0.0);
  let tonemap_mode = u_lights.post_grading.z;

  var graded = max(linear_color, vec3<f32>(0.0)) * exposure;
  let luma = dot(graded, vec3<f32>(0.2126, 0.7152, 0.0722));
  graded = max(mix(vec3<f32>(luma), graded, saturation), vec3<f32>(0.0));

  var mapped = graded;
  if (tonemap_mode > 1.5) {
    mapped = aces_tonemap(graded);
  } else if (tonemap_mode > 0.5) {
    mapped = graded / (graded + vec3<f32>(1.0));
  } else {
    mapped = clamp(graded, vec3<f32>(0.0), vec3<f32>(1.0));
  }
  return pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

fn sample_shadow_pcf(light_clip: vec4<f32>, ndotl: f32) -> f32 {
  if (light_clip.w <= 1e-6) {
    return 1.0;
  }
  let ndc = light_clip.xyz / light_clip.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || ndc.z < 0.0 || ndc.z > 1.0) {
    return 1.0;
  }
  let dims = vec2<i32>(textureDimensions(u_shadow_map, 0));
  let bias = 0.002 + 0.004 * (1.0 - ndotl);
  let current_depth = ndc.z - bias;

  var lit = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let coord = uv + vec2<f32>(f32(dx), f32(dy)) / vec2<f32>(dims);
      lit += textureSampleCompareLevel(u_shadow_map, u_shadow_sampler, coord, current_depth);
    }
  }
  return lit / 9.0;
}

// Cook-Torrance with GGX distribution, height-correlated Smith visibility
// and Schlick Fresnel. Return reflected radiance for unit incident radiance.
fn direct_brdf(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, diffuse: vec3<f32>, f0: vec3<f32>, roughness: f32) -> vec3<f32> {
  let nv = clamp(dot(n, v), 0.0, 1.0);
  let nl = clamp(dot(n, l), 0.0, 1.0);
  if (nv <= 0.0 || nl <= 0.0) { return vec3<f32>(0.0); }

  let h = safe_normalize(l + v, n);
  let nh = clamp(dot(n, h), 0.0, 1.0);
  let vh = clamp(dot(v, h), 0.0, 1.0);
  let alpha = roughness * roughness;
  let a2 = alpha * alpha;
  let inv_pi = 0.31830988618;
  let denom = (1.0 - nh * nh) + nh * nh * a2;
  let distribution = inv_pi * a2 / (denom * denom);
  let lambda_v = nl * sqrt(a2 + (1.0 - a2) * nv * nv);
  let lambda_l = nv * sqrt(a2 + (1.0 - a2) * nl * nl);
  let visibility = 0.5 / max(lambda_v + lambda_l, 1e-6);
  let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - vh, 5.0);
  let lambert = diffuse * (vec3<f32>(1.0) - fresnel) * inv_pi;
  return nl * (lambert + fresnel * (distribution * visibility));
}

@fragment
fn fs_main(in: VertexOutput, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
  let u0 = u_material.uv_rect.x;
  let v0 = u_material.uv_rect.y;
  let u1 = u_material.uv_rect.z;
  let v1 = u_material.uv_rect.w;
  let mapped_uv = vec2<f32>(mix(u0, u1, in.uv.x), mix(v0, v1, in.uv.y));

  var tex_srgb: vec4<f32>;
  let texture_flags = u32(u_material.roughness_unlit_shadows.w);
  if ((texture_flags & 1u) != 0u) {
    let uv_min = vec2<f32>(min(u0, u1), min(v0, v1));
    let uv_max = vec2<f32>(max(u0, u1), max(v0, v1));
    // Atlas tiles share mip levels, so clamp to texel centers at level zero.
    let half_texel = min(0.5 / vec2<f32>(textureDimensions(u_base_tex)), (uv_max - uv_min) * 0.5);
    let atlas_uv = clamp(mapped_uv, uv_min + half_texel, uv_max - half_texel);
    tex_srgb = textureSampleLevel(u_base_tex, u_base_sampler, atlas_uv, 0.0);
  } else {
    tex_srgb = textureSample(u_base_tex, u_base_sampler, mapped_uv);
  }

  let tex_linear = select(pow(max(tex_srgb.rgb, vec3<f32>(0.0)), vec3<f32>(2.2)), tex_srgb.rgb, (texture_flags & 2u) != 0u);
  let albedo = u_material.base_color.rgb * tex_linear;
  let coverage = u_material.base_color.a * tex_srgb.a;
  let cutoff = u_material.maps.z;
  let alpha = select(1.0, coverage, cutoff < -1.5);
  let mask = u32(u_material.maps.w);
  var emissive = u_material.emissive_and_metallic.rgb;
  var mr = vec2<f32>(u_material.emissive_and_metallic.w, u_material.roughness_unlit_shadows.x);
  var occlusion = 1.0;
  if ((mask & 8u) != 0u) {
    emissive *= pow(textureSample(u_emission, u_emission_sampler, mapped_uv).rgb, vec3<f32>(2.2));
  }
  if ((mask & 2u) != 0u) {
    mr *= textureSample(u_mr, u_mr_sampler, mapped_uv).bg;
  }
  if ((mask & 4u) != 0u) {
    let ao = textureSample(u_ao, u_ao_sampler, mapped_uv).r;
    occlusion = mix(1.0, ao, clamp(u_material.maps.y, 0.0, 1.0));
  }
  let metallic = clamp(mr.x, 0.0, 1.0);
  let roughness = clamp(mr.y, 0.05, 1.0);
  var n_raw = safe_normalize(in.world_normal, vec3<f32>(0.0, 1.0, 0.0));
  if ((mask & 1u) != 0u) {
    // Derive a tangent frame from the actual world and UV gradients, including mirrored islands.
    let dx = dpdx(in.world_pos);
    let dy = dpdy(in.world_pos);
    let du = dpdx(mapped_uv);
    let dv = dpdy(mapped_uv);
    let normal = textureSample(u_normal, u_normal_sampler, mapped_uv).xyz * 2.0 - 1.0;
    let det = du.x * dv.y - du.y * dv.x;
    let tangent = (dx * dv.y - dy * du.y) * sign(det);
    let t = safe_normalize(tangent - n_raw * dot(n_raw, tangent), vec3<f32>(0.0));
    let b = cross(n_raw, t) * sign(dot(cross(n_raw, t), (dy * du.x - dx * dv.x) * sign(det)));
    if (abs(det) > 1e-12 && dot(b, b) > 0.0) {
      n_raw = safe_normalize((t * normal.x + b * normal.y) * u_material.maps.x + n_raw * normal.z, n_raw);
    }
  }
  if (cutoff >= 0.0 && coverage < cutoff) { discard; }
  let unlit = u_material.roughness_unlit_shadows.y;
  let receive_shadows = u_material.roughness_unlit_shadows.z;
  let hdr_output = u_lights.post_grading.w;

  if (unlit > 0.5) {
    let unlit_raw = max(albedo + emissive, vec3<f32>(0.0));
    if (hdr_output > 0.5) {
      return vec4<f32>(unlit_raw, alpha);
    }
    let unlit_linear = clamp(unlit_raw, vec3<f32>(0.0), vec3<f32>(1.0));
    let unlit_srgb = pow(unlit_linear, vec3<f32>(1.0 / 2.2));
    return vec4<f32>(unlit_srgb, alpha);
  }

  let n = select(-n_raw, n_raw, front_facing);
  let v = safe_normalize(u_lights.camera_pos.xyz - in.world_pos, vec3<f32>(0.0, 0.0, 1.0));
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);
  let diffuse_albedo = albedo * (1.0 - metallic);

  var color = vec3<f32>(0.0, 0.0, 0.0);

  // Directional lights (up to 4) + PCF soft shadow on shadow-casting directional light
  let dir_count = min(i32(round(u_lights.counts_and_shadow.x)), 4);
  let shadow_dir_idx = i32(round(u_lights.counts_and_shadow.w));
  for (var i = 0; i < 4; i = i + 1) {
    if (i >= dir_count) {
      break;
    }
    let l_dir = safe_normalize(-u_lights.dir_dir[i].xyz, vec3<f32>(0.0, 1.0, 0.0));
    let dir_strength = max(u_lights.dir_dir[i].w, 0.0);
    let dir_radiance = u_lights.dir_color[i].rgb * dir_strength;
    let ndotl = max(dot(n, l_dir), 0.0);
    if (ndotl > 0.0) {
      var shadow = 1.0;
      if (receive_shadows > 0.5 && i == shadow_dir_idx) {
        shadow = sample_shadow_pcf(in.light_clip_pos, ndotl);
      }
      color += direct_brdf(n, v, l_dir, diffuse_albedo, f0, roughness) * dir_radiance * shadow;
    }
  }

  // Colored point lights (up to 8)
  let pt_count = min(i32(round(u_lights.counts_and_shadow.y)), 8);
  for (var i = 0; i < 8; i = i + 1) {
    if (i >= pt_count) {
      break;
    }
    let pt_intensity = max(u_lights.point_color[i].w, 0.0);
    let pt_range = max(u_lights.point_pos[i].w, 0.001);
    if (pt_intensity > 0.0) {
      let to_pt = u_lights.point_pos[i].xyz - in.world_pos;
      let dist = length(to_pt);
      if (dist < pt_range) {
        let atten = clamp(1.0 - dist / pt_range, 0.0, 1.0);
        let l_pt = safe_normalize(to_pt, vec3<f32>(0.0, 0.0, 0.0));
        let ndotl_pt = max(dot(n, l_pt), 0.0);
        if (ndotl_pt > 0.0) {
          let pt_radiance = u_lights.point_color[i].rgb * (pt_intensity * atten * atten);
          color += direct_brdf(n, v, l_pt, diffuse_albedo, f0, roughness) * pt_radiance;
        }
      }
    }
  }

  // Colored spot lights (up to 8)
  let spot_count = min(i32(round(u_lights.counts_and_shadow.z)), 8);
  for (var i = 0; i < 8; i = i + 1) {
    if (i >= spot_count) {
      break;
    }
    let spot_range = max(u_lights.spot_pos[i].w, 0.001);
    let to_spot = u_lights.spot_pos[i].xyz - in.world_pos;
    let dist = length(to_spot);
    if (dist < spot_range) {
      let l_spot = safe_normalize(to_spot, vec3<f32>(0.0, 0.0, 0.0));
      let spot_dir = safe_normalize(u_lights.spot_dir_inner[i].xyz, vec3<f32>(0.0, -1.0, 0.0));
      let inner_cos = u_lights.spot_dir_inner[i].w;
      let outer_cos = u_lights.spot_color_outer[i].w;
      let spot_cos = dot(-l_spot, spot_dir);
      let cone = clamp((spot_cos - outer_cos) / max(inner_cos - outer_cos, 1e-4), 0.0, 1.0);
      let smooth_cone = cone * cone * (3.0 - 2.0 * cone);
      if (smooth_cone > 0.0) {
        let ndotl_s = max(dot(n, l_spot), 0.0);
        if (ndotl_s > 0.0) {
          let atten = clamp(1.0 - dist / spot_range, 0.0, 1.0);
          let spot_radiance = u_lights.spot_color_outer[i].rgb * (atten * atten * smooth_cone);
          color += direct_brdf(n, v, l_spot, diffuse_albedo, f0, roughness) * spot_radiance;
        }
      }
    }
  }

  // Hemisphere-tinted ambient + emissive
  let amb_bright = max(u_lights.ambient_and_bright.w, 0.0);
  let hemi = 0.6 + 0.4 * n.y;
  color += albedo * u_lights.ambient_and_bright.rgb * amb_bright * hemi * occlusion;
  color += emissive;

  if (hdr_output > 0.5) {
    return vec4<f32>(max(color, vec3<f32>(0.0)), alpha);
  }

  let srgb = apply_grading_and_tonemap(color);
  return vec4<f32>(srgb, alpha);
}
