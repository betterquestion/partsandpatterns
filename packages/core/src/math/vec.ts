export type Vec2Like = { readonly x: number, readonly y: number } | readonly [number, number];
export type Vec3Like = { readonly x: number, readonly y: number, readonly z: number } | readonly [number, number, number];
export type Vec4Like = { readonly x: number, readonly y: number, readonly z: number, readonly w: number } | readonly [number, number, number, number];

export function readVec2X(v: Vec2Like): number {
  return Array.isArray(v) ? v[0] : (v as { readonly x: number }).x;
}

export function readVec2Y(v: Vec2Like): number {
  return Array.isArray(v) ? v[1] : (v as { readonly y: number }).y;
}

export function readVec3X(v: Vec3Like): number {
  return Array.isArray(v) ? v[0] : (v as { readonly x: number }).x;
}

export function readVec3Y(v: Vec3Like): number {
  return Array.isArray(v) ? v[1] : (v as { readonly y: number }).y;
}

export function readVec3Z(v: Vec3Like): number {
  return Array.isArray(v) ? v[2] : (v as { readonly z: number }).z;
}

export class Vec2 {
  x: number;
  y: number;

  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }

  static zero(): Vec2 {
    return new Vec2(0, 0);
  }

  static one(): Vec2 {
    return new Vec2(1, 1);
  }

  static from(v: Vec2Like): Vec2 {
    return new Vec2(readVec2X(v), readVec2Y(v));
  }

  set(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }

  copy(v: Vec2Like): this {
    this.x = readVec2X(v);
    this.y = readVec2Y(v);
    return this;
  }

  clone(): Vec2 {
    return new Vec2(this.x, this.y);
  }

  addInto(b: Vec2Like, out: Vec2): Vec2 {
    out.x = this.x + readVec2X(b);
    out.y = this.y + readVec2Y(b);
    return out;
  }

  add(b: Vec2Like): Vec2 {
    return this.addInto(b, new Vec2());
  }

  subInto(b: Vec2Like, out: Vec2): Vec2 {
    out.x = this.x - readVec2X(b);
    out.y = this.y - readVec2Y(b);
    return out;
  }

  sub(b: Vec2Like): Vec2 {
    return this.subInto(b, new Vec2());
  }

  scaleInto(s: number, out: Vec2): Vec2 {
    out.x = this.x * s;
    out.y = this.y * s;
    return out;
  }

  scale(s: number): Vec2 {
    return this.scaleInto(s, new Vec2());
  }

  negateInto(out: Vec2): Vec2 {
    out.x = -this.x;
    out.y = -this.y;
    return out;
  }

  negate(): Vec2 {
    return this.negateInto(new Vec2());
  }

  dot(b: Vec2Like): number {
    return this.x * readVec2X(b) + this.y * readVec2Y(b);
  }

  lengthSq(): number {
    return this.x * this.x + this.y * this.y;
  }

  length(): number {
    return Math.hypot(this.x, this.y);
  }

  normalizeInto(out: Vec2): Vec2 {
    const len = this.length();
    if(len > 0) {
      const inv = 1 / len;
      out.x = this.x * inv;
      out.y = this.y * inv;
    } else {
      out.x = 0;
      out.y = 0;
    }
    return out;
  }

  normalize(): Vec2 {
    return this.normalizeInto(new Vec2());
  }

  lerpInto(b: Vec2Like, t: number, out: Vec2): Vec2 {
    out.x = this.x + (readVec2X(b) - this.x) * t;
    out.y = this.y + (readVec2Y(b) - this.y) * t;
    return out;
  }

  lerp(b: Vec2Like, t: number): Vec2 {
    return this.lerpInto(b, t, new Vec2());
  }

  reflectInto(normal: Vec2Like, out: Vec2): Vec2 {
    const nx = readVec2X(normal);
    const ny = readVec2Y(normal);
    const d = 2 * (this.x * nx + this.y * ny);
    out.x = this.x - d * nx;
    out.y = this.y - d * ny;
    return out;
  }

  reflect(normal: Vec2Like): Vec2 {
    return this.reflectInto(normal, new Vec2());
  }

  projectInto(onto: Vec2Like, out: Vec2): Vec2 {
    const bx = readVec2X(onto);
    const by = readVec2Y(onto);
    const denom = bx * bx + by * by;
    if(denom === 0) {
      out.x = 0;
      out.y = 0;
      return out;
    }
    const factor = (this.x * bx + this.y * by) / denom;
    out.x = bx * factor;
    out.y = by * factor;
    return out;
  }

  project(onto: Vec2Like): Vec2 {
    return this.projectInto(onto, new Vec2());
  }

  distanceSq(b: Vec2Like): number {
    const dx = this.x - readVec2X(b);
    const dy = this.y - readVec2Y(b);
    return dx * dx + dy * dy;
  }

  distance(b: Vec2Like): number {
    return Math.sqrt(this.distanceSq(b));
  }

  minInto(b: Vec2Like, out: Vec2): Vec2 {
    out.x = Math.min(this.x, readVec2X(b));
    out.y = Math.min(this.y, readVec2Y(b));
    return out;
  }

  min(b: Vec2Like): Vec2 {
    return this.minInto(b, new Vec2());
  }

  maxInto(b: Vec2Like, out: Vec2): Vec2 {
    out.x = Math.max(this.x, readVec2X(b));
    out.y = Math.max(this.y, readVec2Y(b));
    return out;
  }

  max(b: Vec2Like): Vec2 {
    return this.maxInto(b, new Vec2());
  }

  clampInto(min: Vec2Like, max: Vec2Like, out: Vec2): Vec2 {
    out.x = Math.max(readVec2X(min), Math.min(readVec2X(max), this.x));
    out.y = Math.max(readVec2Y(min), Math.min(readVec2Y(max), this.y));
    return out;
  }

  clamp(min: Vec2Like, max: Vec2Like): Vec2 {
    return this.clampInto(min, max, new Vec2());
  }

  equals(b: Vec2Like, epsilon = 1e-6): boolean {
    return Math.abs(this.x - readVec2X(b)) <= epsilon && Math.abs(this.y - readVec2Y(b)) <= epsilon;
  }
}

export class Vec3 {
  x: number;
  y: number;
  z: number;

  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  static zero(): Vec3 {
    return new Vec3(0, 0, 0);
  }

  static one(): Vec3 {
    return new Vec3(1, 1, 1);
  }

  static up(): Vec3 {
    return new Vec3(0, 1, 0);
  }

  static right(): Vec3 {
    return new Vec3(1, 0, 0);
  }

  static forward(): Vec3 {
    return new Vec3(0, 0, -1);
  }

  static from(v: Vec3Like): Vec3 {
    return new Vec3(readVec3X(v), readVec3Y(v), readVec3Z(v));
  }

  set(x: number, y: number, z: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  copy(v: Vec3Like): this {
    this.x = readVec3X(v);
    this.y = readVec3Y(v);
    this.z = readVec3Z(v);
    return this;
  }

  clone(): Vec3 {
    return new Vec3(this.x, this.y, this.z);
  }

  addInto(b: Vec3Like, out: Vec3): Vec3 {
    out.x = this.x + readVec3X(b);
    out.y = this.y + readVec3Y(b);
    out.z = this.z + readVec3Z(b);
    return out;
  }

  add(b: Vec3Like): Vec3 {
    return this.addInto(b, new Vec3());
  }

  subInto(b: Vec3Like, out: Vec3): Vec3 {
    out.x = this.x - readVec3X(b);
    out.y = this.y - readVec3Y(b);
    out.z = this.z - readVec3Z(b);
    return out;
  }

  sub(b: Vec3Like): Vec3 {
    return this.subInto(b, new Vec3());
  }

  scaleInto(s: number, out: Vec3): Vec3 {
    out.x = this.x * s;
    out.y = this.y * s;
    out.z = this.z * s;
    return out;
  }

  scale(s: number): Vec3 {
    return this.scaleInto(s, new Vec3());
  }

  negateInto(out: Vec3): Vec3 {
    out.x = -this.x;
    out.y = -this.y;
    out.z = -this.z;
    return out;
  }

  negate(): Vec3 {
    return this.negateInto(new Vec3());
  }

  dot(b: Vec3Like): number {
    return this.x * readVec3X(b) + this.y * readVec3Y(b) + this.z * readVec3Z(b);
  }

  crossInto(b: Vec3Like, out: Vec3): Vec3 {
    const ax = this.x;
    const ay = this.y;
    const az = this.z;
    const bx = readVec3X(b);
    const by = readVec3Y(b);
    const bz = readVec3Z(b);
    out.x = ay * bz - az * by;
    out.y = az * bx - ax * bz;
    out.z = ax * by - ay * bx;
    return out;
  }

  cross(b: Vec3Like): Vec3 {
    return this.crossInto(b, new Vec3());
  }

  lengthSq(): number {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }

  length(): number {
    return Math.hypot(this.x, this.y, this.z);
  }

  normalizeInto(out: Vec3): Vec3 {
    const len = this.length();
    if(len > 0) {
      const inv = 1 / len;
      out.x = this.x * inv;
      out.y = this.y * inv;
      out.z = this.z * inv;
    } else {
      out.x = 0;
      out.y = 0;
      out.z = 0;
    }
    return out;
  }

  normalize(): Vec3 {
    return this.normalizeInto(new Vec3());
  }

  lerpInto(b: Vec3Like, t: number, out: Vec3): Vec3 {
    out.x = this.x + (readVec3X(b) - this.x) * t;
    out.y = this.y + (readVec3Y(b) - this.y) * t;
    out.z = this.z + (readVec3Z(b) - this.z) * t;
    return out;
  }

  lerp(b: Vec3Like, t: number): Vec3 {
    return this.lerpInto(b, t, new Vec3());
  }

  reflectInto(normal: Vec3Like, out: Vec3): Vec3 {
    const nx = readVec3X(normal);
    const ny = readVec3Y(normal);
    const nz = readVec3Z(normal);
    const d = 2 * (this.x * nx + this.y * ny + this.z * nz);
    out.x = this.x - d * nx;
    out.y = this.y - d * ny;
    out.z = this.z - d * nz;
    return out;
  }

  reflect(normal: Vec3Like): Vec3 {
    return this.reflectInto(normal, new Vec3());
  }

  projectInto(onto: Vec3Like, out: Vec3): Vec3 {
    const bx = readVec3X(onto);
    const by = readVec3Y(onto);
    const bz = readVec3Z(onto);
    const denom = bx * bx + by * by + bz * bz;
    if(denom === 0) {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      return out;
    }
    const factor = (this.x * bx + this.y * by + this.z * bz) / denom;
    out.x = bx * factor;
    out.y = by * factor;
    out.z = bz * factor;
    return out;
  }

  project(onto: Vec3Like): Vec3 {
    return this.projectInto(onto, new Vec3());
  }

  distanceSq(b: Vec3Like): number {
    const dx = this.x - readVec3X(b);
    const dy = this.y - readVec3Y(b);
    const dz = this.z - readVec3Z(b);
    return dx * dx + dy * dy + dz * dz;
  }

  distance(b: Vec3Like): number {
    return Math.sqrt(this.distanceSq(b));
  }

  minInto(b: Vec3Like, out: Vec3): Vec3 {
    out.x = Math.min(this.x, readVec3X(b));
    out.y = Math.min(this.y, readVec3Y(b));
    out.z = Math.min(this.z, readVec3Z(b));
    return out;
  }

  min(b: Vec3Like): Vec3 {
    return this.minInto(b, new Vec3());
  }

  maxInto(b: Vec3Like, out: Vec3): Vec3 {
    out.x = Math.max(this.x, readVec3X(b));
    out.y = Math.max(this.y, readVec3Y(b));
    out.z = Math.max(this.z, readVec3Z(b));
    return out;
  }

  max(b: Vec3Like): Vec3 {
    return this.maxInto(b, new Vec3());
  }

  clampInto(min: Vec3Like, max: Vec3Like, out: Vec3): Vec3 {
    out.x = Math.max(readVec3X(min), Math.min(readVec3X(max), this.x));
    out.y = Math.max(readVec3Y(min), Math.min(readVec3Y(max), this.y));
    out.z = Math.max(readVec3Z(min), Math.min(readVec3Z(max), this.z));
    return out;
  }

  clamp(min: Vec3Like, max: Vec3Like): Vec3 {
    return this.clampInto(min, max, new Vec3());
  }

  equals(b: Vec3Like, epsilon = 1e-6): boolean {
    return (
      Math.abs(this.x - readVec3X(b)) <= epsilon &&
      Math.abs(this.y - readVec3Y(b)) <= epsilon &&
      Math.abs(this.z - readVec3Z(b)) <= epsilon
    );
  }
}

export class Vec4 {
  x: number;
  y: number;
  z: number;
  w: number;

  constructor(x = 0, y = 0, z = 0, w = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }

  static zero(): Vec4 {
    return new Vec4(0, 0, 0, 0);
  }

  static one(): Vec4 {
    return new Vec4(1, 1, 1, 1);
  }

  set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }

  copy(v: Vec4): this {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    this.w = v.w;
    return this;
  }

  clone(): Vec4 {
    return new Vec4(this.x, this.y, this.z, this.w);
  }

  addInto(b: Vec4, out: Vec4): Vec4 {
    out.x = this.x + b.x;
    out.y = this.y + b.y;
    out.z = this.z + b.z;
    out.w = this.w + b.w;
    return out;
  }

  add(b: Vec4): Vec4 {
    return this.addInto(b, new Vec4());
  }

  subInto(b: Vec4, out: Vec4): Vec4 {
    out.x = this.x - b.x;
    out.y = this.y - b.y;
    out.z = this.z - b.z;
    out.w = this.w - b.w;
    return out;
  }

  sub(b: Vec4): Vec4 {
    return this.subInto(b, new Vec4());
  }

  scaleInto(s: number, out: Vec4): Vec4 {
    out.x = this.x * s;
    out.y = this.y * s;
    out.z = this.z * s;
    out.w = this.w * s;
    return out;
  }

  scale(s: number): Vec4 {
    return this.scaleInto(s, new Vec4());
  }

  dot(b: Vec4): number {
    return this.x * b.x + this.y * b.y + this.z * b.z + this.w * b.w;
  }

  lengthSq(): number {
    return this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w;
  }

  length(): number {
    return Math.hypot(this.x, this.y, this.z, this.w);
  }

  normalizeInto(out: Vec4): Vec4 {
    const len = this.length();
    if(len > 0) {
      const inv = 1 / len;
      out.x = this.x * inv;
      out.y = this.y * inv;
      out.z = this.z * inv;
      out.w = this.w * inv;
    } else {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      out.w = 0;
    }
    return out;
  }

  normalize(): Vec4 {
    return this.normalizeInto(new Vec4());
  }

  lerpInto(b: Vec4, t: number, out: Vec4): Vec4 {
    out.x = this.x + (b.x - this.x) * t;
    out.y = this.y + (b.y - this.y) * t;
    out.z = this.z + (b.z - this.z) * t;
    out.w = this.w + (b.w - this.w) * t;
    return out;
  }

  lerp(b: Vec4, t: number): Vec4 {
    return this.lerpInto(b, t, new Vec4());
  }

  minInto(b: Vec4, out: Vec4): Vec4 {
    out.x = Math.min(this.x, b.x);
    out.y = Math.min(this.y, b.y);
    out.z = Math.min(this.z, b.z);
    out.w = Math.min(this.w, b.w);
    return out;
  }

  maxInto(b: Vec4, out: Vec4): Vec4 {
    out.x = Math.max(this.x, b.x);
    out.y = Math.max(this.y, b.y);
    out.z = Math.max(this.z, b.z);
    out.w = Math.max(this.w, b.w);
    return out;
  }

  clampInto(min: Vec4, max: Vec4, out: Vec4): Vec4 {
    out.x = Math.max(min.x, Math.min(max.x, this.x));
    out.y = Math.max(min.y, Math.min(max.y, this.y));
    out.z = Math.max(min.z, Math.min(max.z, this.z));
    out.w = Math.max(min.w, Math.min(max.w, this.w));
    return out;
  }

  equals(b: Vec4, epsilon = 1e-6): boolean {
    return (
      Math.abs(this.x - b.x) <= epsilon &&
      Math.abs(this.y - b.y) <= epsilon &&
      Math.abs(this.z - b.z) <= epsilon &&
      Math.abs(this.w - b.w) <= epsilon
    );
  }
}
