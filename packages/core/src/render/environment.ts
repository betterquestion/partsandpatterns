import type { TextureData } from "./mesh.ts";

export type EnvironmentSampler = (x: number, y: number, z: number) => readonly [number, number, number];

/** Six square sRGB images ordered +X, -X, +Y, -Y, +Z, -Z, or a linear radiance function. */
export function bakeEnvironment(source: readonly TextureData[] | EnvironmentSampler, size = 32): TextureData {
  if(!Number.isInteger(size) || size < 8 || size > 128) throw new RangeError("Expected a face size from 8 to 128");
  const sample = typeof source === "function" ? source : cubeSampler(source);
  const width = size * 6;
  const height = size * 7;
  const pixels = new Uint8Array(width * height * 4);
  // Rows 0..4 are GGX reflection levels. Row 5 stores irradiance / pi.
  // Row 6 contains the split-sum BRDF table. RGB uses a square-root encoding up to 16.
  for(let level = 0; level <= 5; level++) {
    // Spend integration samples on the wider lobes at a lower spatial resolution.
    const resolution = Math.max(8, size >> Math.min(level, 2));
    const kernel = hemisphere(level / 4, level === 5);
    for(let face = 0; face < 6; face++) {
      for(let j = 0; j < resolution; j++) {
        for(let i = 0; i < resolution; i++) {
          const u = 2 * (i + 0.5) / resolution - 1;
          const v = 2 * (j + 0.5) / resolution - 1;
          const [x, y, z] = direction(face, u, v);
          const [a, b, c] = Math.abs(z) < 0.999 ? unit(-y, x, 0) : unit(0, -z, y);
          let r = 0;
          let g = 0;
          let blue = 0;
          for(const [tx, ty, tz, weight] of kernel) {
            const color = sample(x * tz + a * tx + (y * c - z * b) * ty,
              y * tz + b * tx + (z * a - x * c) * ty, z * tz + c * tx + (x * b - y * a) * ty);
            r += color[0] * weight;
            g += color[1] * weight;
            blue += color[2] * weight;
          }
          const offset = ((level * size + j) * width + face * size + i) * 4;
          pixels.set([encode(r), encode(g), encode(blue), 255], offset);
        }
      }
    }
  }
  for(let y = 0; y < size; y++) {
    const samples = halfVectors((y + 0.5) / size, 128);
    for(let x = 0; x < size; x++) {
      const nv = (x + 0.5) / size;
      const vx = Math.sqrt(1 - nv * nv);
      const alpha2 = ((y + 0.5) / size) ** 4;
      let scale = 0;
      let bias = 0;
      for(const [hx,, hz] of samples) {
        const vh = Math.max(0, vx * hx + nv * hz);
        const nl = 2 * vh * hz - nv;
        if(nl <= 0) continue;
        const lambdaV = nl * Math.sqrt(alpha2 + (1 - alpha2) * nv * nv);
        const lambdaL = nv * Math.sqrt(alpha2 + (1 - alpha2) * nl * nl);
        const visibility = 2 * nl * vh / (hz * (lambdaV + lambdaL));
        const fc = (1 - vh) ** 5;
        scale += visibility * (1 - fc);
        bias += visibility * fc;
      }
      pixels.set([scale, bias].map(n => Math.round(255 * Math.min(1, n / samples.length))), ((6 * size + y) * width + x) * 4);
    }
  }
  return { width, height, pixels };
}

function encode(n: number) {
  return Math.round(255 * Math.sqrt(Math.max(0, Math.min(1, n / 16))));
}

function unit(x: number, y: number, z: number): [number, number, number] {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}

function direction(face: number, u: number, v: number) {
  switch(face) {
    case 0: return unit(1, -v, -u);
    case 1: return unit(-1, -v, u);
    case 2: return unit(u, 1, v);
    case 3: return unit(u, -1, -v);
    case 4: return unit(u, -v, 1);
    default: return unit(-u, -v, -1);
  }
}

function cubeSampler(faces: readonly TextureData[]): EnvironmentSampler {
  const n = faces[0]?.width ?? 0;
  if(faces.length !== 6 || !Number.isInteger(n) || n < 1 ||
    faces.some(f => f.width !== n || f.height !== n || f.pixels.length !== n * n * 4)) {
    throw new Error("Expected six equal square RGBA images");
  }
  const transfer = Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2);
  function pixel(v: number) { return Math.max(0, Math.min(n - 1, Math.floor((v + 1) * n / 2))); }
  return (x, y, z) => {
    const m = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
    const face = Math.abs(x) === m ? (x > 0 ? 0 : 1) : Math.abs(y) === m ? (y > 0 ? 2 : 3) : (z > 0 ? 4 : 5);
    const u = face === 0 ? -z : face === 1 ? z : face === 5 ? -x : x;
    const v = face === 2 ? z : face === 3 ? -z : -y;
    const index = (pixel(v / m) * n + pixel(u / m)) * 4;
    const data = faces[face]!.pixels;
    return [transfer[data[index]!]!, transfer[data[index + 1]!]!, transfer[data[index + 2]!]!];
  };
}

function halfVectors(roughness: number, count: number) {
  return Array.from({ length: count }, (_, i): [number, number, number] => {
    const u = (i + 0.5) / count;
    const phi = i * 2.399963229728653;
    const cos = Math.sqrt((1 - u) / (1 + (roughness ** 4 - 1) * u));
    const sin = Math.sqrt(1 - cos * cos);
    return [sin * Math.cos(phi), sin * Math.sin(phi), cos];
  });
}

function hemisphere(roughness: number, diffuse: boolean) {
  const kernel: Array<[number, number, number, number]> = [];
  let total = 0;
  for(const [x, y, z] of halfVectors(diffuse ? 1 : roughness, roughness === 0 ? 1 : roughness < 0.5 ? 64 : 192)) {
    const nl = 2 * z * z - 1;
    if(diffuse) kernel.push([x, y, z, 1]);
    else if(nl > 0) kernel.push([2 * x * z, 2 * y * z, nl, nl]);
    else continue;
    total += diffuse ? 1 : nl;
  }
  for(const entry of kernel) entry[3] /= total;
  return kernel;
}
