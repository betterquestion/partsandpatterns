import { describe, expect, it } from "bun:test";
import { Aabb3D, BoundingSphere, Color, Frustum, Mat4, Quat, Ray, Vec2, Vec3, Vec4 } from "../src/math/index.ts";

describe("partsandpatterns/math", () => {
  it("intersects finite rays, parallel faces and inside origins against a box", () => {
    const box = new Aabb3D([-1, -1, -1], [1, 1, 1]);
    const ray = new Ray([1, 0, 5], [0, 0, -2]);
    expect(ray.intersectAabb(box)).toBe(4);
    expect(box.intersectsRay(ray, 4)).toBe(true);
    expect(box.intersectsRay(ray, 3.99)).toBe(false);
    expect(new Ray().intersectAabb(box)).toBe(0);
    expect(new Ray([2, 0, 0], [0, 1, 0]).intersectAabb(box)).toBeNull();
    expect(new Ray([2, 0, 0], [1, 0, 0]).intersectAabb(box)).toBeNull();
    expect(new Ray([0, 0, 0], [0, 0, 0]).intersectAabb(box)).toBeNull();
    expect(ray.intersectAabb(box, NaN)).toBeNull();
  });

  it("preserves perpendicular normals through rotation and mirrored nonuniform scaling", () => {
    const model = Mat4.fromTRS([7, 8, 9], Quat.fromAxisAngle([0, 0, 1], 0.7), [-2, 4, 1]);
    const tangent = model.transformVector([1, 1, 0]);
    const normal = model.normalMatrix()!;
    expect(normal.transformVector([1, -1, 0]).dot(tangent)).toBeCloseTo(0, 5);
    expect(normal.transformPoint([0, 0, 0]).length()).toBe(0);
    expect(model.normalMatrixInto(model)?.data).toEqual(normal.data);
    expect(Mat4.fromTRS([0, 0, 0], new Quat(), [1, 0, 1]).normalMatrix()).toBeNull();
  });

  it("supports Vec2/Vec3/Vec4 arithmetic and zero-alloc Into methods", () => {
    const a = new Vec3(1, 2, 3);
    const b = new Vec3(4, 5, 6);
    const out = new Vec3();

    expect(a.addInto(b, out)).toBe(out);
    expect(out.equals([5, 7, 9])).toBe(true);

    expect(a.dot(b)).toBe(32);
    expect(new Vec3(1, 0, 0).cross([0, 1, 0]).equals([0, 0, 1])).toBe(true);
    expect(new Vec3(3, 4, 0).normalize().equals([0.6, 0.8, 0])).toBe(true);
    expect(new Vec2(1, -1).reflect([0, 1]).equals([1, 1])).toBe(true);
    expect(new Vec4(1, 2, 3, 4).scale(2).equals(new Vec4(2, 4, 6, 8))).toBe(true);
  });

  it("supports Quat rotations, slerp, lookRotation, and inversion", () => {
    const q = Quat.fromAxisAngle([0, 1, 0], Math.PI * 0.5);
    const rotated = q.rotateVec3([0, 0, -1]);
    expect(rotated.equals([-1, 0, 0], 1e-5)).toBe(true);

    const inv = q.invert();
    expect(inv.rotateVec3(rotated).equals([0, 0, -1], 1e-5)).toBe(true);

    const half = Quat.identity().slerp(q, 0.5);
    const halfRot = half.rotateVec3([0, 0, -1]);
    expect(halfRot.equals([-Math.SQRT1_2, 0, -Math.SQRT1_2], 1e-5)).toBe(true);

    const look = Quat.lookRotation([1, 0, 0], [0, 1, 0]);
    expect(look.rotateVec3([0, 0, -1]).equals([1, 0, 0], 1e-5)).toBe(true);
  });

  it("supports Mat4 TRS composition, decomposition, inversion, and projections", () => {
    const pos = new Vec3(3, -4, 5);
    const rot = Quat.fromAxisAngle([0, 1, 0], Math.PI / 3);
    const scale = new Vec3(2, 3, 4);

    const m = Mat4.fromTRS(pos, rot, scale);
    const inv = m.invert();
    expect(inv).not.toBeNull();

    const p = new Vec3(1, 2, 3);
    const worldP = m.transformPoint(p);
    const backP = inv!.transformPoint(worldP);
    expect(backP.equals(p, 1e-4)).toBe(true);

    const dec = m.decompose();
    expect(dec.position.equals(pos, 1e-4)).toBe(true);
    expect(dec.rotation.equals(rot, 1e-4)).toBe(true);
    expect(dec.scale.equals(scale, 1e-4)).toBe(true);
  });

  it("supports Color conversions", () => {
    const hex = Color.hex(0x3b82f6);
    const srgb = hex.toSrgb();
    expect(Math.round(srgb.r * 255)).toBe(0x3b);
    expect(Math.round(srgb.g * 255)).toBe(0x82);
    expect(Math.round(srgb.b * 255)).toBe(0xf6);

    const red = Color.hsl(0, 1, 0.5);
    expect(red.toSrgb().r).toBeCloseTo(1, 4);
    expect(red.toSrgb().g).toBeCloseTo(0, 4);
    expect(red.toSrgb().b).toBeCloseTo(0, 4);
  });

  it("supports Frustum extraction and intersection tests", () => {
    const proj = Mat4.perspective(Math.PI / 2, 1, 0.1, 100);
    const view = Mat4.lookAt([0, 0, 5], [0, 0, 0], [0, 1, 0]);
    const vp = proj.multiply(view);
    const frustum = Frustum.fromViewProjection(vp);

    expect(frustum.containsPoint([0, 0, 0])).toBe(true);
    expect(frustum.containsPoint([0, 0, 10])).toBe(false);
    expect(frustum.intersectsSphere(new BoundingSphere([0, 0, 0], 1))).toBe(true);
    expect(frustum.intersectsAabb(new Aabb3D([-1, -1, -1], [1, 1, 1]))).toBe(true);
    expect(frustum.intersectsAabb(new Aabb3D([50, 50, 50], [51, 51, 51]))).toBe(false);

    const ray = new Ray([0, 0, 0], [0, 0, -2]);
    expect(ray.at(3).equals([0, 0, -3], 1e-5)).toBe(true);
  });

  it("handles degenerate lookAt and lookRotation when forward is parallel or anti-parallel to up", () => {
    const cases: Array<{ eye: [number, number, number], target: [number, number, number], up: [number, number, number] }> = [
      { eye: [3, 4, 5], target: [3, 14, 5], up: [0, 1, 0] }, // straight +Y (parallel to up)
      { eye: [3, 14, 5], target: [3, 4, 5], up: [0, 1, 0] }, // straight -Y (anti-parallel to up)
      { eye: [1, 2, 3], target: [1 + 1e-6, 12, 3], up: [0, 1, 0] }, // nearly parallel
      { eye: [-2, 5, 7], target: [-2, 5, 17], up: [0, 0, 1] }, // parallel along +Z
      { eye: [4, -3, 2], target: [4, -3, -8], up: [0, 0, 0] } // zero up vector
    ];

    for(const { eye, target, up } of cases) {
      const forward = new Vec3(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]);
      const dist = forward.length();
      const expectedForward = forward.normalize();

      const view = Mat4.lookAt(eye, target, up);
      for(let i = 0; i < 16; i++) {
        expect(Number.isFinite(view.data[i]!)).toBe(true);
      }

      // Eye maps to origin in view space (translation preserved), target maps to (0, 0, -dist)
      expect(view.transformPoint(eye).equals([0, 0, 0], 1e-4)).toBe(true);
      expect(view.transformPoint(target).equals([0, 0, -dist], 1e-4)).toBe(true);

      // Upper-left 3x3 is orthonormal and right-handed (det = +1)
      const d = view.data;
      const r0 = new Vec3(d[0]!, d[4]!, d[8]!);
      const r1 = new Vec3(d[1]!, d[5]!, d[9]!);
      const r2 = new Vec3(d[2]!, d[6]!, d[10]!);
      expect(r0.length()).toBeCloseTo(1, 5);
      expect(r1.length()).toBeCloseTo(1, 5);
      expect(r2.length()).toBeCloseTo(1, 5);
      expect(r0.dot(r1)).toBeCloseTo(0, 5);
      expect(r0.dot(r2)).toBeCloseTo(0, 5);
      expect(r1.dot(r2)).toBeCloseTo(0, 5);
      expect(r0.cross(r1).dot(r2)).toBeCloseTo(1, 5);

      // Quat.lookRotation aligns -Z with normalized forward and produces a unit quaternion
      const q = Quat.lookRotation(forward, up);
      expect(Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w)).toBe(true);
      expect(q.length()).toBeCloseTo(1, 5);
      expect(q.rotateVec3([0, 0, -1]).equals(expectedForward, 1e-4)).toBe(true);

      const qx = q.rotateVec3([1, 0, 0]);
      const qy = q.rotateVec3([0, 1, 0]);
      const qz = q.rotateVec3([0, 0, 1]);
      expect(qx.cross(qy).dot(qz)).toBeCloseTo(1, 5);
    }
  });
});
