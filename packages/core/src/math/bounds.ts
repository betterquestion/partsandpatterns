import type { Mat4 } from "./mat4.ts";
import { readVec2X, readVec2Y, readVec3X, readVec3Y, readVec3Z, Vec2, Vec3, type Vec2Like, type Vec3Like } from "./vec.ts";

export class Rect {
  x: number;
  y: number;
  width: number;
  height: number;

  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
  }

  containsPoint(p: Vec2Like): boolean {
    const px = readVec2X(p);
    const py = readVec2Y(p);
    return px >= this.x && px <= this.x + this.width && py >= this.y && py <= this.y + this.height;
  }

  intersects(other: Rect): boolean {
    return (
      this.x <= other.x + other.width &&
      this.x + this.width >= other.x &&
      this.y <= other.y + other.height &&
      this.y + this.height >= other.y
    );
  }
}

const axes = ["x", "y", "z"] as const;

export class Ray {
  readonly origin: Vec3;
  readonly direction: Vec3;

  constructor(origin: Vec3Like = [0, 0, 0], direction: Vec3Like = [0, 0, -1]) {
    this.origin = Vec3.from(origin);
    this.direction = Vec3.from(direction).normalize();
  }

  /** Nearest forward distance, zero inside the box, or null for a miss or invalid ray. */
  intersectAabb(box: Aabb3D, maxDistance = Infinity): number | null {
    if(!(maxDistance >= 0) || this.direction.length() === 0) return null;
    let near = 0;
    let far = maxDistance;
    for(const axis of axes) {
      const origin = this.origin[axis];
      const direction = this.direction[axis];
      const min = box.min[axis];
      const max = box.max[axis];
      if(!Number.isFinite(origin) || !Number.isFinite(direction) || !(min <= max)) return null;
      if(direction === 0) {
        if(origin < min || origin > max) return null;
        continue;
      }
      const a = (min - origin) / direction;
      const b = (max - origin) / direction;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
      if(near > far) return null;
    }
    return near;
  }

  atInto(t: number, out: Vec3): Vec3 {
    out.x = this.origin.x + this.direction.x * t;
    out.y = this.origin.y + this.direction.y * t;
    out.z = this.origin.z + this.direction.z * t;
    return out;
  }

  at(t: number): Vec3 {
    return this.atInto(t, new Vec3());
  }
}

export class Plane {
  readonly normal: Vec3;
  distance: number;

  constructor(normal: Vec3Like = [0, 1, 0], distance = 0) {
    this.normal = Vec3.from(normal);
    this.distance = distance;
  }

  normalize(): this {
    const len = this.normal.length();
    if(len > 0) {
      const inv = 1 / len;
      this.normal.scaleInto(inv, this.normal);
      this.distance *= inv;
    }
    return this;
  }

  signedDistance(p: Vec3Like): number {
    return this.normal.dot(p) + this.distance;
  }
}

export class Aabb2D {
  readonly min: Vec2;
  readonly max: Vec2;

  constructor(min: Vec2Like = [0, 0], max: Vec2Like = [0, 0]) {
    this.min = Vec2.from(min);
    this.max = Vec2.from(max);
  }

  containsPoint(p: Vec2Like): boolean {
    const px = readVec2X(p);
    const py = readVec2Y(p);
    return px >= this.min.x && px <= this.max.x && py >= this.min.y && py <= this.max.y;
  }

  intersects(other: Aabb2D): boolean {
    return (
      this.min.x <= other.max.x &&
      this.max.x >= other.min.x &&
      this.min.y <= other.max.y &&
      this.max.y >= other.min.y
    );
  }
}

export class Aabb3D {
  readonly min: Vec3;
  readonly max: Vec3;

  constructor(min: Vec3Like = [0, 0, 0], max: Vec3Like = [0, 0, 0]) {
    this.min = Vec3.from(min);
    this.max = Vec3.from(max);
  }

  containsPoint(p: Vec3Like): boolean {
    const px = readVec3X(p);
    const py = readVec3Y(p);
    const pz = readVec3Z(p);
    return (
      px >= this.min.x && px <= this.max.x &&
      py >= this.min.y && py <= this.max.y &&
      pz >= this.min.z && pz <= this.max.z
    );
  }

  intersectsRay(ray: Ray, maxDistance = Infinity) {
    return ray.intersectAabb(this, maxDistance) !== null;
  }

  intersects(other: Aabb3D): boolean {
    return (
      this.min.x <= other.max.x && this.max.x >= other.min.x &&
      this.min.y <= other.max.y && this.max.y >= other.min.y &&
      this.min.z <= other.max.z && this.max.z >= other.min.z
    );
  }
}

export class BoundingSphere {
  readonly center: Vec3;
  radius: number;

  constructor(center: Vec3Like = [0, 0, 0], radius = 0) {
    this.center = Vec3.from(center);
    this.radius = radius;
  }

  containsPoint(p: Vec3Like): boolean {
    return this.center.distanceSq(p) <= this.radius * this.radius;
  }

  intersects(other: BoundingSphere): boolean {
    const sum = this.radius + other.radius;
    return this.center.distanceSq(other.center) <= sum * sum;
  }
}

/** Six-plane view frustum extracted from a column-major view-projection matrix (Z in [0, 1]). */
export class Frustum {
  readonly planes: readonly [Plane, Plane, Plane, Plane, Plane, Plane];

  constructor(planes?: readonly [Plane, Plane, Plane, Plane, Plane, Plane]) {
    this.planes = planes ?? [
      new Plane(),
      new Plane(),
      new Plane(),
      new Plane(),
      new Plane(),
      new Plane()
    ];
  }

  static fromViewProjectionInto(vp: Mat4, out: Frustum): Frustum {
    const m = vp.data;
    const [left, right, bottom, top, near, far] = out.planes;

    // Left: row3 + row0
    left.normal.set(m[3]! + m[0]!, m[7]! + m[4]!, m[11]! + m[8]!);
    left.distance = m[15]! + m[12]!;
    left.normalize();

    // Right: row3 - row0
    right.normal.set(m[3]! - m[0]!, m[7]! - m[4]!, m[11]! - m[8]!);
    right.distance = m[15]! - m[12]!;
    right.normalize();

    // Bottom: row3 + row1
    bottom.normal.set(m[3]! + m[1]!, m[7]! + m[5]!, m[11]! + m[9]!);
    bottom.distance = m[15]! + m[13]!;
    bottom.normalize();

    // Top: row3 - row1
    top.normal.set(m[3]! - m[1]!, m[7]! - m[5]!, m[11]! - m[9]!);
    top.distance = m[15]! - m[13]!;
    top.normalize();

    // Near (Z >= 0): row2
    near.normal.set(m[2]!, m[6]!, m[10]!);
    near.distance = m[14]!;
    near.normalize();

    // Far (Z <= W): row3 - row2
    far.normal.set(m[3]! - m[2]!, m[7]! - m[6]!, m[11]! - m[10]!);
    far.distance = m[15]! - m[14]!;
    far.normalize();

    return out;
  }

  static fromViewProjection(vp: Mat4): Frustum {
    return Frustum.fromViewProjectionInto(vp, new Frustum());
  }

  containsPoint(p: Vec3Like): boolean {
    for(const plane of this.planes) {
      if(plane.signedDistance(p) < 0) return false;
    }
    return true;
  }

  intersectsSphere(sphere: BoundingSphere): boolean {
    return this.intersectsSphereXYZ(sphere.center.x, sphere.center.y, sphere.center.z, sphere.radius);
  }

  intersectsSphereXYZ(x: number, y: number, z: number, radius: number): boolean {
    const planes = this.planes;
    for(let i = 0; i < 6; i++) {
      const p = planes[i]!;
      const n = p.normal;
      if(n.x * x + n.y * y + n.z * z + p.distance < -radius) return false;
    }
    return true;
  }

  intersectsAabb(aabb: Aabb3D): boolean {
    for(const plane of this.planes) {
      const px = plane.normal.x >= 0 ? aabb.max.x : aabb.min.x;
      const py = plane.normal.y >= 0 ? aabb.max.y : aabb.min.y;
      const pz = plane.normal.z >= 0 ? aabb.max.z : aabb.min.z;
      if(plane.normal.x * px + plane.normal.y * py + plane.normal.z * pz + plane.distance < 0) {
        return false;
      }
    }
    return true;
  }
}
