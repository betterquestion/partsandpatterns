import type { TextureData } from "partsandpatterns/render";

// ---------------------------------------------------------------------------
// Procedural RGBA8 Sprite Textures
// ---------------------------------------------------------------------------

export function makeTileTexture(size = 64): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const border = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      const inner = x === 3 || y === 3 || x === size - 4 || y === size - 4;
      const checker = ((x >> 4) + (y >> 4)) % 2 === 0;
      if(border) {
        pixels[idx] = 48;
        pixels[idx + 1] = 66;
        pixels[idx + 2] = 98;
        pixels[idx + 3] = 255;
      } else if(inner) {
        pixels[idx] = 32;
        pixels[idx + 1] = 45;
        pixels[idx + 2] = 70;
        pixels[idx + 3] = 255;
      } else {
        pixels[idx] = checker ? 24 : 20;
        pixels[idx + 1] = checker ? 33 : 28;
        pixels[idx + 2] = checker ? 52 : 44;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}

export function makeShipTexture(size = 64): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const dist = Math.hypot(nx, ny);
      const manhattan = Math.abs(nx) + Math.abs(ny);
      if(manhattan < 0.88) {
        const core = dist < 0.34;
        const rim = manhattan > 0.72;
        if(core) {
          pixels[idx] = 255;
          pixels[idx + 1] = 248;
          pixels[idx + 2] = 210;
          pixels[idx + 3] = 255;
        } else if(rim) {
          pixels[idx] = 56;
          pixels[idx + 1] = 189;
          pixels[idx + 2] = 248;
          pixels[idx + 3] = 255;
        } else {
          pixels[idx] = 14;
          pixels[idx + 1] = 132;
          pixels[idx + 2] = 212;
          pixels[idx + 3] = 255;
        }
      } else {
        pixels[idx] = 18;
        pixels[idx + 1] = 28;
        pixels[idx + 2] = 48;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}

export function makeGemTexture(size = 48): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const facet = Math.max(Math.abs(nx), Math.abs(ny));
      const highlight = nx < 0 && ny < 0;
      if(facet < 0.76) {
        pixels[idx] = highlight ? 253 : 234;
        pixels[idx + 1] = highlight ? 224 : 179;
        pixels[idx + 2] = highlight ? 115 : 32;
        pixels[idx + 3] = 255;
      } else {
        pixels[idx] = 161;
        pixels[idx + 1] = 98;
        pixels[idx + 2] = 7;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}

export function makeDroneTexture(size = 48): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const dist = Math.hypot(nx, ny);
      if(dist < 0.35) {
        pixels[idx] = 254;
        pixels[idx + 1] = 202;
        pixels[idx + 2] = 202;
        pixels[idx + 3] = 255;
      } else if(dist < 0.78) {
        pixels[idx] = 239;
        pixels[idx + 1] = 68;
        pixels[idx + 2] = 68;
        pixels[idx + 3] = 255;
      } else {
        pixels[idx] = 127;
        pixels[idx + 1] = 29;
        pixels[idx + 2] = 29;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}
