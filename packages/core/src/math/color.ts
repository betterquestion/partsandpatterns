function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

/** Linear RGBA color (r, g, b, a in linear space for GPU uniforms). */
export class Color {
  r: number;
  g: number;
  b: number;
  a: number;

  constructor(r = 1, g = 1, b = 1, a = 1) {
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
  }

  static linear(r: number, g: number, b: number, a = 1): Color {
    return new Color(r, g, b, a);
  }

  static srgb(r: number, g: number, b: number, a = 1): Color {
    return new Color(
      srgbChannelToLinear(r),
      srgbChannelToLinear(g),
      srgbChannelToLinear(b),
      a
    );
  }

  static hex(rgb: number, a = 1): Color {
    const r = ((rgb >> 16) & 0xff) / 255;
    const g = ((rgb >> 8) & 0xff) / 255;
    const b = (rgb & 0xff) / 255;
    return Color.srgb(r, g, b, a);
  }

  /** Construct from HSL (h in [0, 360), s and l in [0, 1]) interpreted as sRGB, converted to linear. */
  static hsl(h: number, s: number, l: number, a = 1): Color {
    const hue = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = l - c * 0.5;
    let r = 0;
    let g = 0;
    let b = 0;
    if(hue < 60) { r = c; g = x; } else if(hue < 120) { r = x; g = c; } else if(hue < 180) { g = c; b = x; } else if(hue < 240) { g = x; b = c; } else if(hue < 300) { r = x; b = c; } else { r = c; b = x; }
    return Color.srgb(r + m, g + m, b + m, a);
  }

  static white(): Color { return new Color(1, 1, 1, 1); }
  static black(): Color { return new Color(0, 0, 0, 1); }
  static transparent(): Color { return new Color(0, 0, 0, 0); }

  set(r: number, g: number, b: number, a = 1): this {
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
    return this;
  }

  clone(): Color {
    return new Color(this.r, this.g, this.b, this.a);
  }

  toLinearRGBA(out = new Float32Array(4)): Float32Array {
    out[0] = this.r;
    out[1] = this.g;
    out[2] = this.b;
    out[3] = this.a;
    return out;
  }

  toSrgb(): { r: number, g: number, b: number, a: number } {
    return {
      r: linearChannelToSrgb(this.r),
      g: linearChannelToSrgb(this.g),
      b: linearChannelToSrgb(this.b),
      a: this.a
    };
  }
}
