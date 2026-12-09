import { describe, expect, it } from "bun:test";
import { Aabb3D, BoundingSphere, Color, Frustum, Mat4, Quat, Ray, Vec2, Vec3, Vec4 } from "../src/math/index.ts";

describe("partsandpatterns/math", () => {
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
});
