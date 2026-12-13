import { system } from "partsandpatterns/app";
import { Commands, mut, query } from "partsandpatterns/ecs";
import { Keyboard, Mouse, MouseButton, ScanCode } from "partsandpatterns/input";
import { PlatformResource } from "partsandpatterns/platform";
import { Camera2D, Sprite } from "partsandpatterns/render";
import { GlobalTransform, Transform } from "partsandpatterns/transform";
import { beginSwap, cellWorldX, cellWorldY, populateFreshBoard, worldToCell } from "./board.ts";
import {
  AssetsRes,
  BoardRes,
  CursorSprite,
  GRID_COLS,
  GRID_ROWS
} from "./state.ts";

export const handleInput = system(
  {
    keyboard: Keyboard,
    mouse: Mouse,
    platform: PlatformResource,
    board: mut(BoardRes),
    assets: AssetsRes,
    commands: Commands,
    cameras: query({ cam: Camera2D, gt: GlobalTransform }),
    cursors: query({ tf: mut(Transform), sprite: mut(Sprite) }).where(CursorSprite)
  },
  ({ keyboard, mouse, platform, board, assets, commands, cameras, cursors }) => {
    if(keyboard.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
      return;
    }
    if(keyboard.justPressed(ScanCode.KeyR)) {
      populateFreshBoard(commands, board, assets);
      return;
    }

    const camEntry = cameras.first();
    const hovered = camEntry
      ? (() => {
        const [, { cam, gt }] = camEntry;
        const worldPos = Camera2D.screenToWorld(cam, gt, [mouse.logicalX, mouse.logicalY], platform.windowing);
        return worldToCell(worldPos.x, worldPos.y);
      })()
      : null;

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
      if(tex !== null) sprite.texture = tex;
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
