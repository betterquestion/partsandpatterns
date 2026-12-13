import { system } from "partsandpatterns/app";
import { AssetServer } from "partsandpatterns/assets";
import { AudioClip } from "partsandpatterns/audio";
import { Commands, mut } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { Camera2D, Sprite, Texture } from "partsandpatterns/render";
import { ChildOf, Transform } from "partsandpatterns/transform";
import { BackgroundColor, Border, uiEdges, UiNode, UiText } from "partsandpatterns/ui";
import { cellWorldX, cellWorldY, populateFreshBoard } from "./board.ts";
import {
  AssetsRes,
  BoardRes,
  ComboHud,
  CursorSprite,
  MovesHud,
  ScoreHud
} from "./state.ts";

export const setupScene = system(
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
