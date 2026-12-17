// Rasterize against the scene depth with the same jitter as PBR. Interpolate
// homogeneous positions before division so perspective motion stays correct.
struct MotionUniforms {
  raster: mat4x4<f32>,
  current: mat4x4<f32>,
  previous: mat4x4<f32>,
  previous_model: mat4x4<f32>,
};
@group(1) @binding(0) var<uniform> frame: MotionUniforms;

struct Influence {
  joints: vec4<f32>,
  weights: vec4<f32>,
};
@group(0) @binding(0) var<storage, read> palette: array<mat4x4<f32>>;
@group(0) @binding(1) var<storage, read> influences: array<Influence>;

struct MotionVertex {
  @builtin(position) position: vec4<f32>,
  @location(0) current: vec4<f32>,
  @location(1) previous: vec4<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vertex: u32, @location(9) skin: vec4<f32>,
           @location(0) position: vec3<f32>,
           @location(3) m0: vec4<f32>, @location(4) m1: vec4<f32>,
           @location(5) m2: vec4<f32>, @location(6) m3: vec4<f32>) -> MotionVertex {
  let bind = vec4<f32>(position, 1.0);
  var local = position;
  var previous_local = position;
  if (skin.y > 0.0) {
    let influence = influences[vertex];
    var blend = mat4x4<f32>();
    var prior = mat4x4<f32>();
    for (var i = 0u; i < 4u; i++) {
      let weight = influence.weights[i];
      if (weight > 0.0 && influence.joints[i] < skin.y) {
        let joint = u32(skin.x) + u32(influence.joints[i]);
        blend += palette[joint] * weight;
        prior += palette[joint + u32(skin.y)] * weight;
      }
    }
    local = (blend * bind).xyz;
    previous_local = (prior * bind).xyz;
  }
  let world = mat4x4<f32>(m0, m1, m2, m3) * vec4<f32>(local, 1.0);
  var out: MotionVertex;
  out.position = frame.raster * world;
  out.current = frame.current * world;
  out.previous = frame.previous * (frame.previous_model * vec4<f32>(previous_local, 1.0));
  return out;
}

@fragment
fn fs_main(in: MotionVertex) -> @location(0) vec4<f32> {
  if (in.previous.w <= 0.0) { return vec4<f32>(2048.0, 2048.0, 0.0, 0.0); }
  let prior = in.previous.xyz / in.previous.w;
  if (prior.z < 0.0 || prior.z > 1.0) { return vec4<f32>(2048.0, 2048.0, 0.0, 0.0); }
  let delta = (prior.xy - in.current.xy / in.current.w) * vec2<f32>(0.5, -0.5);
  return vec4<f32>(delta, prior.z, 1.0);
}
