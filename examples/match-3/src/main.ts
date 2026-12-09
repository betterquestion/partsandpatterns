import { AnimationFeature, Ease } from "sdl-ts/animation";
import { createGame, Feature, Startup, system, Update, type Game } from "sdl-ts/app";
import { AssetFeature, AssetServer } from "sdl-ts/assets";
import { AudioBus, AudioClip, AudioFeature, AudioPlayer, type AudioClipData } from "sdl-ts/audio";
import { DiagnosticsFeature, Gizmos } from "sdl-ts/diagnostics";
import { Commands, Component, defineResource, f32, i32, mut, query, type Entity, type Handle } from "sdl-ts/ecs";
import { InputFeature, Keyboard, Mouse, MouseButton, ScanCode } from "sdl-ts/input";
import { Color, Vec3 } from "sdl-ts/math";
import { PlatformResource } from "sdl-ts/platform";
import { Camera2D, RenderFeature, Sprite, Texture, type TextureData } from "sdl-ts/render";
import { Time } from "sdl-ts/time";
import { ChildOf, Transform, TransformFeature } from "sdl-ts/transform";
import { BackgroundColor, Border, uiEdges, UiFeature, UiNode, UiText } from "sdl-ts/ui";

const GRID_COLS = 8;
const GRID_ROWS = 8;
const TILE_STEP = 76;
const TILE_SIZE = 68;
const TILE_KINDS = 5;
const BOARD_ORIGIN_X = -((GRID_COLS - 1) * TILE_STEP) * 0.5 + 110;
const BOARD_ORIGIN_Y = -((GRID_ROWS - 1) * TILE_STEP) * 0.5;

const Tile = Component.Struct("Tile", {
  col: i32(0),
  row: i32(0),
  kind: i32(0),
  targetX: f32(0),
  targetY: f32(0),
  scale: f32(1)
});

const Sparkle = Component.Struct("Sparkle", {
  vx: f32(0),
  vy: f32(0),
  age: f32(0),
  lifetime: f32(0.45)
});

const CursorSprite = Component.Tag("CursorSprite");
const ScoreHud = Component.Tag("ScoreHud");
const ComboHud = Component.Tag("ComboHud");
const MovesHud = Component.Tag("MovesHud");

type BoardPhase = "idle" | "swapping" | "reverting" | "clearing" | "falling";

interface Match3Assets {
  background: Handle<TextureData> | null,
  cursorOpen: Handle<TextureData> | null,
  cursorClosed: Handle<TextureData> | null,
  sparkle: Handle<TextureData> | null,
  tiles: Array<Handle<TextureData>>,
  sfxSwap: Handle<AudioClipData> | null,
  sfxMatch: Handle<AudioClipData> | null,
  sfxLand: Handle<AudioClipData> | null
}

interface SwapInfo {
  colA: number,
  rowA: number,
  colB: number,
  rowB: number,
  entityA: Entity,
  entityB: Entity,
  elapsed: number,
  duration: number
}

interface BoardState {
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

const AssetsRes = defineResource<Match3Assets>("Match3Assets", () => ({
  background: null,
  cursorOpen: null,
  cursorClosed: null,
  sparkle: null,
  tiles: [],
  sfxSwap: null,
  sfxMatch: null,
  sfxLand: null
}));

const BoardRes = defineResource<BoardState>("Match3Board", () => ({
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

function cellIndex(col: number, row: number): number {
  return row * GRID_COLS + col;
}

function cellWorldX(col: number): number {
  return BOARD_ORIGIN_X + col * TILE_STEP;
}

function cellWorldY(row: number): number {
  return BOARD_ORIGIN_Y + row * TILE_STEP;
}

function worldToCell(wx: number, wy: number): { col: number, row: number } | null {
  const col = Math.round((wx - BOARD_ORIGIN_X) / TILE_STEP);
  const row = Math.round((wy - BOARD_ORIGIN_Y) / TILE_STEP);
  if(col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return null;
  if(Math.abs(wx - cellWorldX(col)) > TILE_STEP * 0.48) return null;
  if(Math.abs(wy - cellWorldY(row)) > TILE_STEP * 0.48) return null;
  return { col, row };
}

function findMatches(kinds: Int32Array): number[] {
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

function populateFreshBoard(commands: Commands, board: BoardState, assets: Match3Assets): void {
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

function spawnSparkleBurst(commands: Commands, assets: Match3Assets, wx: number, wy: number): void {
  if(!assets.sparkle) return;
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

function beginSwap(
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
  if(!entityA || !entityB) return;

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

  if(assets.sfxSwap) {
    commands.spawn(AudioPlayer({ clip: assets.sfxSwap, bus: AudioBus.Sfx, mode: "despawn", volume: 0.8 }));
  }
}

class Match3Feature extends Feature {
  static override readonly requires = [
    TransformFeature,
    AssetFeature,
    InputFeature,
    RenderFeature,
    AudioFeature,
    UiFeature,
    AnimationFeature,
    DiagnosticsFeature
  ];

  build(game: Game): void {
    const setupScene = system(
      {
        commands: Commands,
        assetServer: AssetServer,
        assets: mut(AssetsRes),
        board: mut(BoardRes)
      },
      ({ commands, assetServer, assets, board }) => {
        // Load Kenney 2D PNG sprites
        assets.background = assetServer.load(Texture, "sprites/background.png");
        assets.cursorOpen = assetServer.load(Texture, "sprites/cursor-hand-open.png");
        assets.cursorClosed = assetServer.load(Texture, "sprites/cursor-hand-closed.png");
        assets.sparkle = assetServer.load(Texture, "sprites/sparkle.png");
        assets.tiles = [
          assetServer.load(Texture, "sprites/tile-gem.png"),
          assetServer.load(Texture, "sprites/tile-grass.png"),
          assetServer.load(Texture, "sprites/tile-kenney.png"),
          assetServer.load(Texture, "sprites/tile-spikes.png"),
          assetServer.load(Texture, "sprites/tile-godot.png")
        ];

        // Load Kenney WAV sound effects
        assets.sfxSwap = assetServer.load(AudioClip, "audio/tile-swap.wav");
        assets.sfxMatch = assetServer.load(AudioClip, "audio/tile-match.wav");
        assets.sfxLand = assetServer.load(AudioClip, "audio/tile-land.wav");

        // 2D orthographic camera (1 world unit = 1 logical pixel)
        commands.spawn(
          Camera2D({ zoom: 1, clearColor: Color.srgb(0.08, 0.1, 0.16) }),
          Transform.fromXYZ(0, 0, 10)
        );

        // Fullscreen Kenney background
        commands.spawn(
          Transform.fromXYZ(0, 0, -5),
          Sprite({ texture: assets.background, width: 1280, height: 720, color: Color.white() })
        );

        // Custom Kenney hand cursor sprite
        commands.spawn(
          CursorSprite,
          Transform.fromXYZ(cellWorldX(board.cursorCol) + 18, cellWorldY(board.cursorRow) - 18, 9),
          Sprite({ texture: assets.cursorOpen, width: 36, height: 36, color: Color.white() })
        );

        // Initial 8x8 tile board
        populateFreshBoard(commands, board, assets);

        // Left HUD Panel
        const panel = commands.spawn(
          UiNode({
            direction: "column",
            width: 260,
            left: 24,
            top: 24,
            padding: uiEdges(18),
            gap: 10
          }),
          BackgroundColor({ color: Color.srgb(0.06, 0.09, 0.16, 0.88) }),
          Border({ color: Color.srgb(0.32, 0.78, 0.96, 0.85), width: 2 })
        );

        commands.spawn(
          ChildOf(panel),
          UiNode({ height: 26 }),
          UiText({ text: "KENNEY MATCH-3", fontSize: 18, color: Color.hex(0x38bdf8) })
        );

        commands.spawn(
          ChildOf(panel),
          ScoreHud,
          UiNode({ height: 22 }),
          UiText({ text: "SCORE: 0   BEST: 0", fontSize: 14, color: Color.white() })
        );

        commands.spawn(
          ChildOf(panel),
          ComboHud,
          UiNode({ height: 22 }),
          UiText({ text: "COMBO: x0", fontSize: 14, color: Color.hex(0xfacc15) })
        );

        commands.spawn(
          ChildOf(panel),
          MovesHud,
          UiNode({ height: 22 }),
          UiText({ text: "MOVES: 0", fontSize: 14, color: Color.srgb(0.8, 0.88, 0.96) })
        );

        // Bottom-left controls hint
        commands.spawn(
          UiNode({
            width: 260,
            height: 76,
            left: 24,
            bottom: 24,
            padding: uiEdges(10, 14),
            justify: "center"
          }),
          BackgroundColor({ color: Color.srgb(0.06, 0.09, 0.16, 0.82) }),
          Border({ color: Color.srgb(0.28, 0.4, 0.56, 0.7), width: 1 }),
          UiText({
            text: "CLICK/DRAG OR ARROWS+SPACE\nR: NEW BOARD  |  ESC: QUIT",
            fontSize: 12,
            color: Color.srgb(0.78, 0.86, 0.94)
          })
        );
      }
    ).named("Match3::setupScene");

    const handleInput = system(
      {
        keyboard: Keyboard,
        mouse: Mouse,
        platform: PlatformResource,
        board: mut(BoardRes),
        assets: AssetsRes,
        commands: Commands,
        cursors: query({ tf: mut(Transform), sprite: mut(Sprite) }).where(CursorSprite)
      },
      ({ keyboard, mouse, platform, board, assets, commands, cursors }) => {
        if(keyboard.justPressed(ScanCode.Escape)) {
          platform.application.requestQuit();
          return;
        }
        if(keyboard.justPressed(ScanCode.KeyR)) {
          populateFreshBoard(commands, board, assets);
          return;
        }

        const wx = mouse.logicalX - platform.windowing.width * 0.5;
        const wy = platform.windowing.height * 0.5 - mouse.logicalY;
        const hovered = worldToCell(wx, wy);

        if(hovered) {
          board.cursorCol = hovered.col;
          board.cursorRow = hovered.row;
        }

        // Update Kenney hand cursor position & open/closed state
        const cursor = cursors.first();
        if(cursor) {
          const [, { tf, sprite }] = cursor;
          tf.position.x = cellWorldX(board.cursorCol) + 22;
          tf.position.y = cellWorldY(board.cursorRow) - 22;
          const holding = mouse.down(MouseButton.Left) || board.selectedCol >= 0;
          const tex = holding ? assets.cursorClosed : assets.cursorOpen;
          if(tex) sprite.texture = tex;
        }

        if(board.phase !== "idle") return;

        // Keyboard navigation
        if(keyboard.justPressed(ScanCode.ArrowLeft) || keyboard.justPressed(ScanCode.KeyA)) {
          board.cursorCol = Math.max(0, board.cursorCol - 1);
        }
        if(keyboard.justPressed(ScanCode.ArrowRight) || keyboard.justPressed(ScanCode.KeyD)) {
          board.cursorCol = Math.min(GRID_COLS - 1, board.cursorCol + 1);
        }
        if(keyboard.justPressed(ScanCode.ArrowUp) || keyboard.justPressed(ScanCode.KeyW)) {
          board.cursorRow = Math.min(GRID_ROWS - 1, board.cursorRow + 1);
        }
        if(keyboard.justPressed(ScanCode.ArrowDown) || keyboard.justPressed(ScanCode.KeyS)) {
          board.cursorRow = Math.max(0, board.cursorRow - 1);
        }

        function selectOrSwap(col: number, row: number): void {
          if(board.selectedCol === -1) {
            board.selectedCol = col;
            board.selectedRow = row;
            return;
          }
          if(board.selectedCol === col && board.selectedRow === row) {
            board.selectedCol = -1;
            board.selectedRow = -1;
            return;
          }
          const dist = Math.abs(board.selectedCol - col) + Math.abs(board.selectedRow - row);
          if(dist === 1) {
            beginSwap(board, assets, commands, board.selectedCol, board.selectedRow, col, row);
          } else {
            board.selectedCol = col;
            board.selectedRow = row;
          }
        }

        if(keyboard.justPressed(ScanCode.Space) || keyboard.justPressed(ScanCode.Enter)) {
          selectOrSwap(board.cursorCol, board.cursorRow);
        }

        // Mouse click / drag swap
        if(mouse.justPressed(MouseButton.Left) && hovered) {
          board.dragStartCol = hovered.col;
          board.dragStartRow = hovered.row;
          selectOrSwap(hovered.col, hovered.row);
        } else if(mouse.down(MouseButton.Left) && board.dragStartCol >= 0 && hovered) {
          const dc = hovered.col - board.dragStartCol;
          const dr = hovered.row - board.dragStartRow;
          if(Math.abs(dc) + Math.abs(dr) === 1) {
            const sc = board.dragStartCol;
            const sr = board.dragStartRow;
            board.dragStartCol = -1;
            board.dragStartRow = -1;
            beginSwap(board, assets, commands, sc, sr, hovered.col, hovered.row);
          }
        } else if(mouse.justReleased(MouseButton.Left)) {
          board.dragStartCol = -1;
          board.dragStartRow = -1;
        }
      }
    ).named("Match3::handleInput");

    const stepBoard = system(
      {
        time: Time,
        board: mut(BoardRes),
        assets: AssetsRes,
        commands: Commands,
        tiles: query({ tile: mut(Tile), tf: mut(Transform), sprite: mut(Sprite) }),
        scoreTexts: query({ text: mut(UiText) }).where(ScoreHud),
        comboTexts: query({ text: mut(UiText) }).where(ComboHud),
        movesTexts: query({ text: mut(UiText) }).where(MovesHud)
      },
      ({ time, board, assets, commands, tiles, scoreTexts, comboTexts, movesTexts }) => {
        const dt = Math.min(time.delta, 0.05);
        const tileByEntity = new Map<Entity, { tile: ReturnType<typeof Tile> extends never ? never : any, tf: any, sprite: any }>();
        for(const [ent, row] of tiles) {
          tileByEntity.set(ent, row);
        }

        if(board.phase === "swapping" || board.phase === "reverting") {
          const sw = board.swap;
          if(!sw) {
            board.phase = "idle";
          } else {
            sw.elapsed += dt;
            const rawT = Math.min(1, sw.elapsed / sw.duration);
            const t = Ease.outCubic(rawT);
            const ax0 = cellWorldX(sw.colA);
            const ay0 = cellWorldY(sw.rowA);
            const bx0 = cellWorldX(sw.colB);
            const by0 = cellWorldY(sw.rowB);

            const recA = tileByEntity.get(sw.entityA);
            const recB = tileByEntity.get(sw.entityB);
            if(recA && recB) {
              if(board.phase === "swapping") {
                recA.tf.position.x = ax0 + (bx0 - ax0) * t;
                recA.tf.position.y = ay0 + (by0 - ay0) * t;
                recB.tf.position.x = bx0 + (ax0 - bx0) * t;
                recB.tf.position.y = by0 + (ay0 - by0) * t;
              } else {
                recA.tf.position.x = bx0 + (ax0 - bx0) * t;
                recA.tf.position.y = by0 + (ay0 - by0) * t;
                recB.tf.position.x = ax0 + (bx0 - ax0) * t;
                recB.tf.position.y = ay0 + (by0 - ay0) * t;
              }
            }

            if(rawT >= 1) {
              const idxA = cellIndex(sw.colA, sw.rowA);
              const idxB = cellIndex(sw.colB, sw.rowB);
              if(board.phase === "swapping") {
                // Tentatively commit swap in grid
                const tmpEnt = board.grid[idxA]!;
                board.grid[idxA] = board.grid[idxB]!;
                board.grid[idxB] = tmpEnt;
                const tmpKind = board.kinds[idxA]!;
                board.kinds[idxA] = board.kinds[idxB]!;
                board.kinds[idxB] = tmpKind;

                const matches = findMatches(board.kinds);
                if(matches.length > 0) {
                  board.moves++;
                  if(recA) {
                    recA.tile.col = sw.colB;
                    recA.tile.row = sw.rowB;
                    recA.tile.targetX = bx0;
                    recA.tile.targetY = by0;
                  }
                  if(recB) {
                    recB.tile.col = sw.colA;
                    recB.tile.row = sw.rowA;
                    recB.tile.targetX = ax0;
                    recB.tile.targetY = ay0;
                  }
                  board.swap = null;
                  board.clearingCells = matches;
                  board.phase = "clearing";
                  board.phaseTimer = 0;
                  board.combo = 1;
                  if(assets.sfxMatch) {
                    commands.spawn(AudioPlayer({ clip: assets.sfxMatch, bus: AudioBus.Sfx, mode: "despawn", volume: 0.85, pitch: 1.0 }));
                  }
                } else {
                  // Revert swap in grid
                  board.grid[idxB] = board.grid[idxA]!;
                  board.grid[idxA] = tmpEnt;
                  board.kinds[idxB] = board.kinds[idxA]!;
                  board.kinds[idxA] = tmpKind;
                  sw.elapsed = 0;
                  board.phase = "reverting";
                  if(assets.sfxSwap) {
                    commands.spawn(AudioPlayer({ clip: assets.sfxSwap, bus: AudioBus.Sfx, mode: "despawn", volume: 0.5, pitch: 0.75 }));
                  }
                }
              } else {
                board.swap = null;
                board.phase = "idle";
              }
            }
          }
        } else if(board.phase === "clearing") {
          board.phaseTimer += dt;
          const duration = 0.22;
          const t = Math.min(1, board.phaseTimer / duration);
          const s = Math.max(0.01, 1 - Ease.inBack(t));

          for(const idx of board.clearingCells) {
            const ent = board.grid[idx];
            if(!ent) continue;
            const rec = tileByEntity.get(ent);
            if(rec) {
              rec.tf.scale.set(s, s, 1);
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
              if(ent) commands.despawn(ent);
              board.grid[idx] = null;
              board.kinds[idx] = -1;
            }
            board.clearingCells = [];

            // Collapse columns down and spawn replacement tiles above
            for(let c = 0; c < GRID_COLS; c++) {
              let writeRow = 0;
              for(let r = 0; r < GRID_ROWS; r++) {
                const idx = cellIndex(c, r);
                const ent = board.grid[idx];
                if(ent) {
                  if(writeRow !== r) {
                    const dstIdx = cellIndex(c, writeRow);
                    board.grid[dstIdx] = ent;
                    board.kinds[dstIdx] = board.kinds[idx]!;
                    board.grid[idx] = null;
                    board.kinds[idx] = -1;
                    const rec = tileByEntity.get(ent);
                    if(rec) {
                      rec.tile.row = writeRow;
                      rec.tile.targetY = cellWorldY(writeRow);
                    }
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
            if(assets.sfxLand) {
              commands.spawn(AudioPlayer({ clip: assets.sfxLand, bus: AudioBus.Sfx, mode: "despawn", volume: 0.45 }));
            }
            const nextMatches = findMatches(board.kinds);
            if(nextMatches.length > 0) {
              board.combo++;
              board.clearingCells = nextMatches;
              board.phase = "clearing";
              board.phaseTimer = 0;
              if(assets.sfxMatch) {
                const pitch = Math.min(1.6, 1.0 + (board.combo - 1) * 0.12);
                commands.spawn(AudioPlayer({ clip: assets.sfxMatch, bus: AudioBus.Sfx, mode: "despawn", volume: 0.9, pitch }));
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
    ).named("Match3::stepBoard");

    const updateSparklesAndGizmos = system(
      {
        time: Time,
        board: BoardRes,
        commands: Commands,
        gizmos: mut(Gizmos),
        sparkles: query({ sp: mut(Sparkle), tf: mut(Transform), sprite: mut(Sprite) })
      },
      ({ time, board, commands, gizmos, sparkles }) => {
        const dt = Math.min(time.delta, 0.05);
        for(const [ent, { sp, tf, sprite }] of sparkles) {
          sp.age += dt;
          if(sp.age >= sp.lifetime) {
            commands.despawn(ent);
            continue;
          }
          tf.position.x += sp.vx * dt;
          tf.position.y += sp.vy * dt;
          const u = 1 - sp.age / sp.lifetime;
          tf.scale.set(u, u, 1);
          sprite.color.a = u;
        }

        // Crisp board frame & cursor highlight gizmos
        const halfW = (GRID_COLS * TILE_STEP) * 0.5 + 8;
        const halfH = (GRID_ROWS * TILE_STEP) * 0.5 + 8;
        const cx = BOARD_ORIGIN_X + (GRID_COLS - 1) * TILE_STEP * 0.5;
        const cy = BOARD_ORIGIN_Y + (GRID_ROWS - 1) * TILE_STEP * 0.5;
        const frameColor = Color.srgb(0.32, 0.78, 0.96, 0.7);
        const tl = new Vec3(cx - halfW, cy + halfH, 5);
        const tr = new Vec3(cx + halfW, cy + halfH, 5);
        const br = new Vec3(cx + halfW, cy - halfH, 5);
        const bl = new Vec3(cx - halfW, cy - halfH, 5);
        gizmos.line(tl, tr, frameColor);
        gizmos.line(tr, br, frameColor);
        gizmos.line(br, bl, frameColor);
        gizmos.line(bl, tl, frameColor);

        // Selected tile ring
        if(board.selectedCol >= 0 && board.selectedRow >= 0) {
          gizmos.circle(
            new Vec3(cellWorldX(board.selectedCol), cellWorldY(board.selectedRow), 7),
            TILE_SIZE * 0.54,
            Color.hex(0xfacc15)
          );
        }
      }
    ).named("Match3::updateSparklesAndGizmos");

    game
      .insertResource(AssetsRes)
      .insertResource(BoardRes)
      .addSystem(Startup, setupScene)
      .addSystem(Update, handleInput)
      .addSystem(Update, stepBoard)
      .addSystem(Update, updateSparklesAndGizmos);
  }
}

export default createGame()
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(RenderFeature)
  .use(AudioFeature)
  .use(UiFeature)
  .use(AnimationFeature)
  .use(DiagnosticsFeature)
  .use(Match3Feature);
