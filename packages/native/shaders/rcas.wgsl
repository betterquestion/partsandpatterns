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

// WGSL adaptation of AMD FidelityFX FSR 1, ffx_fsr1.h.
alias F = f32;

@group(2) @binding(0) var u_tex0: texture_2d<f32>;
@group(2) @binding(1) var u_linear: sampler;

@fragment
fn fs_main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(pos.xy);
  let hi = vec2<i32>(textureDimensions(u_tex0, 0)) - vec2<i32>(1);
  let c = vec4<F>(textureLoad(u_tex0, p, 0));
  let n = vec3<F>(textureLoad(u_tex0, vec2<i32>(p.x, max(p.y - 1, 0)), 0).rgb);
  let s = vec3<F>(textureLoad(u_tex0, vec2<i32>(p.x, min(p.y + 1, hi.y)), 0).rgb);
  let w = vec3<F>(textureLoad(u_tex0, vec2<i32>(max(p.x - 1, 0), p.y), 0).rgb);
  let e = vec3<F>(textureLoad(u_tex0, vec2<i32>(min(p.x + 1, hi.x), p.y), 0).rgb);
  let low = min(min(n, s), min(w, e));
  let high = max(max(n, s), max(w, e));
  if (all(low == c.rgb) && all(high == c.rgb)) { return vec4<f32>(c); }
  let eps = vec3<F>(F(1e-4));
  let bound = max(-min(low, c.rgb) / max(F(4.0) * high, eps),
                  (max(high, c.rgb) - F(1.0)) / max(F(4.0) * (F(1.0) - low), eps));
  // Half a stop of attenuation, preserving alpha.
  let k = clamp(max(max(bound.r, bound.g), bound.b), F(-0.1875), F(0.0)) * F(0.70710678);
  return vec4<f32>(vec3<f32>((c.rgb + k * (n + s + w + e)) / (F(1.0) + F(4.0) * k)), f32(c.a));
}
