import type { AudioClipData } from "partsandpatterns/audio";
import { Component, defineResource, f32, i32, type Entity, type Handle } from "partsandpatterns/ecs";
import type { TextureData } from "partsandpatterns/render";

export const GRID_COLS = 8;
export const GRID_ROWS = 8;
export const TILE_STEP = 76;
export const TILE_SIZE = 68;
export const TILE_KINDS = 5;
export const BOARD_ORIGIN_X = -((GRID_COLS - 1) * TILE_STEP) * 0.5 + 110;
export const BOARD_ORIGIN_Y = -((GRID_ROWS - 1) * TILE_STEP) * 0.5;

export const Tile = Component.Struct("Tile", {
  col: i32(0),
  row: i32(0),
  kind: i32(0),
  targetX: f32(0),
  targetY: f32(0),
  scale: f32(1)
});

export const Sparkle = Component.Struct("Sparkle", {
  vx: f32(0),
  vy: f32(0),
  age: f32(0),
  lifetime: f32(0.45)
});

export const CursorSprite = Component.Tag("CursorSprite");
export const ScoreHud = Component.Tag("ScoreHud");
export const ComboHud = Component.Tag("ComboHud");
export const MovesHud = Component.Tag("MovesHud");

export type BoardPhase = "idle" | "swapping" | "reverting" | "clearing" | "falling";

export interface Match3Assets {
  background: Handle<TextureData> | null,
  cursorOpen: Handle<TextureData> | null,
  cursorClosed: Handle<TextureData> | null,
  sparkle: Handle<TextureData> | null,
  tiles: Array<Handle<TextureData>>,
  sfxSwap: Handle<AudioClipData> | null,
  sfxMatch: Handle<AudioClipData> | null,
  sfxLand: Handle<AudioClipData> | null
}

export interface SwapInfo {
  colA: number,
  rowA: number,
  colB: number,
  rowB: number,
  entityA: Entity,
  entityB: Entity,
  elapsed: number,
  duration: number
}

export interface BoardState {
  grid: Array<Entity | null>,
  kinds: Int32Array,
  phase: BoardPhase,
  phaseTimer: number,
  selectedCol: number,
  selectedRow: number,
  cursorCol: number,
  cursorRow: number,
  dragStartCol: number,
  dragStartRow: number,
  swap: SwapInfo | null,
  clearingCells: number[],
  score: number,
  bestScore: number,
  moves: number,
  combo: number
}

export const AssetsRes = defineResource<Match3Assets>("Match3Assets", () => ({
  background: null,
  cursorOpen: null,
  cursorClosed: null,
  sparkle: null,
  tiles: [],
  sfxSwap: null,
  sfxMatch: null,
  sfxLand: null
}));

export const BoardRes = defineResource<BoardState>("Match3Board", () => ({
  grid: Array.from<Entity | null>({ length: GRID_COLS * GRID_ROWS }).fill(null),
  kinds: new Int32Array(GRID_COLS * GRID_ROWS).fill(-1),
  phase: "idle",
  phaseTimer: 0,
  selectedCol: -1,
  selectedRow: -1,
  cursorCol: 3,
  cursorRow: 4,
  dragStartCol: -1,
  dragStartRow: -1,
  swap: null,
  clearingCells: [],
  score: 0,
  bestScore: 0,
  moves: 0,
  combo: 0
}));
