struct Frame {
  cameraPos: vec3<f32>,
  time: f32,
  viewportSize: vec2<f32>,
  inverseViewport: vec2<f32>,
}
@group(3) @binding(1) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> vp: mat4x4<f32>;
@group(1) @binding(1) var<uniform> model: mat4x4<f32>;

@vertex
fn vs_main(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
  let offset = vec3(frame.viewportSize.x * 0.25, frame.cameraPos.z * 10.0, 0.0);
  return vp * model * vec4(pos + offset, 1.0);
}

@fragment
fn fs_main(@builtin(position) pixel: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = pixel.xy * frame.inverseViewport;
  return vec4(uv, 0.5 + 0.5 * sin(frame.time * 4.0), 1.0);
}
