import type { MeshData } from "./mesh.ts";

/** Two vec4 records per vertex, uploaded once with the bind mesh. */
export function packInfluences(mesh: MeshData) {
  const { joints, weights, vertexCount } = mesh;
  if(!joints && !weights) return undefined;
  if(!joints || !weights || joints.length !== vertexCount * 4 || weights.length !== joints.length) {
    throw new RangeError("Expected four joint indices and weights per vertex");
  }
  const packed = new Float32Array(vertexCount * 8);
  for(let i = 0; i < vertexCount; i++) {
    let sum = 0;
    for(let j = 0; j < 4; j++) {
      const weight = weights[i * 4 + j]!;
      if(!Number.isFinite(weight) || weight < 0 || weight > 1) throw new RangeError("Invalid skin weight");
      packed[i * 8 + j] = joints[i * 4 + j]!;
      packed[i * 8 + j + 4] = weight;
      sum += weight;
    }
    if(Math.abs(sum - 1) > 1e-5) throw new RangeError("Skin weights must sum to one");
  }
  return packed;
}

// A normalized blend lies inside the convex hull of the joint-transformed
// spheres. Bound those spheres around the original center without reading vertices.
export function skinRadius(pose: Float32Array, x: number, y: number, z: number, radius: number) {
  if(!pose.length || pose.length % 16) throw new RangeError("Expected complete joint matrices");
  let result = 0;
  for(let i = 0; i < pose.length; i += 16) {
    let distance = 0, scale = 0;
    for(let r = i; r < i + 3; r++) {
      const a = pose[r]!, b = pose[r + 4]!, c = pose[r + 8]!;
      const delta = x * a + y * b + z * c + pose[r + 12]! - (r === i ? x : r === i + 1 ? y : z);
      distance += delta * delta;
      scale += a * a + b * b + c * c;
    }
    result = Math.max(result, Math.sqrt(distance) + radius * Math.sqrt(scale));
  }
  return result;
}
