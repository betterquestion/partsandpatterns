struct History {
  current_vp: mat4x4<f32>,
  previous_vp: mat4x4<f32>,
  previous_model: mat4x4<f32>,
  times_size: vec4<f32>,
  current: vec4<f32>,
  previous: vec4<f32>,
};
@group(1) @binding(0) var<uniform> vp: mat4x4<f32>;
@group(1) @binding(1) var<uniform> model: mat4x4<f32>;
@group(3) @binding(0) var<uniform> history: History;

struct Out {
  @builtin(position) position: vec4<f32>,
  @location(0) current: vec4<f32>,
  @location(1) previous: vec4<f32>,
};

@vertex
fn vs_main(@location(0) p: vec3<f32>) -> Out {
  let local = vec4<f32>(p.x + history.current.x, p.yz, 1.0);
  let prior = vec4<f32>(p.x + history.previous.x, p.yz, 1.0);
  let world = model * local;
  return Out(vp * world, history.current_vp * world, history.previous_vp * (history.previous_model * prior));
}

@fragment
fn fs_main(in: Out) -> @location(0) vec4<f32> {
  if (in.previous.w <= 0.0) { return vec4<f32>(0.0); }
  let prior = in.previous.xyz / in.previous.w;
  if (prior.z < 0.0 || prior.z > 1.0) { return vec4<f32>(0.0); }
  let delta = (prior.xy - in.current.xy / in.current.w) * vec2<f32>(0.5, -0.5);
  return vec4<f32>(delta, prior.z, 1.0);
}
