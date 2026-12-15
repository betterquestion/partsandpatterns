import { AudioBus, AudioPlayer } from "partsandpatterns/audio";
const SfxBus = new AudioBus("sfx");
import type { Commands } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { Sprite } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";
import {
  BOARD_ORIGIN_X,
  BOARD_ORIGIN_Y,
  GRID_COLS,
  GRID_ROWS,
  Sparkle,
  Tile,
  TILE_KINDS,
  TILE_SIZE,
  TILE_STEP,
  type BoardState,
  type Match3Assets
} from "./state.ts";

export function cellIndex(col: number, row: number): number {
  return row * GRID_COLS + col;
}

export function cellWorldX(col: number): number {
  return BOARD_ORIGIN_X + col * TILE_STEP;
}

export function cellWorldY(row: number): number {
  return BOARD_ORIGIN_Y + row * TILE_STEP;
}

export function worldToCell(wx: number, wy: number): { col: number, row: number } | null {
  const col = Math.round((wx - BOARD_ORIGIN_X) / TILE_STEP);
  const row = Math.round((wy - BOARD_ORIGIN_Y) / TILE_STEP);
  if(col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return null;
  if(Math.abs(wx - cellWorldX(col)) > TILE_STEP * 0.48) return null;
  if(Math.abs(wy - cellWorldY(row)) > TILE_STEP * 0.48) return null;
  return { col, row };
}

export function findMatches(kinds: Int32Array): number[] {
  const matched = new Set<number>();

  // Horizontal runs
  for(let r = 0; r < GRID_ROWS; r++) {
    let runStart = 0;
    for(let c = 1; c <= GRID_COLS; c++) {
      const prev = kinds[cellIndex(c - 1, r)]!;
      const curr = c < GRID_COLS ? kinds[cellIndex(c, r)]! : -2;
      if(curr !== prev || prev < 0) {
        const len = c - runStart;
        if(prev >= 0 && len >= 3) {
          for(let k = runStart; k < c; k++) matched.add(cellIndex(k, r));
        }
        runStart = c;
      }
    }
  }

  // Vertical runs
  for(let c = 0; c < GRID_COLS; c++) {
    let runStart = 0;
    for(let r = 1; r <= GRID_ROWS; r++) {
      const prev = kinds[cellIndex(c, r - 1)]!;
      const curr = r < GRID_ROWS ? kinds[cellIndex(c, r)]! : -2;
      if(curr !== prev || prev < 0) {
        const len = r - runStart;
        if(prev >= 0 && len >= 3) {
          for(let k = runStart; k < r; k++) matched.add(cellIndex(c, k));
        }
        runStart = r;
      }
    }
  }

  return Array.from(matched);
}

function pickNonMatchingKind(kinds: Int32Array, col: number, row: number): number {
  for(let attempt = 0; attempt < 20; attempt++) {
    const k = Math.floor(Math.random() * TILE_KINDS);
    const leftMatch =
      col >= 2 &&
      kinds[cellIndex(col - 1, row)] === k &&
      kinds[cellIndex(col - 2, row)] === k;
    const downMatch =
      row >= 2 &&
      kinds[cellIndex(col, row - 1)] === k &&
      kinds[cellIndex(col, row - 2)] === k;
    if(!leftMatch && !downMatch) return k;
  }
  return Math.floor(Math.random() * TILE_KINDS);
}

export function populateFreshBoard(commands: Commands, board: BoardState, assets: Match3Assets): void {
  for(let i = 0; i < board.grid.length; i++) {
    const e = board.grid[i];
    if(e !== null && e !== undefined) {
      commands.despawn(e);
      board.grid[i] = null;
    }
    board.kinds[i] = -1;
  }

  for(let r = 0; r < GRID_ROWS; r++) {
    for(let c = 0; c < GRID_COLS; c++) {
      const kind = pickNonMatchingKind(board.kinds, c, r);
      const tx = cellWorldX(c);
      const ty = cellWorldY(r);
      const tex = assets.tiles[kind]!;
      const ent = commands.spawn(
        Tile({ col: c, row: r, kind, targetX: tx, targetY: ty, scale: 1 }),
        Transform.fromXYZ(tx, ty + 320 + r * 28, 2),
        Sprite({ texture: tex, width: TILE_SIZE, height: TILE_SIZE, color: Color.white() })
      );
      board.grid[cellIndex(c, r)] = ent;
      board.kinds[cellIndex(c, r)] = kind;
    }
  }

  board.phase = "falling";
  board.phaseTimer = 0;
  board.selectedCol = -1;
  board.selectedRow = -1;
  board.dragStartCol = -1;
  board.dragStartRow = -1;
  board.swap = null;
  board.clearingCells = [];
  board.score = 0;
  board.moves = 0;
  board.combo = 0;
}

export function spawnSparkleBurst(commands: Commands, assets: Match3Assets, wx: number, wy: number): void {
  if(assets.sparkle === null) return;
  for(let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2 + Math.random() * 0.5;
    const speed = 75 + Math.random() * 115;
    commands.spawn(
      Sparkle({
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        age: 0,
        lifetime: 0.32 + Math.random() * 0.18
      }),
      Transform.fromXYZ(wx, wy, 6),
      Sprite({
        texture: assets.sparkle,
        width: 28,
        height: 28,
        color: Color.srgb(1.0, 0.96, 0.72, 1.0)
      })
    );
  }
}

export function beginSwap(
  board: BoardState,
  assets: Match3Assets,
  commands: Commands,
  colA: number,
  rowA: number,
  colB: number,
  rowB: number
): void {
  const idxA = cellIndex(colA, rowA);
  const idxB = cellIndex(colB, rowB);
  const entityA = board.grid[idxA];
  const entityB = board.grid[idxB];
  if(entityA === null || entityA === undefined || entityB === null || entityB === undefined) return;

  board.swap = {
    colA,
    rowA,
    colB,
    rowB,
    entityA,
    entityB,
    elapsed: 0,
    duration: 0.16
  };
  board.phase = "swapping";
  board.selectedCol = -1;
  board.selectedRow = -1;
  board.combo = 0;

  if(assets.sfxSwap !== null) {
    commands.spawn(AudioPlayer({ clip: assets.sfxSwap, bus: SfxBus, mode: "despawn", volume: 0.8 }));
  }
}
