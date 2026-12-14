import { Mat4, Vec3 } from "../math/index.ts";
import type { ExtractedCamera, ExtractedPointLight, ExtractedSpotLight } from "./gpu.ts";

const axes = [
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 1, 0),
  new Vec3(0, -1, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1)
];

export function cascadeSplits(camera: ExtractedCamera) {
  const near = Math.max(0.001, camera.near ?? 0.1);
  const far = Math.max(near + 0.001, Math.min(camera.far ?? 1000, camera.shadowDistance ?? 120));
  return [1 / 3, 2 / 3, 1].map(t => {
    const linear = near + (far - near) * t;
    if(camera.orthoScale !== undefined) return linear;
    return 0.2 * linear + 0.8 * near * (far / near) ** t;
  });
}

export function localShadowViews(light: ExtractedPointLight | ExtractedSpotLight) {
  const spot = "direction" in light;
  const fov = spot ? Math.max(0.002, Math.min(Math.PI - 0.002, light.outerAngle * 2)) : Math.PI / 2;
  const projection = Mat4.perspective(fov, 1, Math.min(light.range / 10, 0.1), light.range);
  return (spot ? [light.direction] : axes).map(axis => projection.multiply(
    Mat4.lookAt(light.position, light.position.add(axis), Math.abs(axis.y) > 0.98 ? [0, 0, 1] : [0, 1, 0])
  ));
}
