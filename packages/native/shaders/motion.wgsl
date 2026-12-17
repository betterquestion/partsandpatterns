// Rasterize against the scene depth with the same jitter as PBR. Interpolate
// homogeneous positions before division so perspective motion stays correct.
struct MotionUniforms {
  raster: mat4x4<f32>,
  current: mat4x4<f32>,
  previous: mat4x4<f32>,
  previous_model: mat4x4<f32>,
};
@group(1) @binding(0) var<uniform> frame: MotionUniforms;

struct MotionVertex {
  @builtin(position) position: vec4<f32>,
  @location(0) current: vec4<f32>,
  @location(1) previous: vec4<f32>,
};

@vertex
fn vs_main(@location(0) position: vec3<f32>,
           @location(3) m0: vec4<f32>, @location(4) m1: vec4<f32>,
           @location(5) m2: vec4<f32>, @location(6) m3: vec4<f32>) -> MotionVertex {
  let local = vec4<f32>(position, 1.0);
  let world = mat4x4<f32>(m0, m1, m2, m3) * local;
  var out: MotionVertex;
  out.position = frame.raster * world;
  out.current = frame.current * world;
  out.previous = frame.previous * (frame.previous_model * local);
  return out;
}

@fragment
fn fs_main(in: MotionVertex) -> @location(0) vec4<f32> {
  if (in.previous.w <= 0.0) { return vec4<f32>(0.0); }
  let prior = in.previous.xyz / in.previous.w;
  if (prior.z < 0.0 || prior.z > 1.0) { return vec4<f32>(0.0); }
  let delta = (prior.xy - in.current.xy / in.current.w) * vec2<f32>(0.5, -0.5);
  return vec4<f32>(delta, prior.z, 1.0);
}
