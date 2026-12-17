// Alpha-only reactive mask for standard PBR draws (no lighting, shadows, or IBL).
struct MaterialUniforms {
  base_color: vec4<f32>,
  emissive_and_metallic: vec4<f32>,
  // w = uv_clamp_mode (bit 0 = clamp to uv_rect)
  roughness_unlit_shadows: vec4<f32>,
  uv_rect: vec4<f32>,
  // z = alpha cutoff (< -1.5 means alpha-blended)
  maps: vec4<f32>,
};

@group(2) @binding(0) var u_base_tex: texture_2d<f32>;
@group(2) @binding(1) var u_base_sampler: sampler;
@group(3) @binding(0) var<uniform> u_material: MaterialUniforms;

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) world_pos: vec3<f32>,
  @location(1) world_normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) @interpolate(flat) tint: vec4<f32>,
  @location(4) @interpolate(flat) rect: vec4<f32>,
};

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let u0 = in.rect.x;
  let v0 = in.rect.y;
  let u1 = in.rect.z;
  let v1 = in.rect.w;
  let mapped_uv = vec2<f32>(mix(u0, u1, in.uv.x), mix(v0, v1, in.uv.y));

  var tex_a: f32;
  let texture_flags = u32(u_material.roughness_unlit_shadows.w);
  if ((texture_flags & 1u) != 0u) {
    let uv_min = vec2<f32>(min(u0, u1), min(v0, v1));
    let uv_max = vec2<f32>(max(u0, u1), max(v0, v1));
    let half_texel = min(0.5 / vec2<f32>(textureDimensions(u_base_tex)), (uv_max - uv_min) * 0.5);
    tex_a = textureSampleLevel(u_base_tex, u_base_sampler, clamp(mapped_uv, uv_min + half_texel, uv_max - half_texel), 0.0).a;
  } else {
    tex_a = textureSample(u_base_tex, u_base_sampler, mapped_uv).a;
  }

  let coverage = in.tint.a * tex_a;
  let cutoff = u_material.maps.z;
  if (cutoff >= 0.0 && coverage < cutoff) { discard; }
  let alpha = select(1.0, coverage, cutoff < -1.5);
  return vec4<f32>(0.0, 0.0, 0.0, alpha);
}
