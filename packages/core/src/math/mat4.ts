import { Quat, type QuatLike } from "./quat.ts";
import { readVec3X, readVec3Y, readVec3Z, Vec3, type Vec3Like } from "./vec.ts";

export interface DecomposedTRS {
  position: Vec3,
  rotation: Quat,
  scale: Vec3
}

/** Column-major 4x4 matrix backed by a 16-element Float32Array. */
export class Mat4 {
  readonly data: Float32Array;

  constructor(data?: Float32Array) {
    if(data) {
      if(data.length < 16) {
        throw new Error(`Mat4 requires at least 16 floats, received ${data.length}`);
      }
      this.data = data;
    } else {
      this.data = new Float32Array(16);
      this.data[0] = 1;
      this.data[5] = 1;
      this.data[10] = 1;
      this.data[15] = 1;
    }
  }

  static identity(): Mat4 {
    return new Mat4();
  }

  static fromTRSInto(position: Vec3Like, rotation: QuatLike, scale: Vec3Like, out: Mat4): Mat4 {
    const d = out.data;
    const x = rotation.x;
    const y = rotation.y;
    const z = rotation.z;
    const w = rotation.w;

    const x2 = x + x;
    const y2 = y + y;
    const z2 = z + z;
    const xx = x * x2;
    const xy = x * y2;
    const xz = x * z2;
    const yy = y * y2;
    const yz = y * z2;
    const zz = z * z2;
    const wx = w * x2;
    const wy = w * y2;
    const wz = w * z2;

    const sx = readVec3X(scale);
    const sy = readVec3Y(scale);
    const sz = readVec3Z(scale);

    d[0] = (1 - (yy + zz)) * sx;
    d[1] = (xy + wz) * sx;
    d[2] = (xz - wy) * sx;
    d[3] = 0;

    d[4] = (xy - wz) * sy;
    d[5] = (1 - (xx + zz)) * sy;
    d[6] = (yz + wx) * sy;
    d[7] = 0;

    d[8] = (xz + wy) * sz;
    d[9] = (yz - wx) * sz;
    d[10] = (1 - (xx + yy)) * sz;
    d[11] = 0;

    d[12] = readVec3X(position);
    d[13] = readVec3Y(position);
    d[14] = readVec3Z(position);
    d[15] = 1;
    return out;
  }

  static fromTRS(position: Vec3Like, rotation: QuatLike, scale: Vec3Like): Mat4 {
    return Mat4.fromTRSInto(position, rotation, scale, new Mat4());
  }

  /** Right-handed perspective projection with Z mapped to [0, 1] (Vulkan/Metal/D3D12/SDL_GPU convention). */
  static perspectiveInto(fovY: number, aspect: number, near: number, far: number, out: Mat4): Mat4 {
    const f = 1 / Math.tan(fovY * 0.5);
    const nf = 1 / (near - far);
    const d = out.data;
    d.fill(0);
    d[0] = f / aspect;
    d[5] = f;
    d[10] = far * nf;
    d[11] = -1;
    d[14] = far * near * nf;
    return out;
  }

  static perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
    return Mat4.perspectiveInto(fovY, aspect, near, far, new Mat4());
  }

  /** Right-handed orthographic projection with Z mapped to [0, 1]. */
  static orthographicInto(
    left: number,
    right: number,
    bottom: number,
    top: number,
    near: number,
    far: number,
    out: Mat4
  ): Mat4 {
    const lr = 1 / (left - right);
    const bt = 1 / (bottom - top);
    const nf = 1 / (near - far);
    const d = out.data;
    d.fill(0);
    d[0] = -2 * lr;
    d[5] = -2 * bt;
    d[10] = nf;
    d[12] = (left + right) * lr;
    d[13] = (top + bottom) * bt;
    d[14] = near * nf;
    d[15] = 1;
    return out;
  }

  static orthographic(
    left: number,
    right: number,
    bottom: number,
    top: number,
    near: number,
    far: number
  ): Mat4 {
    return Mat4.orthographicInto(left, right, bottom, top, near, far, new Mat4());
  }

  static lookAtInto(eye: Vec3Like, target: Vec3Like, up: Vec3Like, out: Mat4): Mat4 {
    const ex = readVec3X(eye);
    const ey = readVec3Y(eye);
    const ez = readVec3Z(eye);
    const tx = readVec3X(target);
    const ty = readVec3Y(target);
    const tz = readVec3Z(target);
    let ux = readVec3X(up);
    let uy = readVec3Y(up);
    let uz = readVec3Z(up);

    let zx = ex - tx;
    let zy = ey - ty;
    let zz = ez - tz;
    const zLen = Math.hypot(zx, zy, zz);
    if(zLen === 0) {
      return out.setIdentity();
    }
    zx /= zLen;
    zy /= zLen;
    zz /= zLen;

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

    let xx = uy * zz - uz * zy;
    let xy = uz * zx - ux * zz;
    let xz = ux * zy - uy * zx;
    const xLen = Math.hypot(xx, xy, xz);
    xx /= xLen;
    xy /= xLen;
    xz /= xLen;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    const d = out.data;
    d[0] = xx;
    d[1] = yx;
    d[2] = zx;
    d[3] = 0;

    d[4] = xy;
    d[5] = yy;
    d[6] = zy;
    d[7] = 0;

    d[8] = xz;
    d[9] = yz;
    d[10] = zz;
    d[11] = 0;

    d[12] = -(xx * ex + xy * ey + xz * ez);
    d[13] = -(yx * ex + yy * ey + yz * ez);
    d[14] = -(zx * ex + zy * ey + zz * ez);
    d[15] = 1;
    return out;
  }

  static lookAt(eye: Vec3Like, target: Vec3Like, up: Vec3Like = [0, 1, 0]): Mat4 {
    return Mat4.lookAtInto(eye, target, up, new Mat4());
  }

  setIdentity(): this {
    const d = this.data;
    d.fill(0);
    d[0] = 1;
    d[5] = 1;
    d[10] = 1;
    d[15] = 1;
    return this;
  }

  copy(other: Mat4): this {
    this.data.set(other.data);
    return this;
  }

  clone(): Mat4 {
    return new Mat4(new Float32Array(this.data));
  }

  multiplyInto(b: Mat4, out: Mat4): Mat4 {
    const a = this.data;
    const bd = b.data;
    const o = out.data;

    const a00 = a[0]!, a01 = a[1]!, a02 = a[2]!, a03 = a[3]!;
    const a10 = a[4]!, a11 = a[5]!, a12 = a[6]!, a13 = a[7]!;
    const a20 = a[8]!, a21 = a[9]!, a22 = a[10]!, a23 = a[11]!;
    const a30 = a[12]!, a31 = a[13]!, a32 = a[14]!, a33 = a[15]!;

    let b0 = bd[0]!, b1 = bd[1]!, b2 = bd[2]!, b3 = bd[3]!;
    o[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    o[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    o[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    o[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = bd[4]!; b1 = bd[5]!; b2 = bd[6]!; b3 = bd[7]!;
    o[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    o[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    o[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    o[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = bd[8]!; b1 = bd[9]!; b2 = bd[10]!; b3 = bd[11]!;
    o[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    o[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    o[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    o[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = bd[12]!; b1 = bd[13]!; b2 = bd[14]!; b3 = bd[15]!;
    o[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    o[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    o[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    o[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    return out;
  }

  multiply(b: Mat4): Mat4 {
    return this.multiplyInto(b, new Mat4());
  }

  invertInto(out: Mat4): Mat4 | null {
    const a = this.data;
    const a00 = a[0]!, a01 = a[1]!, a02 = a[2]!, a03 = a[3]!;
    const a10 = a[4]!, a11 = a[5]!, a12 = a[6]!, a13 = a[7]!;
    const a20 = a[8]!, a21 = a[9]!, a22 = a[10]!, a23 = a[11]!;
    const a30 = a[12]!, a31 = a[13]!, a32 = a[14]!, a33 = a[15]!;

    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;

    const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if(Math.abs(det) < 1e-12) {
      return null;
    }
    const invDet = 1 / det;
    const o = out.data;

    o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * invDet;
    o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * invDet;
    o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * invDet;
    o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * invDet;
    o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * invDet;
    o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * invDet;
    o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * invDet;
    o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * invDet;
    o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * invDet;
    o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * invDet;
    o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * invDet;
    o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * invDet;
    o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * invDet;
    o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * invDet;
    o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * invDet;
    o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * invDet;
    return out;
  }

  /** Inverse transpose of an affine transform's linear part, or null if singular. */
  normalMatrixInto(out: Mat4) {
    if(!this.invertInto(out)) return null;
    const m = out.data;
    for(let column = 0; column < 3; column++) {
      for(let row = 0; row < column; row++) {
        const a = column * 4 + row;
        const b = row * 4 + column;
        const tmp = m[a]!;
        m[a] = m[b]!;
        m[b] = tmp;
      }
    }
    m[3] = m[7] = m[11] = m[12] = m[13] = m[14] = 0;
    m[15] = 1;
    return out;
  }

  normalMatrix() {
    return this.normalMatrixInto(new Mat4());
  }

  invert(): Mat4 | null {
    return this.invertInto(new Mat4());
  }

  decomposeInto(outPos: Vec3, outRot: Quat, outScale: Vec3): DecomposedTRS {
    const d = this.data;
    outPos.set(d[12]!, d[13]!, d[14]!);

    let sx = Math.hypot(d[0]!, d[1]!, d[2]!);
    const sy = Math.hypot(d[4]!, d[5]!, d[6]!);
    const sz = Math.hypot(d[8]!, d[9]!, d[10]!);

    // Check handedness via determinant of upper-left 3x3
    const det =
      d[0]! * (d[5]! * d[10]! - d[6]! * d[9]!) -
      d[4]! * (d[1]! * d[10]! - d[2]! * d[9]!) +
      d[8]! * (d[1]! * d[6]! - d[2]! * d[5]!);
    if(det < 0) {
      sx = -sx;
    }

    outScale.set(sx, sy, sz);

    const invSx = sx !== 0 ? 1 / sx : 0;
    const invSy = sy !== 0 ? 1 / sy : 0;
    const invSz = sz !== 0 ? 1 / sz : 0;

    const m00 = d[0]! * invSx, m01 = d[1]! * invSx, m02 = d[2]! * invSx;
    const m10 = d[4]! * invSy, m11 = d[5]! * invSy, m12 = d[6]! * invSy;
    const m20 = d[8]! * invSz, m21 = d[9]! * invSz, m22 = d[10]! * invSz;

    const trace = m00 + m11 + m22;
    if(trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1);
      outRot.w = 0.25 / s;
      outRot.x = (m12 - m21) * s;
      outRot.y = (m20 - m02) * s;
      outRot.z = (m01 - m10) * s;
    } else if(m00 > m11 && m00 > m22) {
      const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
      outRot.w = (m12 - m21) / s;
      outRot.x = 0.25 * s;
      outRot.y = (m10 + m01) / s;
      outRot.z = (m20 + m02) / s;
    } else if(m11 > m22) {
      const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
      outRot.w = (m20 - m02) / s;
      outRot.x = (m10 + m01) / s;
      outRot.y = 0.25 * s;
      outRot.z = (m21 + m12) / s;
    } else {
      const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
      outRot.w = (m01 - m10) / s;
      outRot.x = (m20 + m02) / s;
      outRot.y = (m21 + m12) / s;
      outRot.z = 0.25 * s;
    }
    outRot.normalizeInto(outRot);
    return { position: outPos, rotation: outRot, scale: outScale };
  }

  decompose(): DecomposedTRS {
    return this.decomposeInto(new Vec3(), new Quat(), new Vec3());
  }

  transformPointInto(v: Vec3Like, out: Vec3): Vec3 {
    const d = this.data;
    const x = readVec3X(v);
    const y = readVec3Y(v);
    const z = readVec3Z(v);
    const w = d[3]! * x + d[7]! * y + d[11]! * z + d[15]!;
    const invW = w !== 0 ? 1 / w : 1;
    out.x = (d[0]! * x + d[4]! * y + d[8]! * z + d[12]!) * invW;
    out.y = (d[1]! * x + d[5]! * y + d[9]! * z + d[13]!) * invW;
    out.z = (d[2]! * x + d[6]! * y + d[10]! * z + d[14]!) * invW;
    return out;
  }

  transformPoint(v: Vec3Like): Vec3 {
    return this.transformPointInto(v, new Vec3());
  }

  transformVectorInto(v: Vec3Like, out: Vec3): Vec3 {
    const d = this.data;
    const x = readVec3X(v);
    const y = readVec3Y(v);
    const z = readVec3Z(v);
    out.x = d[0]! * x + d[4]! * y + d[8]! * z;
    out.y = d[1]! * x + d[5]! * y + d[9]! * z;
    out.z = d[2]! * x + d[6]! * y + d[10]! * z;
    return out;
  }

  transformVector(v: Vec3Like): Vec3 {
    return this.transformVectorInto(v, new Vec3());
  }
}
