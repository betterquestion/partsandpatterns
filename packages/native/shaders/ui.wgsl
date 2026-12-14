struct ScreenUniforms {
  size: vec4<f32>,
};

@group(1) @binding(0) var<uniform> u_screen: ScreenUniforms;
@group(2) @binding(1) var u_sampler: sampler;
@group(2) @binding(0) var u_tex: texture_2d<f32>;

struct VertexInput {
  @location(0) position: vec2<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) color: vec4<f32>,
};

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let w = max(1.0, u_screen.size.x);
  let h = max(1.0, u_screen.size.y);
  let ndc_x = (in.position.x / w) * 2.0 - 1.0;
  let ndc_y = 1.0 - (in.position.y / h) * 2.0;
  out.clip_position = vec4<f32>(ndc_x, ndc_y, 0.0, 1.0);
  out.uv = in.uv;
  out.color = in.color;
  return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  return textureSample(u_tex, u_sampler, in.uv) * in.color;
}
