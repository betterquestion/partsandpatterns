import { defineSystemSet, Feature, system, Update, type Game } from "../app/index.ts";
import { mut, optional, query, type Entity } from "../ecs/index.ts";
import { Skin, Sprite } from "../render/index.ts";
import { Time } from "../time/index.ts";
import { Transform, TransformFeature } from "../transform/index.ts";
import {
  AnimationPlayer3D,
  createEvaluatedPose,
  evaluateSkeletonPose,
  sampleChannelQuat,
  sampleChannelVec3,
  type AnimationClip3D,
  type EvaluatedPose,
  type SkeletonData
} from "./skeletal.ts";
import { SpriteAnimation } from "./sprite-animation.ts";

export {
  clamp01,
  cubicBezier,
  Ease,
  lerp,
  lerpColor,
  lerpVec2,
  lerpVec3,
  slerpQuat,
  type EaseFn
} from "./easing.ts";
export { tween, tweenValue, type Interpolatable, type TweenOptions } from "./tween.ts";
export {
  createSpriteClip,
  SpriteAnimation,
  spriteGridFrames,
  type SpriteClip,
  type SpriteSheetFrame
} from "./sprite-animation.ts";
export {
  AnimationPlayer3D,
  applyLinearBlendSkinning,
  createEvaluatedPose,
  evaluateSkeletonPose,
  sampleChannelQuat,
  sampleChannelVec3,
  type AnimationClip3D,
  type EvaluatedPose,
  type KeyframeChannel,
  type KeyframeInterpolation,
  type KeyframePath,
  type SkeletonData,
  type SkinnedMeshData
} from "./skeletal.ts";

export const AnimationSet = defineSystemSet("AnimationSet");

const scratchVec3 = new Float32Array(3);
const scratchQuat = new Float32Array(4);

interface LastApplied3D {
  clip: AnimationClip3D,
  skeleton: SkeletonData | null,
  time: number
}

function poseMatchesSkeleton(pose: EvaluatedPose | null, skeleton: SkeletonData): pose is EvaluatedPose {
  if(!pose) return false;
  const n = skeleton.jointNames.length;
  return (
    pose.localPositions.length === n * 3 &&
    pose.localRotations.length === n * 4 &&
    pose.localScales.length === n * 3 &&
    pose.worldJointMatrices.length === n * 16 &&
    pose.skinMatrices.length === n * 16
  );
}

const stepSpriteAnimations = system(
  {
    time: Time,
    sprites: query({ sprite: mut(Sprite), anim: mut(SpriteAnimation) })
  },
  ({ time, sprites }) => {
    for(const { sprite, anim } of sprites) {
      const clip = anim.clip;
      if(!clip || clip.frames.length === 0) continue;

      if(anim.playing && !anim.finished) {
        const dt = time.delta * anim.speed;
        if(dt !== 0) {
          let elapsed = anim.elapsed + dt;
          const defaultDur = clip.fps > 0 ? 1 / clip.fps : 1 / 12;
          const frameCount = clip.frames.length;
          let idx = anim.frameIndex % frameCount;
          let guard = 0;

          if(clip.loop) {
            let totalDur = 0;
            for(let i = 0; i < frameCount; i++) {
              const d = clip.frames[i]!.duration ?? defaultDur;
              if(d > 0) totalDur += d;
            }
            if(totalDur > 0) {
              if(dt > 0 && elapsed >= totalDur) {
                elapsed -= Math.floor(elapsed / totalDur) * totalDur;
              } else if(dt < 0 && elapsed <= -totalDur) {
                elapsed += Math.floor(-elapsed / totalDur) * totalDur;
              }
            }
          }

          if(dt > 0) {
            while(guard++ <= frameCount) {
              const frame = clip.frames[idx]!;
              const dur = frame.duration ?? defaultDur;
              if(dur <= 0 || elapsed < dur - 1e-12) break;
              elapsed -= dur;
              if(elapsed < 0) elapsed = 0;
              if(idx + 1 < frameCount) {
                idx++;
              } else if(clip.loop) {
                idx = 0;
              } else {
                idx = frameCount - 1;
                elapsed = dur;
                anim.finished = true;
                anim.playing = false;
                break;
              }
            }
          } else {
            while(guard++ <= frameCount && elapsed < -1e-12) {
              if(idx > 0) {
                idx--;
                const prevDur = clip.frames[idx]!.duration ?? defaultDur;
                if(prevDur <= 0) break;
                elapsed += prevDur;
              } else if(clip.loop) {
                idx = frameCount - 1;
                const prevDur = clip.frames[idx]!.duration ?? defaultDur;
                if(prevDur <= 0) break;
                elapsed += prevDur;
              } else {
                idx = 0;
                elapsed = 0;
                anim.finished = true;
                anim.playing = false;
                break;
              }
            }
            if(elapsed < 0 && elapsed >= -1e-12) {
              elapsed = 0;
            }
          }

          if(Math.fround(elapsed) !== anim.elapsed) {
            anim.elapsed = elapsed;
          }
          if(idx !== anim.frameIndex) {
            anim.frameIndex = idx;
          }
        }
      }

      const activeFrame = clip.frames[Math.min(anim.frameIndex, clip.frames.length - 1)]!;
      const u0 = Math.fround(activeFrame.u0);
      const v0 = Math.fround(activeFrame.v0);
      const u1 = Math.fround(activeFrame.u1);
      const v1 = Math.fround(activeFrame.v1);
      if(
        sprite.uvRect.x !== u0 ||
        sprite.uvRect.y !== v0 ||
        sprite.uvRect.z !== u1 ||
        sprite.uvRect.w !== v1
      ) {
        sprite.uvRect.set(u0, v0, u1, v1);
      }
    }
  }
).named("AnimationFeature::stepSpriteAnimations").inSet(AnimationSet);

function createStepAnimations3DSystem() {
  const lastAppliedByEntity = new Map<Entity, LastApplied3D>();

  return system(
    {
      time: Time,
      players: query({ tf: mut(Transform), player: mut(AnimationPlayer3D), skin: optional(mut(Skin)) })
    },
    ({ time, players }) => {
      for(const { $entity: entity, tf, player, skin } of players) {
        if(skin) {
          const matrices = player.skeleton && player.clip ? player.pose?.skinMatrices ?? null : null;
          if(skin.matrices !== matrices) skin.matrices = matrices;
        }
        const clip = player.clip;
        if(!clip) continue;

        if(player.playing && !player.finished) {
          const dt = time.delta * player.speed;
          if(dt !== 0) {
            let nextTime = player.time + dt;
            if(clip.duration > 0) {
              if(player.loop) {
                nextTime = ((nextTime % clip.duration) + clip.duration) % clip.duration;
              } else if(nextTime >= clip.duration) {
                nextTime = clip.duration;
                player.finished = true;
                player.playing = false;
              } else if(nextTime < 0) {
                nextTime = 0;
                player.finished = true;
                player.playing = false;
              }
            }
            if(Math.fround(nextTime) !== player.time) {
              player.time = nextTime;
            }
          }
        }

        const skeleton = player.skeleton;
        const curTime = player.time;
        const prev = lastAppliedByEntity.get(entity);
        const poseNeedsAlloc = skeleton !== null && !poseMatchesSkeleton(player.pose, skeleton);
        const stateChanged =
          !prev ||
          prev.clip !== clip ||
          prev.skeleton !== skeleton ||
          prev.time !== curTime ||
          poseNeedsAlloc;

        if(!stateChanged) continue;

        if(prev) {
          prev.clip = clip;
          prev.skeleton = skeleton;
          prev.time = curTime;
        } else {
          lastAppliedByEntity.set(entity, { clip, skeleton, time: curTime });
        }

        // Evaluate skeletal pose if a skeleton is attached
        if(skeleton) {
          let pose = player.pose;
          if(!poseMatchesSkeleton(pose, skeleton)) {
            pose = createEvaluatedPose(skeleton);
            player.pose = pose;
          }
          evaluateSkeletonPose(skeleton, clip, curTime, pose);
          if(skin) skin.matrices = pose.skinMatrices;
        }

        // Apply non-skeletal channels targeting the entity's own Transform (targetJoint === -1)
        for(let c = 0; c < clip.channels.length; c++) {
          const ch = clip.channels[c]!;
          if(ch.targetJoint !== -1) continue;
          if(ch.path === "translation") {
            sampleChannelVec3(ch, curTime, scratchVec3, 0);
            const x = scratchVec3[0]!;
            const y = scratchVec3[1]!;
            const z = scratchVec3[2]!;
            if(tf.position.x !== x || tf.position.y !== y || tf.position.z !== z) {
              tf.position.set(x, y, z);
            }
          } else if(ch.path === "scale") {
            sampleChannelVec3(ch, curTime, scratchVec3, 0);
            const x = scratchVec3[0]!;
            const y = scratchVec3[1]!;
            const z = scratchVec3[2]!;
            if(tf.scale.x !== x || tf.scale.y !== y || tf.scale.z !== z) {
              tf.scale.set(x, y, z);
            }
          } else if(ch.path === "rotation") {
            sampleChannelQuat(ch, curTime, scratchQuat, 0);
            const x = scratchQuat[0]!;
            const y = scratchQuat[1]!;
            const z = scratchQuat[2]!;
            const w = scratchQuat[3]!;
            if(tf.rotation.x !== x || tf.rotation.y !== y || tf.rotation.z !== z || tf.rotation.w !== w) {
              tf.rotation.set(x, y, z, w);
            }
          }
        }
      }
    }
  ).named("AnimationFeature::stepAnimations3D").inSet(AnimationSet);
}

export class AnimationFeature extends Feature {
  static override readonly requires = [TransformFeature];

  build(game: Game): void {
    game
      .addSystem(Update, stepSpriteAnimations)
      .addSystem(Update, createStepAnimations3DSystem());
  }
}
