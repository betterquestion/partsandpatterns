import { Color, Quat, Vec2, Vec3 } from "../math/index.ts";

export type EaseFn = (t: number) => number;

export function clamp01(t: number): number {
  if(t <= 0) return 0;
  if(t >= 1) return 1;
  return t;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpVec2(a: Vec2, b: Vec2, t: number): Vec2 {
  return new Vec2(lerp(a.x, b.x, t), lerp(a.y, b.y, t));
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return new Vec3(lerp(a.x, b.x, t), lerp(a.y, b.y, t), lerp(a.z, b.z, t));
}

export function lerpColor(a: Color, b: Color, t: number): Color {
  return Color.linear(
    lerp(a.r, b.r, t),
    lerp(a.g, b.g, t),
    lerp(a.b, b.b, t),
    lerp(a.a, b.a, t)
  );
}

export function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  return a.slerp(b, t);
}

function cubicBezierAxis(t: number, p1: number, p2: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

function cubicBezierSlope(t: number, p1: number, p2: number): number {
  const u = 1 - t;
  return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

/** Creates a CSS-style cubic-bezier easing curve. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): EaseFn {
  return (x: number): number => {
    if(x <= 0) return 0;
    if(x >= 1) return 1;
    let t = x;
    for(let i = 0; i < 6; i++) {
      const err = cubicBezierAxis(t, x1, x2) - x;
      if(Math.abs(err) < 1e-6) break;
      const d = cubicBezierSlope(t, x1, x2);
      if(Math.abs(d) < 1e-6) break;
      t = clamp01(t - err / d);
    }
    return cubicBezierAxis(t, y1, y2);
  };
}

const C1 = 1.70158;
const C2 = C1 * 1.525;
const C3 = C1 + 1;
const C4 = (2 * Math.PI) / 3;

export const Ease = {
  linear: (t: number): number => t,
  step: (t: number): number => (t < 1 ? 0 : 1),

  inQuad: (t: number): number => t * t,
  outQuad: (t: number): number => 1 - (1 - t) * (1 - t),
  inOutQuad: (t: number): number => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),

  inCubic: (t: number): number => t * t * t,
  outCubic: (t: number): number => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),

  inQuart: (t: number): number => t * t * t * t,
  outQuart: (t: number): number => 1 - Math.pow(1 - t, 4),
  inOutQuart: (t: number): number => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2),

  inSine: (t: number): number => 1 - Math.cos((t * Math.PI) / 2),
  outSine: (t: number): number => Math.sin((t * Math.PI) / 2),
  inOutSine: (t: number): number => -(Math.cos(Math.PI * t) - 1) / 2,

  inExpo: (t: number): number => (t === 0 ? 0 : Math.pow(2, 10 * t - 10)),
  outExpo: (t: number): number => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutExpo: (t: number): number => {
    if(t === 0) return 0;
    if(t === 1) return 1;
    return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
  },

  inBack: (t: number): number => C3 * t * t * t - C1 * t * t,
  outBack: (t: number): number => 1 + C3 * Math.pow(t - 1, 3) + C1 * Math.pow(t - 1, 2),
  inOutBack: (t: number): number => {
    return t < 0.5
      ? (Math.pow(2 * t, 2) * ((C2 + 1) * 2 * t - C2)) / 2
      : (Math.pow(2 * t - 2, 2) * ((C2 + 1) * (t * 2 - 2) + C2) + 2) / 2;
  },

  inElastic: (t: number): number => {
    if(t === 0) return 0;
    if(t === 1) return 1;
    return -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * C4);
  },
  outElastic: (t: number): number => {
    if(t === 0) return 0;
    if(t === 1) return 1;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * C4) + 1;
  },

  outBounce: (t: number): number => {
    const n1 = 7.5625;
    const d1 = 2.75;
    if(t < 1 / d1) return n1 * t * t;
    if(t < 2 / d1) {
      const x = t - 1.5 / d1;
      return n1 * x * x + 0.75;
    }
    if(t < 2.5 / d1) {
      const x = t - 2.25 / d1;
      return n1 * x * x + 0.9375;
    }
    const x = t - 2.625 / d1;
    return n1 * x * x + 0.984375;
  },

  cubicBezier
} as const;
