@group(0) @binding(0) var<storage, read> phase: array<f32>;
@group(1) @binding(0) var<storage, read_write> height: array<vec4<f32>>;
@group(2) @binding(0) var<uniform> params: vec4<f32>;

@compute @workgroup_size(32, 1, 1)
fn cs_main(@builtin(global_invocation_id) id: vec3<u32>) {
  let x = f32(id.x) / 512.0;
  let t = params.x;
  let f = x * vec4<f32>(9.0, 12.0, 11.0, 7.0) + vec4<f32>(phase[0], phase[1], phase[2], phase[3]) + t;
  let h = sin(f) + 0.32 * cos(f * 2.7) + 0.15 * sin(f * 8.0) + 0.05 * cos(f * 19.0);
  height[id.x] = vec4<f32>(0.48, 0.60, 0.70, 0.84) + h * params.y;
}
