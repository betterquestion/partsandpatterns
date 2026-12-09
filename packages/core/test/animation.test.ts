import { describe, expect, it } from "bun:test";
import {
  AnimationFeature,
  AnimationPlayer3D,
  applyLinearBlendSkinning,
  createSpriteClip,
  Ease,
  evaluateSkeletonPose,
  SpriteAnimation,
  spriteGridFrames,
  tween,
  tweenValue,
  type AnimationClip3D,
  type SkeletonData,
  type SkinnedMeshData
} from "../src/animation/index.ts";
import { createGame, fiber, Fibers, Startup, system, Update } from "../src/app/index.ts";
import { Commands, mut, type Entity } from "../src/ecs/index.ts";
import { Aabb3D, Color, Mat4, Quat, Vec3 } from "../src/math/index.ts";
import { Sprite } from "../src/render/index.ts";
import { Time } from "../src/time/index.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";

describe("partsandpatterns/animation", () => {
  it("provides easing curves including overshoot and cubicBezier", () => {
    expect(Ease.linear(0.5)).toBeCloseTo(0.5, 6);
    expect(Ease.inQuad(0)).toBe(0);
    expect(Ease.inQuad(1)).toBe(1);
    expect(Ease.outBack(0.5)).toBeGreaterThan(1.0); // intentional overshoot
    expect(Ease.outBack(1)).toBeCloseTo(1, 5);
    expect(Ease.outBounce(1)).toBeCloseTo(1, 5);

    const easeInOut = Ease.cubicBezier(0.42, 0, 0.58, 1);
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBeCloseTo(0.5, 2);
    expect(easeInOut(1)).toBe(1);
  });

  it("drives Fiber tween() and tweenValue() with Time scaling and cancels on despawn", () => {
    const samples: number[] = [];
    let finalPos = new Vec3();
    let entityId!: Entity;

    const animFiber = fiber(function* (ctx) {
      yield* tween(ctx, 0.4, Ease.outQuad, t => {
        samples.push(t);
      });
      yield* tweenValue(ctx, new Vec3(0, 0, 0), new Vec3(10, 0, 0), 0.2, Ease.linear, v => {
        const tf = ctx.get(Transform);
        if(tf) tf.position.set(v.x, v.y, v.z);
        finalPos = v;
      });
    });

    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .addSystem(Startup, system({ commands: Commands, fibers: mut(Fibers) }, ({ commands, fibers }) => {
        entityId = commands.spawn(Transform.fromXYZ(0, 0, 0));
        fibers.spawn(animFiber, { entity: entityId, schedule: Update });
      }))
      .start();

    // Frame 1 starts the fiber (apply(0)), then 4 frames of 0.1s advance 0.4s
    for(let i = 0; i < 5; i++) game.frame(0.1);
    expect(samples[0]).toBe(0);
    expect(samples[samples.length - 1]).toBeCloseTo(1, 5);

    // Advance 0.2s in 0.1s steps for tweenValue
    game.frame(0.1);
    expect(finalPos.x).toBeCloseTo(5, 3);
    game.frame(0.1);
    expect(finalPos.x).toBeCloseTo(10, 3);

    const tf = game.world.get(entityId, Transform)!;
    expect(tf.position.x).toBeCloseTo(10, 3);

    // Verify Color interpolation and Time pause
    let lastColor = Color.linear(0, 0, 0, 1);
    const colorFiber = fiber(function* (ctx) {
      yield* tweenValue(
        ctx,
        Color.linear(0, 0, 0, 1),
        Color.linear(1, 0.5, 0, 1),
        0.2,
        Ease.linear,
        c => {
          lastColor = c;
        }
      );
    });
    game.fibers.spawn(colorFiber, { schedule: Update });
    game.world.requireResource(Time).pause();
    game.frame(0.1); // starts fiber at 0
    game.frame(0.1); // paused, stays at 0
    expect(lastColor.r).toBeCloseTo(0, 5);
    game.world.requireResource(Time).unpause();
    game.frame(0.1);
    expect(lastColor.r).toBeCloseTo(0.5, 3);
    expect(lastColor.g).toBeCloseTo(0.25, 3);
  });

  it("advances SpriteAnimation clips and writes Sprite.uvRect", () => {
    const frames = spriteGridFrames(4, 2, 0, 4);
    expect(frames.length).toBe(4);
    expect(frames[0]).toEqual({ u0: 0, v0: 0, u1: 0.25, v1: 0.5 });
    expect(frames[1]).toEqual({ u0: 0.25, v0: 0, u1: 0.5, v1: 0.5 });

    const loopClip = createSpriteClip("walk", frames, { fps: 10, loop: true });
    const onceClip = createSpriteClip("jump", frames.slice(0, 2), { fps: 10, loop: false });

    let loopEntity!: Entity;
    let onceEntity!: Entity;

    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .use(AnimationFeature)
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        loopEntity = commands.spawn(SpriteAnimation({ clip: loopClip }));
        onceEntity = commands.spawn(SpriteAnimation({ clip: onceClip }));
      }))
      .start();

    game.frame(0.12); // frame 1
    expect(game.world.get(loopEntity, SpriteAnimation)!.frameIndex).toBe(1);
    expect(game.world.get(loopEntity, Sprite)!.uvRect.x).toBeCloseTo(0.25, 5);

    game.frame(0.2); // onceClip finishes at frame 1, loopClip advances to frame 3
    expect(game.world.get(onceEntity, SpriteAnimation)!.finished).toBe(true);
    expect(game.world.get(onceEntity, SpriteAnimation)!.frameIndex).toBe(1);
    expect(game.world.get(loopEntity, SpriteAnimation)!.frameIndex).toBe(3);

    game.frame(0.1); // loopClip wraps back to 0
    expect(game.world.get(loopEntity, SpriteAnimation)!.frameIndex).toBe(0);
  });

  it("evaluates 3D keyframe Transform channels, skeletal poses, and linear-blend skinning", () => {
    // 1. Direct Transform keyframe animation (targetJoint: -1)
    const moveClip: AnimationClip3D = {
      name: "slide",
      duration: 1.0,
      channels: [
        {
          targetJoint: -1,
          path: "translation",
          interpolation: "linear",
          times: new Float32Array([0, 1]),
          values: new Float32Array([0, 0, 0, 4, 2, 0])
        }
      ]
    };

    // 2. Two-joint skeleton: root (0) -> child (1) at local y=+2, child rotates 90 deg around Z
    const id = Mat4.identity().data;
    const invChild = Mat4.fromTRS(new Vec3(0, -2, 0), Quat.identity(), new Vec3(1, 1, 1)).data;
    const ibm = new Float32Array(32);
    ibm.set(id, 0);
    ibm.set(invChild, 16);

    const skeleton: SkeletonData = {
      jointNames: ["root", "tip"],
      parents: new Int32Array([-1, 0]),
      inverseBindMatrices: ibm,
      restPositions: new Float32Array([0, 0, 0, 0, 2, 0]),
      restRotations: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
      restScales: new Float32Array([1, 1, 1, 1, 1, 1])
    };

    const q90 = Quat.fromAxisAngle(new Vec3(0, 0, 1), Math.PI / 2);
    const skelClip: AnimationClip3D = {
      name: "bend",
      duration: 1.0,
      channels: [
        {
          targetJoint: 1,
          path: "rotation",
          interpolation: "linear",
          times: new Float32Array([0, 1]),
          values: new Float32Array([0, 0, 0, 1, q90.x, q90.y, q90.z, q90.w])
        }
      ]
    };

    let directEntity!: Entity;
    let skelEntity!: Entity;

    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .use(AnimationFeature)
      .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
        directEntity = commands.spawn(AnimationPlayer3D({ clip: moveClip, loop: false }));
        skelEntity = commands.spawn(AnimationPlayer3D({ clip: skelClip, skeleton, loop: false }));
      }))
      .start();

    // Advance 0.5s (two 0.25s frames so we stay within default maxFrameDelta)
    game.frame(0.25);
    game.frame(0.25);
    const directTf = game.world.get(directEntity, Transform)!;
    expect(directTf.position.x).toBeCloseTo(2, 4);
    expect(directTf.position.y).toBeCloseTo(1, 4);

    // Advance to t=1.0 (full 90-degree bend on joint 1)
    game.frame(0.25);
    game.frame(0.25);
    const pose = game.world.get(skelEntity, AnimationPlayer3D)!.pose!;
    expect(pose).toBeTruthy();

    // Vertex at bind position (0, 3, 0) weighted 100% to joint 1 (pivot at (0, 2, 0))
    // Rotating +90 deg around Z moves local (0, 1, 0) -> (-1, 0, 0), so world (-1, 2, 0)
    const bindMesh: SkinnedMeshData = {
      positions: new Float32Array([0, 3, 0]),
      normals: new Float32Array([0, 1, 0]),
      uvs: new Float32Array([0, 0]),
      indices: new Uint32Array([0]),
      vertexCount: 1,
      indexCount: 1,
      bounds: new Aabb3D([0, 3, 0], [0, 3, 0]),
      joints: new Uint16Array([1, 0, 0, 0]),
      weights: new Float32Array([1, 0, 0, 0])
    };
    const outPos = new Float32Array(3);
    const outNorm = new Float32Array(3);
    evaluateSkeletonPose(skeleton, skelClip, 1.0, pose);
    applyLinearBlendSkinning(bindMesh, pose.skinMatrices, outPos, outNorm);

    expect(outPos[0]).toBeCloseTo(-1, 4);
    expect(outPos[1]).toBeCloseTo(2, 4);
    expect(outPos[2]).toBeCloseTo(0, 4);
    expect(outNorm[0]).toBeCloseTo(-1, 4);
    expect(outNorm[1]).toBeCloseTo(0, 4);
  });
});
