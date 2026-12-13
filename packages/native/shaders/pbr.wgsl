struct FrameUniforms {
  view_proj: mat4x4<f32>,
  light_view_proj: mat4x4<f32>,
  camera_pos: vec4<f32>,
};

struct DrawUniforms {
  model: mat4x4<f32>,
};

struct LightUniforms {
  dir_and_illum: vec4<f32>,
  dir_color_and_amb_bright: vec4<f32>,
  amb_color_and_pt_intensity: vec4<f32>,
  point_pos_and_range: vec4<f32>,
  camera_pos: vec4<f32>,
};

struct MaterialUniforms {
  base_color: vec4<f32>,
  emissive_and_metallic: vec4<f32>,
  roughness_unlit_shadows: vec4<f32>,
};

@group(1) @binding(0) var<uniform> u_frame: FrameUniforms;
@group(1) @binding(1) var<uniform> u_draw: DrawUniforms;

@group(2) @binding(0) var u_base_tex: texture_2d<f32>;
@group(2) @binding(1) var u_shadow_map: texture_2d<f32>;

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

fn wrap_texel(coord: vec2<i32>, dims: vec2<i32>) -> vec2<i32> {
  let safe_dims = max(dims, vec2<i32>(1, 1));
  return ((coord % safe_dims) + safe_dims) % safe_dims;
}

fn sample_bilinear(tex: texture_2d<f32>, uv: vec2<f32>) -> vec4<f32> {
  let dims_i = vec2<i32>(textureDimensions(tex, 0));
  let dims = vec2<f32>(dims_i);
  let wrapped = fract(uv);
  let fcoord = wrapped * dims - vec2<f32>(0.5, 0.5);
  let base = vec2<i32>(floor(fcoord));
  let frac = fract(fcoord);

  let c00 = wrap_texel(base, dims_i);
  let c10 = wrap_texel(base + vec2<i32>(1, 0), dims_i);
  let c01 = wrap_texel(base + vec2<i32>(0, 1), dims_i);
  let c11 = wrap_texel(base + vec2<i32>(1, 1), dims_i);

  let t00 = textureLoad(tex, c00, 0);
  let t10 = textureLoad(tex, c10, 0);
  let t01 = textureLoad(tex, c01, 0);
  let t11 = textureLoad(tex, c11, 0);

  let top = mix(t00, t10, frac.x);
  let bot = mix(t01, t11, frac.x);
  return mix(top, bot, frac.y);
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
  let max_coord = dims - vec2<i32>(1, 1);
  let center = vec2<i32>(uv * vec2<f32>(dims));
  let bias = 0.002 + 0.004 * (1.0 - ndotl);
  let current_depth = ndc.z - bias;

  var lit = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let c = clamp(center + vec2<i32>(dx, dy), vec2<i32>(0, 0), max_coord);
      let stored = textureLoad(u_shadow_map, c, 0).r;
      if (current_depth <= stored) {
        lit += 1.0;
      }
    }
  }
  return lit / 9.0;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let tex_srgb = sample_bilinear(u_base_tex, in.uv);
  let tex_linear = pow(max(tex_srgb.rgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  let albedo = u_material.base_color.rgb * tex_linear;
  let alpha = u_material.base_color.a * tex_srgb.a;
  let emissive = u_material.emissive_and_metallic.rgb;
  let metallic = clamp(u_material.emissive_and_metallic.w, 0.0, 1.0);
  let roughness = clamp(u_material.roughness_unlit_shadows.x, 0.05, 1.0);
  let unlit = u_material.roughness_unlit_shadows.y;
  let receive_shadows = u_material.roughness_unlit_shadows.z;

  if (unlit > 0.5) {
    let unlit_linear = clamp(albedo + emissive, vec3<f32>(0.0), vec3<f32>(1.0));
    let unlit_srgb = pow(unlit_linear, vec3<f32>(1.0 / 2.2));
    return vec4<f32>(unlit_srgb, alpha);
  }

  let n = safe_normalize(in.world_normal, vec3<f32>(0.0, 1.0, 0.0));
  let v = safe_normalize(u_lights.camera_pos.xyz - in.world_pos, vec3<f32>(0.0, 0.0, 1.0));
  let shininess = mix(128.0, 4.0, roughness * roughness);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);

  // Directional light + PCF soft shadow
  let l_dir = safe_normalize(-u_lights.dir_and_illum.xyz, vec3<f32>(0.0, 1.0, 0.0));
  let dir_strength = u_lights.dir_and_illum.w;
  let dir_color = u_lights.dir_color_and_amb_bright.rgb * dir_strength;
  let ndotl = max(dot(n, l_dir), 0.0);
  let h_dir = safe_normalize(l_dir + v, vec3<f32>(0.0, 0.0, 0.0));
  let spec_dir = pow(max(dot(n, h_dir), 0.0), shininess) * (1.0 - roughness * 0.6);
  var shadow = 1.0;
  if (receive_shadows > 0.5 && ndotl > 0.0) {
    shadow = sample_shadow_pcf(in.light_clip_pos, ndotl);
  }

  var color = (albedo * (1.0 - metallic) * ndotl + f0 * spec_dir * ndotl) * dir_color * shadow;

  // Optional point light
  let pt_intensity = u_lights.amb_color_and_pt_intensity.w;
  let pt_range = max(u_lights.point_pos_and_range.w, 0.001);
  if (pt_intensity > 0.0) {
    let to_pt = u_lights.point_pos_and_range.xyz - in.world_pos;
    let dist = length(to_pt);
    let atten = clamp(1.0 - dist / pt_range, 0.0, 1.0);
    let l_pt = safe_normalize(to_pt, vec3<f32>(0.0, 0.0, 0.0));
    let ndotl_pt = max(dot(n, l_pt), 0.0);
    let h_pt = safe_normalize(l_pt + v, vec3<f32>(0.0, 0.0, 0.0));
    let spec_pt = pow(max(dot(n, h_pt), 0.0), shininess) * (1.0 - roughness * 0.6);
    color += (albedo * (1.0 - metallic) * ndotl_pt + f0 * spec_pt * ndotl_pt) * (pt_intensity * atten * atten);
  }

  // Hemisphere-tinted ambient + emissive
  let amb_bright = u_lights.dir_color_and_amb_bright.w;
  let hemi = 0.6 + 0.4 * n.y;
  color += albedo * u_lights.amb_color_and_pt_intensity.rgb * amb_bright * hemi;
  color += emissive;

  let mapped = aces_tonemap(color);
  let srgb = pow(mapped, vec3<f32>(1.0 / 2.2));
  return vec4<f32>(srgb, alpha);
}
