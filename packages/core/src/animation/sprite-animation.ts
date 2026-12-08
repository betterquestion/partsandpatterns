import { bool, Component, f32, managed, u32 } from "../ecs/index.ts";
import { Sprite } from "../render/index.ts";

export interface SpriteSheetFrame {
  readonly u0: number,
  readonly v0: number,
  readonly u1: number,
  readonly v1: number,
  /** Optional per-frame duration override in seconds; defaults to `1 / clip.fps`. */
  readonly duration?: number
}

export interface SpriteClip {
  readonly name: string,
  readonly frames: readonly SpriteSheetFrame[],
  readonly fps: number,
  readonly loop: boolean
}

/** Slices a uniform `cols x rows` sprite sheet into normalized UV frames (left-to-right, top-to-bottom). */
export function spriteGridFrames(
  cols: number,
  rows: number,
  startFrame = 0,
  frameCount = cols * rows - startFrame
): SpriteSheetFrame[] {
  const frames: SpriteSheetFrame[] = [];
  const total = cols * rows;
  const end = Math.min(total, startFrame + frameCount);
  const cellW = 1 / cols;
  const cellH = 1 / rows;
  for(let i = startFrame; i < end; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    frames.push({
      u0: col * cellW,
      v0: row * cellH,
      u1: (col + 1) * cellW,
      v1: (row + 1) * cellH
    });
  }
  return frames;
}

export function createSpriteClip(
  name: string,
  frames: readonly SpriteSheetFrame[],
  options: { readonly fps?: number, readonly loop?: boolean } = {}
): SpriteClip {
  return {
    name,
    frames,
    fps: options.fps ?? 12,
    loop: options.loop ?? true
  };
}

export const SpriteAnimation = Component.Struct(
  "SpriteAnimation",
  {
    clip: managed<SpriteClip | null>(() => null),
    frameIndex: u32(0),
    elapsed: f32(0),
    speed: f32(1),
    playing: bool(true),
    finished: bool(false)
  },
  {
    requires: [() => Sprite()]
  }
);
