import { fiber, Fibers, fiberSlot, system } from "partsandpatterns/app";
import { Assets } from "partsandpatterns/assets";
import { Commands, mut, optional, query } from "partsandpatterns/ecs";
import { axis2D, createActionResource, defineActions, digital, ScanCode } from "partsandpatterns/input";
import { Color } from "partsandpatterns/math";
import { Sprite, Texture } from "partsandpatterns/render";
import { FixedTime } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
import { ARENA_HALF_H, ARENA_HALF_W, Dashing, Player, Velocity2D } from "./components.ts";
import { makeShipTexture } from "./textures.ts";

// ---------------------------------------------------------------------------
// Actions (WASD / Arrow keys / LeftStick for 2D movement, Space for Fiber dash)
// ---------------------------------------------------------------------------

const actions = defineActions({
  move: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: "LeftStick"
  }),
  dash: digital(ScanCode.Space, ScanCode.ShiftLeft)
});

export const PlayerActions = createActionResource("PlayerActions", actions);
const DashSlot = fiberSlot({ onConflict: "ignore" });
const DashFiber = fiber(function* (ctx) {
  ctx.hold(Dashing);
  yield* ctx.wait(0.22);
}, "Dash");

export const setupPlayer = system(
  { textures: Assets(Texture), commands: Commands },
  ({ textures, commands }) => {
    const shipTex = textures.add(makeShipTexture());

    // Player sprite (Z = 10 — renders on top of background, gems, and drones)
    commands.spawn(
      Player(),
      Velocity2D({ vx: 0, vy: 0, facingX: 1, facingY: 0 }),
      Sprite({
        texture: shipTex,
        width: 58,
        height: 58,
        color: Color.white()
      }),
      Transform.fromXYZ(0, 0, 10)
    );
  }
).named("Sprites2D::setupPlayer");

export const playerControl = system(
  {
    input: PlayerActions,
    fibers: Fibers,
    players: query({
      t: mut(Transform),
      v: mut(Velocity2D),
      sp: mut(Sprite),
      dashing: optional(Dashing)
    }).where(Player)
  },
  ({ input, fibers, players }) => {
    const move = input.vec2("move");
    const wantsDash = input.pressed("dash");

    for(const { $entity: entity, t, v, sp, dashing } of players) {
      const isDashing = dashing !== undefined;
      if(Math.hypot(move.x, move.y) > 0.05) {
        const len = Math.hypot(move.x, move.y);
        v.facingX = move.x / len;
        v.facingY = move.y / len;
      }

      if(wantsDash) {
        fibers.spawn(DashFiber, { entity, slot: DashSlot });
      }

      const speed = isDashing ? 680 : 280;
      if(isDashing) {
        v.vx = v.facingX * speed;
        v.vy = v.facingY * speed;
        sp.color.r = 1;
        sp.color.g = 0.92;
        sp.color.b = 0.45;
        t.scale.set(1.22, 0.86, 1);
      } else {
        v.vx = move.x * speed;
        v.vy = move.y * speed;
        sp.color.r = 1;
        sp.color.g = 1;
        sp.color.b = 1;
        t.scale.set(1, 1, 1);
      }
    }
  }
).named("Sprites2D::playerControl");

export const fixedMove = system(
  {
    fixed: FixedTime,
    players: query({ t: mut(Transform), v: Velocity2D }).where(Player)
  },
  ({ fixed, players }) => {
    const dt = fixed.dt;
    for(const { t, v } of players) {
      const nx = Math.max(-ARENA_HALF_W, Math.min(ARENA_HALF_W, t.position.x + v.vx * dt));
      const ny = Math.max(-ARENA_HALF_H, Math.min(ARENA_HALF_H, t.position.y + v.vy * dt));
      t.position.set(nx, ny, 10);
    }
  }
).named("Sprites2D::fixedMove");
