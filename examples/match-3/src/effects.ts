import { system } from "partsandpatterns/app";
import { Gizmos } from "partsandpatterns/diagnostics";
import { Commands, mut, query } from "partsandpatterns/ecs";
import { Color, Vec3 } from "partsandpatterns/math";
import { Sprite } from "partsandpatterns/render";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { cellWorldX, cellWorldY } from "./board.ts";
import { stepBoard } from "./simulation.ts";
import {
  BOARD_ORIGIN_X,
  BOARD_ORIGIN_Y,
  BoardRes,
  GRID_COLS,
  GRID_ROWS,
  Sparkle,
  TILE_SIZE,
  TILE_STEP
} from "./state.ts";

export const updateSparklesAndGizmos = system(
  {
    time: Time,
    board: BoardRes,
    commands: Commands,
    gizmos: mut(Gizmos),
    sparkles: query({ sp: mut(Sparkle), tf: mut(Transform), sprite: mut(Sprite) })
  },
  ({ time, board, commands, gizmos, sparkles }) => {
    const dt = Math.min(time.delta, 0.05);
    for(const { $entity: ent, sp, tf, sprite } of sparkles) {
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
).named("Match3::updateSparklesAndGizmos").after(stepBoard);
