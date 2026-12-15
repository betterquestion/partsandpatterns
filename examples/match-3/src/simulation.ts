import { Ease } from "partsandpatterns/animation";
import { system } from "partsandpatterns/app";
import { AudioBus, AudioPlayer } from "partsandpatterns/audio";
const SfxBus = new AudioBus("sfx");
import { Commands, mut, query, type Entity } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { Sprite } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { UiText } from "partsandpatterns/ui";
import { cellIndex, cellWorldX, cellWorldY, findMatches, spawnSparkleBurst } from "./board.ts";
import { handleInput } from "./input.ts";
import {
  AssetsRes,
  BoardRes,
  ComboHud,
  GRID_COLS,
  GRID_ROWS,
  MovesHud,
  ScoreHud,
  Tile,
  TILE_KINDS,
  TILE_SIZE,
  TILE_STEP
} from "./state.ts";

export const stepBoard = system(
  {
    time: Time,
    board: mut(BoardRes),
    assets: AssetsRes,
    commands: Commands,
    tiles: query({ tile: mut(Tile), tf: mut(Transform) }),
    scoreTexts: query({ text: mut(UiText) }).where(ScoreHud),
    comboTexts: query({ text: mut(UiText) }).where(ComboHud),
    movesTexts: query({ text: mut(UiText) }).where(MovesHud)
  },
  ({ time, board, assets, commands, tiles, scoreTexts, comboTexts, movesTexts }) => {
    const dt = Math.min(time.delta, 0.05);
    if(board.phase === "swapping" || board.phase === "reverting") {
      const sw = board.swap;
      if(!sw) {
        board.phase = "idle";
      } else {
        sw.elapsed += dt;
        const rawT = Math.min(1, sw.elapsed / sw.duration);
        const t = Ease.outCubic(rawT);
        const swapping = board.phase === "swapping";
        let accepted = false;
        if(rawT >= 1) {
          const idxA = cellIndex(sw.colA, sw.rowA);
          const idxB = cellIndex(sw.colB, sw.rowB);
          if(swapping) {
            // Tentatively commit swap in grid
            const tmpEnt = board.grid[idxA]!;
            board.grid[idxA] = board.grid[idxB]!;
            board.grid[idxB] = tmpEnt;
            const tmpKind = board.kinds[idxA]!;
            board.kinds[idxA] = board.kinds[idxB]!;
            board.kinds[idxB] = tmpKind;

            const matches = findMatches(board.kinds);
            if(matches.length > 0) {
              accepted = true;
              board.moves++;
              board.swap = null;
              board.clearingCells = matches;
              board.phase = "clearing";
              board.phaseTimer = 0;
              board.combo = 1;
              if(assets.sfxMatch !== null) {
                commands.spawn(AudioPlayer({ clip: assets.sfxMatch, bus: SfxBus, mode: "despawn", volume: 0.85, pitch: 1.0 }));
              }
            } else {
              // Revert swap in grid
              board.grid[idxB] = board.grid[idxA]!;
              board.grid[idxA] = tmpEnt;
              board.kinds[idxB] = board.kinds[idxA]!;
              board.kinds[idxA] = tmpKind;
              sw.elapsed = 0;
              board.phase = "reverting";
              if(assets.sfxSwap !== null) {
                commands.spawn(AudioPlayer({ clip: assets.sfxSwap, bus: SfxBus, mode: "despawn", volume: 0.5, pitch: 0.75 }));
              }
            }
          } else {
            board.swap = null;
            board.phase = "idle";
          }
        }

        for(const [ent, { tile, tf }] of tiles) {
          if(ent !== sw.entityA && ent !== sw.entityB) continue;
          const towardB = swapping ? ent === sw.entityA : ent === sw.entityB;
          const fromCol = towardB ? sw.colA : sw.colB;
          const fromRow = towardB ? sw.rowA : sw.rowB;
          const toCol = towardB ? sw.colB : sw.colA;
          const toRow = towardB ? sw.rowB : sw.rowA;
          tf.position.x = cellWorldX(fromCol + (toCol - fromCol) * t);
          tf.position.y = cellWorldY(fromRow + (toRow - fromRow) * t);
          if(accepted) {
            tile.col = toCol;
            tile.row = toRow;
            tile.targetX = cellWorldX(toCol);
            tile.targetY = cellWorldY(toRow);
          }
        }
      }
    } else if(board.phase === "clearing") {
      board.phaseTimer += dt;
      const duration = 0.22;
      const t = Math.min(1, board.phaseTimer / duration);
      const s = Math.max(0.01, 1 - Ease.inBack(t));

      for(const [, { tile, tf }] of tiles) {
        if(board.clearingCells.includes(cellIndex(tile.col, tile.row))) {
          tf.scale.set(s, s, 1);
        }
      }

      if(t >= 1) {
        const count = board.clearingCells.length;
        board.score += count * 50 * board.combo;
        if(board.score > board.bestScore) board.bestScore = board.score;

        for(const idx of board.clearingCells) {
          const ent = board.grid[idx];
          const col = idx % GRID_COLS;
          const row = Math.floor(idx / GRID_COLS);
          spawnSparkleBurst(commands, assets, cellWorldX(col), cellWorldY(row));
          if(ent !== null && ent !== undefined) commands.despawn(ent);
          board.grid[idx] = null;
          board.kinds[idx] = -1;
        }
        board.clearingCells = [];

        // Collapse columns down and spawn replacement tiles above.
        // Store row numbers because the tile query reuses its component views.
        const movedRows = new Map<Entity, number>();
        for(let c = 0; c < GRID_COLS; c++) {
          let writeRow = 0;
          for(let r = 0; r < GRID_ROWS; r++) {
            const idx = cellIndex(c, r);
            const ent = board.grid[idx];
            if(ent !== null && ent !== undefined) {
              if(writeRow !== r) {
                const dstIdx = cellIndex(c, writeRow);
                board.grid[dstIdx] = ent;
                board.kinds[dstIdx] = board.kinds[idx]!;
                board.grid[idx] = null;
                board.kinds[idx] = -1;
                movedRows.set(ent, writeRow);
              }
              writeRow++;
            }
          }
          let spawnOffset = 0;
          for(let r = writeRow; r < GRID_ROWS; r++) {
            spawnOffset++;
            const kind = Math.floor(Math.random() * TILE_KINDS);
            const tx = cellWorldX(c);
            const ty = cellWorldY(r);
            const startY = cellWorldY(GRID_ROWS - 1) + spawnOffset * TILE_STEP + 36;
            const tex = assets.tiles[kind]!;
            const ent = commands.spawn(
              Tile({ col: c, row: r, kind, targetX: tx, targetY: ty, scale: 1 }),
              Transform.fromXYZ(tx, startY, 2),
              Sprite({ texture: tex, width: TILE_SIZE, height: TILE_SIZE, color: Color.white() })
            );
            board.grid[cellIndex(c, r)] = ent;
            board.kinds[cellIndex(c, r)] = kind;
          }
        }

        for(const [ent, { tile }] of tiles) {
          const row = movedRows.get(ent);
          if(row === undefined) continue;
          tile.row = row;
          tile.targetY = cellWorldY(row);
        }

        board.phase = "falling";
        board.phaseTimer = 0;
      }
    } else if(board.phase === "falling") {
      let moving = false;
      const fallSpeed = 980;
      for(const [, { tile, tf }] of tiles) {
        if(tf.position.y > tile.targetY + 0.5) {
          tf.position.y = Math.max(tile.targetY, tf.position.y - fallSpeed * dt);
          moving = true;
        } else {
          tf.position.y = tile.targetY;
        }
      }

      if(!moving) {
        if(assets.sfxLand !== null) {
          commands.spawn(AudioPlayer({ clip: assets.sfxLand, bus: SfxBus, mode: "despawn", volume: 0.45 }));
        }
        const nextMatches = findMatches(board.kinds);
        if(nextMatches.length > 0) {
          board.combo++;
          board.clearingCells = nextMatches;
          board.phase = "clearing";
          board.phaseTimer = 0;
          if(assets.sfxMatch !== null) {
            const pitch = Math.min(1.6, 1.0 + (board.combo - 1) * 0.12);
            commands.spawn(AudioPlayer({ clip: assets.sfxMatch, bus: SfxBus, mode: "despawn", volume: 0.9, pitch }));
          }
        } else {
          board.phase = "idle";
        }
      }
    }

    // Subtle pulse on selected tile
    for(const [, { tile, tf }] of tiles) {
      if(board.phase === "idle" && tile.col === board.selectedCol && tile.row === board.selectedRow) {
        const pulse = 1.08 + Math.sin(time.elapsed * 9) * 0.05;
        tf.scale.set(pulse, pulse, 1);
      } else if(board.phase === "idle") {
        tf.scale.set(1, 1, 1);
      }
    }

    // Update HUD text
    for(const [, { text }] of scoreTexts) {
      text.text = `SCORE: ${board.score}   BEST: ${board.bestScore}`;
    }
    for(const [, { text }] of comboTexts) {
      text.text = `COMBO: x${board.combo}`;
    }
    for(const [, { text }] of movesTexts) {
      text.text = `MOVES: ${board.moves}`;
    }
  }
).named("Match3::stepBoard").after(handleInput);
