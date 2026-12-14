import { bool, Component, f32, managed } from "../ecs/index.ts";
import { Mat4, Quat, Vec3 } from "../math/index.ts";
import type { MeshData } from "../render/index.ts";
import { Transform } from "../transform/index.ts";

export type KeyframePath = "translation" | "rotation" | "scale";
export type KeyframeInterpolation = "linear" | "step";

export interface KeyframeChannel {
  /** Joint index in `SkeletonData`, or `-1` to target the entity's own `Transform`. */
  readonly targetJoint: number,
  readonly path: KeyframePath,
  readonly interpolation: KeyframeInterpolation,
  readonly times: Float32Array,
  /** Packed scalars: 3 floats per keyframe for translation/scale, 4 (x,y,z,w) for rotation. */
  readonly values: Float32Array
}

export interface AnimationClip3D {
  readonly name: string,
  readonly duration: number,
  readonly channels: readonly KeyframeChannel[]
}

export interface SkeletonData {
  readonly jointNames: readonly string[],
  /** Parent joint index per joint, or `-1` for root joints. */
  readonly parents: Int32Array,
  /** Column-major 4x4 inverse bind matrices (`jointCount * 16` floats). */
  readonly inverseBindMatrices: Float32Array,
  /** Rest pose translations (`jointCount * 3` floats). */
  readonly restPositions: Float32Array,
  /** Rest pose rotations (`jointCount * 4` floats, xyzw). */
  readonly restRotations: Float32Array,
  /** Rest pose scales (`jointCount * 3` floats). */
  readonly restScales: Float32Array
}

export interface SkinnedMeshData extends MeshData {
  /** 4 joint indices per vertex (`vertexCount * 4`). */
  readonly joints: Uint16Array,
  /** 4 normalized joint weights per vertex (`vertexCount * 4`). */
  readonly weights: Float32Array
}

export interface EvaluatedPose {
  readonly localPositions: Float32Array,
  readonly localRotations: Float32Array,
  readonly localScales: Float32Array,
  /** Model-space joint matrices (`jointCount * 16`). */
  readonly worldJointMatrices: Float32Array,
  /** Final skinning matrices (`worldJoint * inverseBindMatrix`, `jointCount * 16`). */
  readonly skinMatrices: Float32Array
}

export function createEvaluatedPose(skeleton: SkeletonData): EvaluatedPose {
  const n = skeleton.jointNames.length;
  return {
    localPositions: new Float32Array(skeleton.restPositions),
    localRotations: new Float32Array(skeleton.restRotations),
    localScales: new Float32Array(skeleton.restScales),
    worldJointMatrices: new Float32Array(n * 16),
    skinMatrices: new Float32Array(n * 16)
  };
}

const interval = { i0: 0, i1: 0, alpha: 0 };
const qa = new Quat();
const qb = new Quat();
const interpolated = new Quat();

function findKeyframeInterval(times: Float32Array, time: number): { i0: number, i1: number, alpha: number } {
  const count = times.length;
  if(count <= 1 || time <= times[0]!) {
    interval.i0 = interval.i1 = 0;
    interval.alpha = 0;
    return interval;
  }
  if(time >= times[count - 1]!) {
    interval.i0 = interval.i1 = count - 1;
    interval.alpha = 0;
    return interval;
  }
  let lo = 0;
  let hi = count - 1;
  while(lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if(times[mid]! <= time) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo]!;
  const t1 = times[hi]!;
  const span = t1 - t0;
  interval.i0 = lo;
  interval.i1 = hi;
  interval.alpha = span > 1e-8 ? (time - t0) / span : 0;
  return interval;
}

export function sampleChannelVec3(
  channel: KeyframeChannel,
  time: number,
  out: Float32Array,
  outOffset: number
): void {
  const { i0, i1, alpha } = findKeyframeInterval(channel.times, time);
  const v = channel.values;
  const o0 = i0 * 3;
  if(channel.interpolation === "step" || i0 === i1) {
    out[outOffset] = v[o0]!;
    out[outOffset + 1] = v[o0 + 1]!;
    out[outOffset + 2] = v[o0 + 2]!;
    return;
  }
  const o1 = i1 * 3;
  out[outOffset] = v[o0]! + (v[o1]! - v[o0]!) * alpha;
  out[outOffset + 1] = v[o0 + 1]! + (v[o1 + 1]! - v[o0 + 1]!) * alpha;
  out[outOffset + 2] = v[o0 + 2]! + (v[o1 + 2]! - v[o0 + 2]!) * alpha;
}

export function sampleChannelQuat(
  channel: KeyframeChannel,
  time: number,
  out: Float32Array,
  outOffset: number
): void {
  const { i0, i1, alpha } = findKeyframeInterval(channel.times, time);
  const v = channel.values;
  const o0 = i0 * 4;
  if(channel.interpolation === "step" || i0 === i1) {
    out[outOffset] = v[o0]!;
    out[outOffset + 1] = v[o0 + 1]!;
    out[outOffset + 2] = v[o0 + 2]!;
    out[outOffset + 3] = v[o0 + 3]!;
    return;
  }
  const o1 = i1 * 4;
  qa.set(v[o0]!, v[o0 + 1]!, v[o0 + 2]!, v[o0 + 3]!);
  qb.set(v[o1]!, v[o1 + 1]!, v[o1 + 2]!, v[o1 + 3]!);
  const q = qa.slerpInto(qb, alpha, interpolated);
  out[outOffset] = q.x;
  out[outOffset + 1] = q.y;
  out[outOffset + 2] = q.z;
  out[outOffset + 3] = q.w;
}

function mulMat4Flat(
  a: Float32Array,
  aOff: number,
  b: Float32Array,
  bOff: number,
  out: Float32Array,
  outOff: number
): void {
  for(let col = 0; col < 4; col++) {
    const b0 = b[bOff + col * 4]!;
    const b1 = b[bOff + col * 4 + 1]!;
    const b2 = b[bOff + col * 4 + 2]!;
    const b3 = b[bOff + col * 4 + 3]!;
    out[outOff + col * 4] =
      a[aOff]! * b0 + a[aOff + 4]! * b1 + a[aOff + 8]! * b2 + a[aOff + 12]! * b3;
    out[outOff + col * 4 + 1] =
      a[aOff + 1]! * b0 + a[aOff + 5]! * b1 + a[aOff + 9]! * b2 + a[aOff + 13]! * b3;
    out[outOff + col * 4 + 2] =
      a[aOff + 2]! * b0 + a[aOff + 6]! * b1 + a[aOff + 10]! * b2 + a[aOff + 14]! * b3;
    out[outOff + col * 4 + 3] =
      a[aOff + 3]! * b0 + a[aOff + 7]! * b1 + a[aOff + 11]! * b2 + a[aOff + 15]! * b3;
  }
}

const scratchLocalMat = Mat4.identity();
const scratchPos = new Vec3();
const scratchRot = new Quat();
const scratchScale = new Vec3();
let scratchJointState = new Uint8Array(64);

/**
 * Evaluates a skeletal `AnimationClip3D` at `time`, updating `pose.worldJointMatrices`
 * and `pose.skinMatrices` (`worldJoint * inverseBindMatrix`).
 */
export function evaluateSkeletonPose(
  skeleton: SkeletonData,
  clip: AnimationClip3D,
  time: number,
  pose: EvaluatedPose
): void {
  pose.localPositions.set(skeleton.restPositions);
  pose.localRotations.set(skeleton.restRotations);
  pose.localScales.set(skeleton.restScales);

  const jointCount = skeleton.jointNames.length;
  for(let c = 0; c < clip.channels.length; c++) {
    const ch = clip.channels[c]!;
    if(ch.targetJoint < 0 || ch.targetJoint >= jointCount) continue;
    if(ch.path === "translation") {
      sampleChannelVec3(ch, time, pose.localPositions, ch.targetJoint * 3);
    } else if(ch.path === "scale") {
      sampleChannelVec3(ch, time, pose.localScales, ch.targetJoint * 3);
    } else if(ch.path === "rotation") {
      sampleChannelQuat(ch, time, pose.localRotations, ch.targetJoint * 4);
    }
  }

  if(scratchJointState.length < jointCount) {
    scratchJointState = new Uint8Array(jointCount);
  }
  // 0 = unvisited, 1 = visiting (cycle guard), 2 = evaluated
  scratchJointState.fill(0, 0, jointCount);

  function evaluateJoint(j: number): void {
    if(scratchJointState[j] !== 0) return;
    scratchJointState[j] = 1;

    const parent = skeleton.parents[j]!;
    const hasValidParent = parent >= 0 && parent < jointCount && parent !== j;
    if(hasValidParent && scratchJointState[parent] === 0) {
      evaluateJoint(parent);
    }

    const p3 = j * 3;
    const r4 = j * 4;
    scratchPos.set(pose.localPositions[p3]!, pose.localPositions[p3 + 1]!, pose.localPositions[p3 + 2]!);
    scratchRot.set(
      pose.localRotations[r4]!,
      pose.localRotations[r4 + 1]!,
      pose.localRotations[r4 + 2]!,
      pose.localRotations[r4 + 3]!
    );
    scratchScale.set(pose.localScales[p3]!, pose.localScales[p3 + 1]!, pose.localScales[p3 + 2]!);
    Mat4.fromTRSInto(scratchPos, scratchRot, scratchScale, scratchLocalMat);

    const outOff = j * 16;
    if(hasValidParent && scratchJointState[parent] === 2) {
      mulMat4Flat(pose.worldJointMatrices, parent * 16, scratchLocalMat.data, 0, pose.worldJointMatrices, outOff);
    } else {
      pose.worldJointMatrices.set(scratchLocalMat.data, outOff);
    }
    mulMat4Flat(pose.worldJointMatrices, outOff, skeleton.inverseBindMatrices, outOff, pose.skinMatrices, outOff);
    scratchJointState[j] = 2;
  }

  for(let j = 0; j < jointCount; j++) {
    if(scratchJointState[j] === 0) {
      evaluateJoint(j);
    }
  }
}

/**
 * Applies linear-blend skinning (up to 4 joint influences per vertex) from `bindMesh`
 * into `outPositions` and `outNormals` using `skinMatrices`.
 */
export function applyLinearBlendSkinning(
  bindMesh: SkinnedMeshData,
  skinMatrices: Float32Array,
  outPositions: Float32Array,
  outNormals: Float32Array
): void {
  const vcount = bindMesh.vertexCount;
  const srcPos = bindMesh.positions;
  const srcNorm = bindMesh.normals;
  const joints = bindMesh.joints;
  const weights = bindMesh.weights;

  for(let i = 0; i < vcount; i++) {
    const p = i * 3;
    const j4 = i * 4;
    const px = srcPos[p]!;
    const py = srcPos[p + 1]!;
    const pz = srcPos[p + 2]!;
    const nx = srcNorm[p]!;
    const ny = srcNorm[p + 1]!;
    const nz = srcNorm[p + 2]!;

    let rx = 0;
    let ry = 0;
    let rz = 0;
    let rnx = 0;
    let rny = 0;
    let rnz = 0;

    for(let k = 0; k < 4; k++) {
      const w = weights[j4 + k]!;
      if(w === 0) continue;
      const m = joints[j4 + k]! * 16;
      rx += w * (skinMatrices[m]! * px + skinMatrices[m + 4]! * py + skinMatrices[m + 8]! * pz + skinMatrices[m + 12]!);
      ry += w * (skinMatrices[m + 1]! * px + skinMatrices[m + 5]! * py + skinMatrices[m + 9]! * pz + skinMatrices[m + 13]!);
      rz += w * (skinMatrices[m + 2]! * px + skinMatrices[m + 6]! * py + skinMatrices[m + 10]! * pz + skinMatrices[m + 14]!);

      rnx += w * (skinMatrices[m]! * nx + skinMatrices[m + 4]! * ny + skinMatrices[m + 8]! * nz);
      rny += w * (skinMatrices[m + 1]! * nx + skinMatrices[m + 5]! * ny + skinMatrices[m + 9]! * nz);
      rnz += w * (skinMatrices[m + 2]! * nx + skinMatrices[m + 6]! * ny + skinMatrices[m + 10]! * nz);
    }

    outPositions[p] = rx;
    outPositions[p + 1] = ry;
    outPositions[p + 2] = rz;

    const len = Math.hypot(rnx, rny, rnz);
    if(len > 1e-6) {
      outNormals[p] = rnx / len;
      outNormals[p + 1] = rny / len;
      outNormals[p + 2] = rnz / len;
    } else {
      outNormals[p] = nx;
      outNormals[p + 1] = ny;
      outNormals[p + 2] = nz;
    }
  }
}

export const AnimationPlayer3D = Component.Struct(
  "AnimationPlayer3D",
  {
    clip: managed<AnimationClip3D | null>(() => null),
    skeleton: managed<SkeletonData | null>(() => null),
    pose: managed<EvaluatedPose | null>(() => null),
    time: f32(0),
    speed: f32(1),
    loop: bool(true),
    playing: bool(true),
    finished: bool(false)
  },
  {
    requires: [() => Transform()]
  }
);
