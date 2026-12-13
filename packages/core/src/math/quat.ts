import { readVec3X, readVec3Y, readVec3Z, Vec3, type Vec3Like } from "./vec.ts";

export interface QuatLike {
  readonly x: number,
  readonly y: number,
  readonly z: number,
  readonly w: number
}

export class Quat {
  x: number;
  y: number;
  z: number;
  w: number;

  constructor(x = 0, y = 0, z = 0, w = 1) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }

  static identity(): Quat {
    return new Quat(0, 0, 0, 1);
  }

  static fromAxisAngleInto(axis: Vec3Like, radians: number, out: Quat): Quat {
    let ax = readVec3X(axis);
    let ay = readVec3Y(axis);
    let az = readVec3Z(axis);
    const len = Math.hypot(ax, ay, az);
    if(len === 0) {
      return out.set(0, 0, 0, 1);
    }
    ax /= len;
    ay /= len;
    az /= len;
    const half = radians * 0.5;
    const s = Math.sin(half);
    out.x = ax * s;
    out.y = ay * s;
    out.z = az * s;
    out.w = Math.cos(half);
    return out;
  }

  static fromAxisAngle(axis: Vec3Like, radians: number): Quat {
    return Quat.fromAxisAngleInto(axis, radians, new Quat());
  }

  /** Intrinsic YXZ (yaw, pitch, roll) or XYZ Euler angles in radians. Default: YXZ (standard camera/game yaw-pitch-roll). */
  static fromEulerInto(x: number, y: number, z: number, out: Quat, order: "XYZ" | "YXZ" = "YXZ"): Quat {
    const cx = Math.cos(x * 0.5);
    const sx = Math.sin(x * 0.5);
    const cy = Math.cos(y * 0.5);
    const sy = Math.sin(y * 0.5);
    const cz = Math.cos(z * 0.5);
    const sz = Math.sin(z * 0.5);

    if(order === "XYZ") {
      out.x = sx * cy * cz + cx * sy * sz;
      out.y = cx * sy * cz - sx * cy * sz;
      out.z = cx * cy * sz + sx * sy * cz;
      out.w = cx * cy * cz - sx * sy * sz;
    } else {
      out.x = sx * cy * cz + cx * sy * sz;
      out.y = cx * sy * cz - sx * cy * sz;
      out.z = cx * cy * sz - sx * sy * cz;
      out.w = cx * cy * cz + sx * sy * sz;
    }
    return out;
  }

  static fromEuler(x: number, y: number, z: number, order: "XYZ" | "YXZ" = "YXZ"): Quat {
    return Quat.fromEulerInto(x, y, z, new Quat(), order);
  }

  static fromRotationArcInto(from: Vec3Like, to: Vec3Like, out: Quat): Quat {
    const fx = readVec3X(from);
    const fy = readVec3Y(from);
    const fz = readVec3Z(from);
    const tx = readVec3X(to);
    const ty = readVec3Y(to);
    const tz = readVec3Z(to);

    const fl = Math.hypot(fx, fy, fz);
    const tl = Math.hypot(tx, ty, tz);
    if(fl === 0 || tl === 0) {
      return out.set(0, 0, 0, 1);
    }
    const ax = fx / fl;
    const ay = fy / fl;
    const az = fz / fl;
    const bx = tx / tl;
    const by = ty / tl;
    const bz = tz / tl;

    const dot = ax * bx + ay * by + az * bz;
    if(dot < -0.999999) {
      // 180 degree rotation around an orthogonal axis
      let ox = 0;
      let oy = 0;
      let oz = 0;
      if(Math.abs(ax) < 0.9) {
        // cross(from, [1, 0, 0])
        ox = 0;
        oy = az;
        oz = -ay;
      } else {
        // cross(from, [0, 1, 0])
        ox = -az;
        oy = 0;
        oz = ax;
      }
      const ol = Math.hypot(ox, oy, oz);
      return out.set(ox / ol, oy / ol, oz / ol, 0);
    }

    out.x = ay * bz - az * by;
    out.y = az * bx - ax * bz;
    out.z = ax * by - ay * bx;
    out.w = 1 + dot;
    return out.normalizeInto(out);
  }

  static fromRotationArc(from: Vec3Like, to: Vec3Like): Quat {
    return Quat.fromRotationArcInto(from, to, new Quat());
  }

  /** Right-handed look rotation aligning -Z with `forward` and +Y with `up`. */
  static lookRotationInto(forward: Vec3Like, up: Vec3Like, out: Quat): Quat {
    let zx = -readVec3X(forward);
    let zy = -readVec3Y(forward);
    let zz = -readVec3Z(forward);
    const zLen = Math.hypot(zx, zy, zz);
    if(zLen === 0) {
      return out.set(0, 0, 0, 1);
    }
    zx /= zLen;
    zy /= zLen;
    zz /= zLen;

    let ux = readVec3X(up);
    let uy = readVec3Y(up);
    let uz = readVec3Z(up);
    const uLen = Math.hypot(ux, uy, uz);
    if(uLen > 0) {
      ux /= uLen;
      uy /= uLen;
      uz /= uLen;
    }
    if(uLen === 0 || Math.abs(ux * zx + uy * zy + uz * zz) > 0.9999) {
      if(Math.abs(zy) < 0.9) {
        ux = 0;
        uy = 1;
        uz = 0;
      } else {
        ux = 0;
        uy = 0;
        uz = 1;
      }
    }

    // x = normalize(cross(up, z))
    let xx = uy * zz - uz * zy;
    let xy = uz * zx - ux * zz;
    let xz = ux * zy - uy * zx;
    const xLen = Math.hypot(xx, xy, xz);
    xx /= xLen;
    xy /= xLen;
    xz /= xLen;

    // y = cross(z, x)
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    // Convert 3x3 rotation matrix [x, y, z] columns to quaternion
    const trace = xx + yy + zz;
    if(trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1);
      out.w = 0.25 / s;
      out.x = (yz - zy) * s;
      out.y = (zx - xz) * s;
      out.z = (xy - yx) * s;
    } else if(xx > yy && xx > zz) {
      const s = 2 * Math.sqrt(1 + xx - yy - zz);
      out.w = (yz - zy) / s;
      out.x = 0.25 * s;
      out.y = (yx + xy) / s;
      out.z = (zx + xz) / s;
    } else if(yy > zz) {
      const s = 2 * Math.sqrt(1 + yy - xx - zz);
      out.w = (zx - xz) / s;
      out.x = (yx + xy) / s;
      out.y = 0.25 * s;
      out.z = (zy + yz) / s;
    } else {
      const s = 2 * Math.sqrt(1 + zz - xx - yy);
      out.w = (xy - yx) / s;
      out.x = (zx + xz) / s;
      out.y = (zy + yz) / s;
      out.z = 0.25 * s;
    }
    return out.normalizeInto(out);
  }

  static lookRotation(forward: Vec3Like, up: Vec3Like = [0, 1, 0]): Quat {
    return Quat.lookRotationInto(forward, up, new Quat());
  }

  set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }

  copy(q: QuatLike): this {
    this.x = q.x;
    this.y = q.y;
    this.z = q.z;
    this.w = q.w;
    return this;
  }

  clone(): Quat {
    return new Quat(this.x, this.y, this.z, this.w);
  }

  lengthSq(): number {
    return this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w;
  }

  length(): number {
    return Math.hypot(this.x, this.y, this.z, this.w);
  }

  normalizeInto(out: Quat): Quat {
    const len = this.length();
    if(len > 0) {
      const inv = 1 / len;
      out.x = this.x * inv;
      out.y = this.y * inv;
      out.z = this.z * inv;
      out.w = this.w * inv;
    } else {
      out.set(0, 0, 0, 1);
    }
    return out;
  }

  normalize(): Quat {
    return this.normalizeInto(new Quat());
  }

  multiplyInto(b: QuatLike, out: Quat): Quat {
    const ax = this.x;
    const ay = this.y;
    const az = this.z;
    const aw = this.w;
    const bx = b.x;
    const by = b.y;
    const bz = b.z;
    const bw = b.w;

    out.x = aw * bx + ax * bw + ay * bz - az * by;
    out.y = aw * by - ax * bz + ay * bw + az * bx;
    out.z = aw * bz + ax * by - ay * bx + az * bw;
    out.w = aw * bw - ax * bx - ay * by - az * bz;
    return out;
  }

  multiply(b: QuatLike): Quat {
    return this.multiplyInto(b, new Quat());
  }

  conjugateInto(out: Quat): Quat {
    out.x = -this.x;
    out.y = -this.y;
    out.z = -this.z;
    out.w = this.w;
    return out;
  }

  invertInto(out: Quat): Quat {
    const dot = this.lengthSq();
    if(dot === 0) {
      return out.set(0, 0, 0, 1);
    }
    const inv = 1 / dot;
    out.x = -this.x * inv;
    out.y = -this.y * inv;
    out.z = -this.z * inv;
    out.w = this.w * inv;
    return out;
  }

  invert(): Quat {
    return this.invertInto(new Quat());
  }

  slerpInto(b: QuatLike, t: number, out: Quat): Quat {
    const ax = this.x;
    const ay = this.y;
    const az = this.z;
    const aw = this.w;
    let bx = b.x;
    let by = b.y;
    let bz = b.z;
    let bw = b.w;

    let cosom = ax * bx + ay * by + az * bz + aw * bw;
    if(cosom < 0) {
      cosom = -cosom;
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }

    let scale0: number;
    let scale1: number;
    if(1 - cosom > 1e-6) {
      const omega = Math.acos(Math.min(1, cosom));
      const sinom = Math.sin(omega);
      scale0 = Math.sin((1 - t) * omega) / sinom;
      scale1 = Math.sin(t * omega) / sinom;
    } else {
      scale0 = 1 - t;
      scale1 = t;
    }

    out.x = scale0 * ax + scale1 * bx;
    out.y = scale0 * ay + scale1 * by;
    out.z = scale0 * az + scale1 * bz;
    out.w = scale0 * aw + scale1 * bw;
    return out.normalizeInto(out);
  }

  slerp(b: QuatLike, t: number): Quat {
    return this.slerpInto(b, t, new Quat());
  }

  rotateVec3Into(v: Vec3Like, out: Vec3): Vec3 {
    const vx = readVec3X(v);
    const vy = readVec3Y(v);
    const vz = readVec3Z(v);
    const qx = this.x;
    const qy = this.y;
    const qz = this.z;
    const qw = this.w;

    // t = 2 * cross(q.xyz, v)
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);

    // out = v + qw * t + cross(q.xyz, t)
    out.x = vx + qw * tx + (qy * tz - qz * ty);
    out.y = vy + qw * ty + (qz * tx - qx * tz);
    out.z = vz + qw * tz + (qx * ty - qy * tx);
    return out;
  }

  rotateVec3(v: Vec3Like): Vec3 {
    return this.rotateVec3Into(v, new Vec3());
  }

  equals(b: QuatLike, epsilon = 1e-6): boolean {
    const direct =
      Math.abs(this.x - b.x) <= epsilon &&
      Math.abs(this.y - b.y) <= epsilon &&
      Math.abs(this.z - b.z) <= epsilon &&
      Math.abs(this.w - b.w) <= epsilon;
    if(direct) return true;
    return (
      Math.abs(this.x + b.x) <= epsilon &&
      Math.abs(this.y + b.y) <= epsilon &&
      Math.abs(this.z + b.z) <= epsilon &&
      Math.abs(this.w + b.w) <= epsilon
    );
  }
}
