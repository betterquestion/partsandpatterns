struct FrameUniforms {
  view_proj: mat4x4<f32>,
};

struct SpriteUniforms {
  half_texel: vec4<f32>, // xy = (0.5 / tex_width, 0.5 / tex_height)
};

@group(1) @binding(0) var<uniform> u_frame: FrameUniforms;
@group(1) @binding(1) var<uniform> u_sprite: SpriteUniforms;

@group(2) @binding(0) var u_base_tex: texture_2d<f32>;
@group(2) @binding(1) var u_base_sampler: sampler;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) m0: vec4<f32>,
  @location(4) m1: vec4<f32>,
  @location(5) m2: vec4<f32>,
  @location(6) m3: vec4<f32>,
  @location(7) tint: vec4<f32>,
  @location(8) rect: vec4<f32>,
};

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) tint: vec4<f32>,
  @location(2) @interpolate(flat) uv_bounds: vec4<f32>,
};

struct AtlasCoords {
  uv: vec2<f32>,
  bounds: vec4<f32>,
};

fn compute_atlas_uv(uv: vec2<f32>, rect: vec4<f32>) -> AtlasCoords {
  let u0 = rect.x;
  let v0 = rect.y;
  let u1 = rect.z;
  let v1 = rect.w;
  let uv_min = vec2<f32>(min(u0, u1), min(v0, v1));
  let uv_max = vec2<f32>(max(u0, u1), max(v0, v1));
  // Atlas tiles share mip levels, so clamp to texel centers at level zero.
  let half_texel = min(u_sprite.half_texel.xy, (uv_max - uv_min) * 0.5);
  return AtlasCoords(
    vec2<f32>(mix(u0, u1, uv.x), mix(v0, v1, uv.y)),
    vec4<f32>(uv_min + half_texel, uv_max - half_texel),
  );
}

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  let model = mat4x4<f32>(in.m0, in.m1, in.m2, in.m3);
  let atlas = compute_atlas_uv(in.uv, in.rect);
  var out: VertexOutput;
  out.clip_position = u_frame.view_proj * (model * vec4<f32>(in.position, 1.0));
  out.uv = atlas.uv;
  // Convert linear tint to sRGB once per vertex so swapchain fs_main skips pow().
  out.tint = vec4<f32>(pow(max(in.tint.rgb, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), in.tint.a);
  out.uv_bounds = atlas.bounds;
  return out;
}

@vertex
fn vs_hdr(in: VertexInput) -> VertexOutput {
  let model = mat4x4<f32>(in.m0, in.m1, in.m2, in.m3);
  let atlas = compute_atlas_uv(in.uv, in.rect);
  var out: VertexOutput;
  out.clip_position = u_frame.view_proj * (model * vec4<f32>(in.position, 1.0));
  out.uv = atlas.uv;
  out.tint = in.tint;
  out.uv_bounds = atlas.bounds;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  let tex = textureSampleLevel(u_base_tex, u_base_sampler, clamp(in.uv, in.uv_bounds.xy, in.uv_bounds.zw), 0.0);
  return vec4<f32>(clamp(tex.rgb * in.tint.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), tex.a * in.tint.a);
}

@fragment
fn fs_hdr(in: VertexOutput) -> @location(0) vec4<f32> {
  let tex = textureSampleLevel(u_base_tex, u_base_sampler, clamp(in.uv, in.uv_bounds.xy, in.uv_bounds.zw), 0.0);
  let tex_linear = pow(max(tex.rgb, vec3<f32>(0.0)), vec3<f32>(2.2));
  return vec4<f32>(max(in.tint.rgb * tex_linear, vec3<f32>(0.0)), tex.a * in.tint.a);
}
