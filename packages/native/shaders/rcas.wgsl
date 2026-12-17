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

@fragment
fn fs_main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(u_tex0, u_linear, uv, 0.0);
  let n = textureSampleLevel(u_tex0, u_linear, uv, 0.0, vec2<i32>(0, -1)).rgb;
  let s = textureSampleLevel(u_tex0, u_linear, uv, 0.0, vec2<i32>(0, 1)).rgb;
  let w = textureSampleLevel(u_tex0, u_linear, uv, 0.0, vec2<i32>(-1, 0)).rgb;
  let e = textureSampleLevel(u_tex0, u_linear, uv, 0.0, vec2<i32>(1, 0)).rgb;
  let low = min(min(n, s), min(w, e));
  let high = max(max(n, s), max(w, e));
  if (all(low == c.rgb) && all(high == c.rgb)) { return c; }
  let eps = vec3<f32>(1e-6);
  let bound = max(-min(low, c.rgb) / max(4.0 * high, eps),
                  (max(high, c.rgb) - 1.0) / max(4.0 * (1.0 - low), eps));
  // Half a stop of attenuation, preserving alpha.
  let k = clamp(max(max(bound.r, bound.g), bound.b), -0.1875, 0.0) * exp2(-0.5);
  return vec4<f32>((c.rgb + k * (n + s + w + e)) / (1.0 + 4.0 * k), c.a);
}
