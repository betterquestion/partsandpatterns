// FidelityFX Super Resolution Sample
//
// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files(the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and / or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions :
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.

// WGSL adaptation of AMD FidelityFX FSR 1, ffx_fsr1.h (FP32 path).
@group(2) @binding(0) var u_tex0: texture_2d<f32>;
@group(2) @binding(1) var u_linear: sampler;

fn easu_luma(c: vec4<f32>) -> f32 {
  return dot(c.rgb, vec3<f32>(0.5, 1.0, 0.5));
}

fn easu_edge(a: vec4<f32>, b: vec4<f32>, center: vec4<f32>, d: vec4<f32>, e: vec4<f32>) -> vec3<f32> {
  let left = vec2<f32>(easu_luma(b), easu_luma(a));
  let right = vec2<f32>(easu_luma(d), easu_luma(e));
  let c = easu_luma(center);
  let delta = right - left;
  let slope = max(abs(right - c), abs(left - c));
  let strength = saturate(abs(delta) / max(slope, vec2<f32>(1e-6)));
  return vec3<f32>(delta, dot(strength, strength));
}

// Only kernel weights and accumulation use the optional Vulkan half variant.
// Keep source coordinates, edge detection and the final clamp in FP32.
alias TapFloat = f32;

fn easu_tap(offset: vec2<TapFloat>, metric: vec3<TapFloat>, lobe: TapFloat, color: vec3<TapFloat>) -> vec4<TapFloat> {
  let d = min(dot(offset.xxy * offset.xyy, metric), (1.0 / lobe));
  let a = lobe * d - 1.0;
  let b = 0.4 * d - 1.0;
  let weight = (1.5625 * b * b - 0.5625) * a * a;
  return weight * vec4<TapFloat>(color, 1.0);
}

@fragment
fn fs_main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let dims = textureDimensions(u_tex0, 0);
  let pos = uv * vec2<f32>(dims) - 0.5;
  let p = fract(pos);
  // Gather at the footprint center so rounding cannot shift the 2x2 block.
  // Components run from bottom left to bottom right, top right, top left.
  let center = (floor(pos) + 1.0) / vec2<f32>(dims);
  let red = textureGather(0, u_tex0, u_linear, center);
  let green = textureGather(1, u_tex0, u_linear, center);
  let blue = textureGather(2, u_tex0, u_linear, center);
  let coverage = textureGather(3, u_tex0, u_linear, center);
  let f = vec4<f32>(red.w, green.w, blue.w, coverage.w);
  let g = vec4<f32>(red.z, green.z, blue.z, coverage.z);
  let j = vec4<f32>(red.x, green.x, blue.x, coverage.x);
  let k = vec4<f32>(red.y, green.y, blue.y, coverage.y);
  let lo = min(min(f, g), min(j, k));
  let high = max(max(f, g), max(j, k));
  // EASU clamps to this range. Constant blocks are exact, and bilinear
  // stays within two display levels on low-contrast blocks before sharpening.
  if (all(high == lo)) { return lo; }
  if (all(high - lo <= vec4<f32>(2.0 / 255.0))) { return mix(mix(f, g, p.x), mix(j, k, p.x), p.y); }

  // Tap names follow the reference footprint. Explicit loads avoid
  // dynamic array indexing in the fragment shader.
  //   b c
  // e f g h
  // i j k l
  //   n o
  let base = (floor(pos) + 0.5) / vec2<f32>(dims);
  let b = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(0, -1));
  let c = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(1, -1));
  let e = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(-1, 0));
  let h = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(2, 0));
  let i = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(-1, 1));
  let l = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(2, 1));
  let n = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(0, 2));
  let o = textureSampleLevel(u_tex0, u_linear, base, 0.0, vec2<i32>(1, 2));
  let top = mix(
    easu_edge(b, e, f, g, j),
    easu_edge(c, f, g, h, k), p.x);
  let bottom = mix(
    easu_edge(f, i, j, k, n),
    easu_edge(g, j, k, l, o), p.x);
  let edge = mix(top, bottom, p.y);
  let norm2 = dot(edge.xy, edge.xy);
  var dir = vec2<f32>(1.0, 0.0);
  if (norm2 >= 1.0 / 32768.0) { dir = edge.xy * inverseSqrt(norm2); }
  let strength = 0.25 * edge.z * edge.z;
  let stretch = 1.0 / max(abs(dir.x), abs(dir.y));
  let axes = vec2<f32>(mix(1.0, stretch, strength), 1.0 - 0.5 * strength);
  let lobe = mix(0.5, 0.21, strength);
  // Expand the rotated squared distance once for all twelve taps.
  let scale = axes * axes;
  let metric = vec3<f32>(dot(scale, dir * dir),
    2.0 * dir.x * dir.y * (scale.x - scale.y), dot(scale, dir.yx * dir.yx));
  let pixel = vec2<TapFloat>(p);
  let shape = vec3<TapFloat>(metric);
  let kernel = TapFloat(lobe);
  var total = vec4<TapFloat>(0.0);
  total += easu_tap(vec2<TapFloat>(0.0, -1.0) - pixel, shape, kernel, vec3<TapFloat>(b.rgb));
  total += easu_tap(vec2<TapFloat>(1.0, -1.0) - pixel, shape, kernel, vec3<TapFloat>(c.rgb));
  total += easu_tap(vec2<TapFloat>(-1.0, 0.0) - pixel, shape, kernel, vec3<TapFloat>(e.rgb));
  total += easu_tap(vec2<TapFloat>(0.0, 0.0) - pixel, shape, kernel, vec3<TapFloat>(f.rgb));
  total += easu_tap(vec2<TapFloat>(1.0, 0.0) - pixel, shape, kernel, vec3<TapFloat>(g.rgb));
  total += easu_tap(vec2<TapFloat>(2.0, 0.0) - pixel, shape, kernel, vec3<TapFloat>(h.rgb));
  total += easu_tap(vec2<TapFloat>(-1.0, 1.0) - pixel, shape, kernel, vec3<TapFloat>(i.rgb));
  total += easu_tap(vec2<TapFloat>(0.0, 1.0) - pixel, shape, kernel, vec3<TapFloat>(j.rgb));
  total += easu_tap(vec2<TapFloat>(1.0, 1.0) - pixel, shape, kernel, vec3<TapFloat>(k.rgb));
  total += easu_tap(vec2<TapFloat>(2.0, 1.0) - pixel, shape, kernel, vec3<TapFloat>(l.rgb));
  total += easu_tap(vec2<TapFloat>(0.0, 2.0) - pixel, shape, kernel, vec3<TapFloat>(n.rgb));
  total += easu_tap(vec2<TapFloat>(1.0, 2.0) - pixel, shape, kernel, vec3<TapFloat>(o.rgb));
  let alpha = mix(mix(f.a, g.a, p.x), mix(j.a, k.a, p.x), p.y);
  return vec4<f32>(clamp(vec3<f32>(total.rgb / total.a), lo.rgb, high.rgb), alpha);
}
