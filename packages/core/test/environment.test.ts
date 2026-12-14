import { expect, test } from "bun:test";
import { bakeEnvironment, RenderTexture } from "../src/render/index.ts";

test("a constant environment retains its radiance at every roughness and in diffuse irradiance", () => {
  const size = 16;
  const { pixels, width, height } = bakeEnvironment(() => [1, 4, 16], size);
  expect([width, height]).toEqual([6 * size, 7 * size]);
  for(let row = 0; row <= 5; row++) {
    for(let face = 0; face < 6; face++) {
      const index = 4 * (row * size * width + face * size);
      expect(pixels[index]).toBe(64);
      expect(Math.abs(pixels[index + 1]! - 127.5)).toBeLessThan(1);
      expect(pixels[index + 2]).toBe(255);
    }
  }
  const lut = 4 * 6 * size * width;
  // A smooth surface at normal incidence preserves F0. Grazing angles add Fresnel bias.
  expect(pixels[lut + 4 * (size - 1)]).toBeGreaterThan(245);
  expect(pixels[lut + 1]).toBeGreaterThan(180);
  expect(pixels[lut + 4 * (size - 1) + 1]).toBe(0);
});

test("cubemap sampling preserves face order and filters light onto adjacent faces", () => {
  const faces = Array.from({ length: 6 }, (_, i) => ({
    width: 1,
    height: 1,
    pixels: new Uint8Array([i === 0 ? 255 : 0, 40 * i, 0, 255])
  }));
  const { width, pixels } = bakeEnvironment(faces, 8);
  for(let i = 0; i < 6; i++) {
    expect(pixels[i * 32 + 1]).toBe(Math.round(255 * (40 * i / 255) ** 1.1 / 4));
  }
  expect(pixels[(40 * width + 16) * 4]).toBeGreaterThan(0);
  expect(() => bakeEnvironment(faces.slice(1))).toThrow(/six/);
  expect(() => bakeEnvironment([...faces.slice(1), RenderTexture(1, 1)])).toThrow(/square/);
  expect(() => bakeEnvironment(faces, Infinity)).toThrow(RangeError);
});
