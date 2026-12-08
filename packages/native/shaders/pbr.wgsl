struct FrameUniforms {
  view_proj: mat4x4<f32>,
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
  roughness_and_unlit: vec4<f32>,
};

@group(1) @binding(0) var<uniform> u_frame: FrameUniforms;
@group(1) @binding(1) var<uniform> u_draw: DrawUniforms;

@group(2) @binding(0) var u_base_tex: texture_2d<f32>;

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
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let world = u_draw.model * vec4<f32>(in.position, 1.0);
  out.clip_position = u_frame.view_proj * world;
  out.world_pos = world.xyz;
  let normal_world = (u_draw.model * vec4<f32>(in.normal, 0.0)).xyz;
  out.world_normal = normalize(normal_world);
  out.uv = in.uv;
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

fn sample_bilinear(tex: texture_2d<f32>, uv: vec2<f32>) -> vec4<f32> {
  let dims = vec2<f32>(textureDimensions(tex, 0));
  let max_coord = vec2<i32>(textureDimensions(tex, 0)) - vec2<i32>(1, 1);
  let wrapped = fract(uv);
  let fcoord = wrapped * dims - vec2<f32>(0.5, 0.5);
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
  let tex_srgb = sample_bilinear(u_base_tex, in.uv);
  let tex_linear = pow(tex_srgb.rgb, vec3<f32>(2.2));
  let albedo = u_material.base_color.rgb * tex_linear;
  let alpha = u_material.base_color.a * tex_srgb.a;
  let emissive = u_material.emissive_and_metallic.rgb;
  let metallic = clamp(u_material.emissive_and_metallic.w, 0.0, 1.0);
  let roughness = clamp(u_material.roughness_and_unlit.x, 0.05, 1.0);
  let unlit = u_material.roughness_and_unlit.y;

  if (unlit > 0.5) {
    return vec4<f32>(albedo + emissive, alpha);
  }

  let n = normalize(in.world_normal);
  let v = normalize(u_lights.camera_pos.xyz - in.world_pos);
  let shininess = mix(128.0, 4.0, roughness * roughness);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);

  // Directional light
  let l_dir = normalize(-u_lights.dir_and_illum.xyz);
  let dir_strength = u_lights.dir_and_illum.w;
  let dir_color = u_lights.dir_color_and_amb_bright.rgb * dir_strength;
  let ndotl = max(dot(n, l_dir), 0.0);
  let h_dir = normalize(l_dir + v);
  let spec_dir = pow(max(dot(n, h_dir), 0.0), shininess) * (1.0 - roughness * 0.6);

  var color = (albedo * (1.0 - metallic) * ndotl + f0 * spec_dir * ndotl) * dir_color;

  // Optional point light
  let pt_intensity = u_lights.amb_color_and_pt_intensity.w;
  let pt_range = max(u_lights.point_pos_and_range.w, 0.001);
  if (pt_intensity > 0.0) {
    let to_pt = u_lights.point_pos_and_range.xyz - in.world_pos;
    let dist = length(to_pt);
    let atten = clamp(1.0 - dist / pt_range, 0.0, 1.0);
    let l_pt = to_pt / max(dist, 0.0001);
    let ndotl_pt = max(dot(n, l_pt), 0.0);
    let h_pt = normalize(l_pt + v);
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
