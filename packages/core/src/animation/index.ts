import { defineSystemSet, Feature, system, Update, type Game } from "../app/index.ts";
import { mut, query } from "../ecs/index.ts";
import { Sprite } from "../render/index.ts";
import { Time } from "../time/index.ts";
import { Transform, TransformFeature } from "../transform/index.ts";
import {
  AnimationPlayer3D,
  createEvaluatedPose,
  evaluateSkeletonPose,
  sampleChannelQuat,
  sampleChannelVec3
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

const stepSpriteAnimations = system(
  {
    time: Time,
    sprites: query({ sprite: mut(Sprite), anim: mut(SpriteAnimation) })
  },
  ({ time, sprites }) => {
    for(const [, { sprite, anim }] of sprites) {
      const clip = anim.clip;
      if(!clip || clip.frames.length === 0) continue;

      if(anim.playing && !anim.finished) {
        anim.elapsed += time.delta * anim.speed;
        const defaultDur = clip.fps > 0 ? 1 / clip.fps : 1 / 12;
        let idx = anim.frameIndex % clip.frames.length;
        let guard = 0;
        while(guard++ < 32) {
          const frame = clip.frames[idx]!;
          const dur = frame.duration ?? defaultDur;
          if(dur <= 0 || anim.elapsed < dur) break;
          anim.elapsed -= dur;
          if(idx + 1 < clip.frames.length) {
            idx++;
          } else if(clip.loop) {
            idx = 0;
          } else {
            idx = clip.frames.length - 1;
            anim.elapsed = dur;
            anim.finished = true;
            anim.playing = false;
            break;
          }
        }
        anim.frameIndex = idx;
      }

      const activeFrame = clip.frames[Math.min(anim.frameIndex, clip.frames.length - 1)]!;
      sprite.uvRect.set(activeFrame.u0, activeFrame.v0, activeFrame.u1, activeFrame.v1);
    }
  }
).named("AnimationFeature::stepSpriteAnimations").inSet(AnimationSet);

const stepAnimations3D = system(
  {
    time: Time,
    players: query({ tf: mut(Transform), player: mut(AnimationPlayer3D) })
  },
  ({ time, players }) => {
    for(const [, { tf, player }] of players) {
      const clip = player.clip;
      if(!clip) continue;

      if(player.playing && !player.finished) {
        let nextTime = player.time + time.delta * player.speed;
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
        player.time = nextTime;
      }

      // Evaluate skeletal pose if a skeleton is attached
      if(player.skeleton) {
        let pose = player.pose;
        if(!pose) {
          pose = createEvaluatedPose(player.skeleton);
          player.pose = pose;
        }
        evaluateSkeletonPose(player.skeleton, clip, player.time, pose);
      }

      // Apply non-skeletal channels targeting the entity's own Transform (targetJoint === -1)
      for(let c = 0; c < clip.channels.length; c++) {
        const ch = clip.channels[c]!;
        if(ch.targetJoint !== -1) continue;
        if(ch.path === "translation") {
          sampleChannelVec3(ch, player.time, scratchVec3, 0);
          tf.position.set(scratchVec3[0]!, scratchVec3[1]!, scratchVec3[2]!);
        } else if(ch.path === "scale") {
          sampleChannelVec3(ch, player.time, scratchVec3, 0);
          tf.scale.set(scratchVec3[0]!, scratchVec3[1]!, scratchVec3[2]!);
        } else if(ch.path === "rotation") {
          sampleChannelQuat(ch, player.time, scratchQuat, 0);
          tf.rotation.set(scratchQuat[0]!, scratchQuat[1]!, scratchQuat[2]!, scratchQuat[3]!);
        }
      }
    }
  }
).named("AnimationFeature::stepAnimations3D").inSet(AnimationSet);

export class AnimationFeature extends Feature {
  static override readonly requires = [TransformFeature];

  build(game: Game): void {
    game
      .addSystem(Update, stepSpriteAnimations)
      .addSystem(Update, stepAnimations3D);
  }
}
