struct ShadowFrameUniforms {
  light_view_proj: mat4x4<f32>,
};


@group(1) @binding(0) var<uniform> u_shadow: ShadowFrameUniforms;


struct Influence {
  joints: vec4<f32>,
  weights: vec4<f32>,
};

@group(0) @binding(0) var<storage, read> palette: array<mat4x4<f32>>;
@group(0) @binding(1) var<storage, read> influences: array<Influence>;

struct VertexInput {
  @builtin(vertex_index) vertex: u32,
  @location(9) skin: vec4<f32>,
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) m0: vec4<f32>,
  @location(4) m1: vec4<f32>,
  @location(5) m2: vec4<f32>,
  @location(6) m3: vec4<f32>,

};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
  var position = in.position;
  if (in.skin.y > 0.0) {
    let influence = influences[in.vertex];
    var blend = mat4x4<f32>();
    for (var i = 0u; i < 4u; i++) {
      let weight = influence.weights[i];
      if (weight > 0.0 && influence.joints[i] < in.skin.y) {
        blend += palette[u32(in.skin.x) + u32(influence.joints[i])] * weight;
      }
    }
    position = (blend * vec4<f32>(in.position, 1.0)).xyz;
  }
  let model = mat4x4<f32>(in.m0, in.m1, in.m2, in.m3);
  return VertexOutput(u_shadow.light_view_proj * (model * vec4<f32>(position, 1.0)), in.uv);
}

@group(2) @binding(0) var base: texture_2d<f32>;
@group(2) @binding(1) var base_sampler: sampler;
@group(3) @binding(0) var<uniform> alpha: vec4<f32>;

@fragment
fn fs_main(in: VertexOutput) {
  if (alpha.y >= 0.0 && alpha.x * textureSample(base, base_sampler, in.uv).a < alpha.y) {
    discard;
  }
}
