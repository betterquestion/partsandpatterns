import { createGame, fiber, Fibers, fiberSlot, FixedUpdate, Startup, system, Update } from "sdl-ts/app";
import { AssetPlugin, Assets } from "sdl-ts/assets";
import { DiagnosticsPlugin, Gizmos } from "sdl-ts/diagnostics";
import { Commands, Component, f32, mut, optional, query } from "sdl-ts/ecs";
import { axis2D, createActionResource, defineActions, digital, InputPlugin, Keyboard, ScanCode } from "sdl-ts/input";
import { Color, Quat } from "sdl-ts/math";
import { PlatformResource } from "sdl-ts/platform";
import { Camera2D, RenderPlugin, Sprite, Texture, type TextureData } from "sdl-ts/render";
import { FixedTime, Time } from "sdl-ts/time";
import { GlobalTransform, Transform, TransformPlugin } from "sdl-ts/transform";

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

const PlayerActions = createActionResource("PlayerActions", actions);
const DashSlot = fiberSlot({ onConflict: "ignore" });
const Dashing = Component.Tag("Dashing");
const DashFiber = fiber(function* (ctx) {
  ctx.hold(Dashing);
  yield* ctx.wait(0.22);
}, "Dash");

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

const Player = Component.Tag("Player");

const Velocity2D = Component.Struct("Velocity2D", {
  vx: f32(0),
  vy: f32(0),
  facingX: f32(1),
  facingY: f32(0)
});

const Orbiter2D = Component.Struct("Orbiter2D", {
  centerX: f32(0),
  centerY: f32(0),
  radiusX: f32(120),
  radiusY: f32(120),
  speed: f32(1),
  phase: f32(0)
});

const Gem = Component.Struct("Gem", {
  baseX: f32(0),
  baseY: f32(0),
  phase: f32(0)
});

const ARENA_HALF_W = 540;
const ARENA_HALF_H = 290;

// ---------------------------------------------------------------------------
// Procedural RGBA8 Sprite Textures
// ---------------------------------------------------------------------------

function makeTileTexture(size = 64): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const border = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      const inner = x === 3 || y === 3 || x === size - 4 || y === size - 4;
      const checker = ((x >> 4) + (y >> 4)) % 2 === 0;
      if(border) {
        pixels[idx] = 48;
        pixels[idx + 1] = 66;
        pixels[idx + 2] = 98;
        pixels[idx + 3] = 255;
      } else if(inner) {
        pixels[idx] = 32;
        pixels[idx + 1] = 45;
        pixels[idx + 2] = 70;
        pixels[idx + 3] = 255;
      } else {
        pixels[idx] = checker ? 24 : 20;
        pixels[idx + 1] = checker ? 33 : 28;
        pixels[idx + 2] = checker ? 52 : 44;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}

function makeShipTexture(size = 64): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const dist = Math.hypot(nx, ny);
      const manhattan = Math.abs(nx) + Math.abs(ny);
      if(manhattan < 0.88) {
        const core = dist < 0.34;
        const rim = manhattan > 0.72;
        if(core) {
          pixels[idx] = 255;
          pixels[idx + 1] = 248;
          pixels[idx + 2] = 210;
          pixels[idx + 3] = 255;
        } else if(rim) {
          pixels[idx] = 56;
          pixels[idx + 1] = 189;
          pixels[idx + 2] = 248;
          pixels[idx + 3] = 255;
        } else {
          pixels[idx] = 14;
          pixels[idx + 1] = 132;
          pixels[idx + 2] = 212;
          pixels[idx + 3] = 255;
        }
      } else {
        pixels[idx] = 18;
        pixels[idx + 1] = 28;
        pixels[idx + 2] = 48;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}

function makeGemTexture(size = 48): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const facet = Math.max(Math.abs(nx), Math.abs(ny));
      const highlight = nx < 0 && ny < 0;
      if(facet < 0.76) {
        pixels[idx] = highlight ? 253 : 234;
        pixels[idx + 1] = highlight ? 224 : 179;
        pixels[idx + 2] = highlight ? 115 : 32;
        pixels[idx + 3] = 255;
      } else {
        pixels[idx] = 161;
        pixels[idx + 1] = 98;
        pixels[idx + 2] = 7;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}

function makeDroneTexture(size = 48): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const dist = Math.hypot(nx, ny);
      if(dist < 0.35) {
        pixels[idx] = 254;
        pixels[idx + 1] = 202;
        pixels[idx + 2] = 202;
        pixels[idx + 3] = 255;
      } else if(dist < 0.78) {
        pixels[idx] = 239;
        pixels[idx + 1] = 68;
        pixels[idx + 2] = 68;
        pixels[idx + 3] = 255;
      } else {
        pixels[idx] = 127;
        pixels[idx + 1] = 29;
        pixels[idx + 2] = 29;
        pixels[idx + 3] = 255;
      }
    }
  }
  return { width: size, height: size, pixels };
}

function drawCircleXY(
  gizmos: { line(a: [number, number, number], b: [number, number, number], c: Color): unknown },
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  color: Color,
  segments = 24
): void {
  const step = (Math.PI * 2) / segments;
  for(let i = 0; i < segments; i++) {
    const a0 = i * step;
    const a1 = (i + 1) * step;
    gizmos.line(
      [cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, cz],
      [cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, cz],
      color
    );
  }
}

const playerControl = system(
  {
    kb: Keyboard,
    platform: PlatformResource,
    input: PlayerActions.token,
    fibers: Fibers,
    players: query({
      t: mut(Transform),
      v: mut(Velocity2D),
      sp: mut(Sprite),
      dashing: optional(Dashing)
    }).where(Player)
  },
  ({ kb, platform, input, fibers, players }) => {
    if(kb.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
      return;
    }
    const move = input.vec2("move");
    const wantsDash = input.pressed("dash");

    for(const [entity, { t, v, sp, dashing }] of players) {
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

const animateSprites = system(
  {
    time: Time,
    orbiters: query({ o: Orbiter2D, t: mut(Transform) }),
    gems: query({ g: Gem, t: mut(Transform) })
  },
  ({ time, orbiters, gems }) => {
    const elapsed = time.elapsed;
    for(const [, { o, t }] of orbiters) {
      const angle = o.phase + elapsed * o.speed;
      t.position.set(
        o.centerX + Math.cos(angle) * o.radiusX,
        o.centerY + Math.sin(angle) * o.radiusY,
        4
      );
      const q = Quat.fromAxisAngle([0, 0, 1], angle * 1.5);
      t.rotation.set(q.x, q.y, q.z, q.w);
    }

    for(const [, { g, t }] of gems) {
      const bob = Math.sin(elapsed * 2.6 + g.phase) * 8;
      const spin = Math.sin(elapsed * 1.4 + g.phase) * 0.28;
      t.position.set(g.baseX, g.baseY + bob, 0);
      const q = Quat.fromAxisAngle([0, 0, 1], spin);
      t.rotation.set(q.x, q.y, q.z, q.w);
    }
  }
).named("Sprites2D::animate").after(playerControl);

const drawGizmos = system(
  {
    time: Time,
    gizmos: Gizmos,
    players: query({ gt: GlobalTransform, v: Velocity2D }).where(Player),
    orbiters: query({ o: Orbiter2D })
  },
  ({ time, gizmos, players, orbiters }) => {
    // Arena frame
    gizmos.rect([0, 0, 20], ARENA_HALF_W * 2, ARENA_HALF_H * 2, Color.hex(0x38bdf8));

    // Orbit paths for drones
    const orbitColor = Color.linear(0.85, 0.25, 0.3, 0.55);
    for(const [, { o }] of orbiters) {
      const segments = 48;
      const step = (Math.PI * 2) / segments;
      for(let i = 0; i < segments; i++) {
        const a0 = i * step;
        const a1 = (i + 1) * step;
        gizmos.line(
          [o.centerX + Math.cos(a0) * o.radiusX, o.centerY + Math.sin(a0) * o.radiusY, 2],
          [o.centerX + Math.cos(a1) * o.radiusX, o.centerY + Math.sin(a1) * o.radiusY, 2],
          orbitColor
        );
      }
    }

    // Player pulse ring & facing ray
    const pulse = 42 + Math.sin(time.elapsed * 4) * 5;
    for(const [, { gt, v }] of players) {
      const m = gt.matrix.data;
      const px = m[12]!;
      const py = m[13]!;
      drawCircleXY(gizmos, px, py, 20, pulse, Color.hex(0x38bdf8), 28);
      gizmos.line(
        [px, py, 20],
        [px + v.facingX * 68, py + v.facingY * 68, 20],
        Color.hex(0xfacc15)
      );
    }
  }
).named("Sprites2D::gizmos").after(animateSprites);

// ---------------------------------------------------------------------------
// Game Definition
// ---------------------------------------------------------------------------

export default createGame()
  .use(TransformPlugin)
  .use(AssetPlugin)
  .use(InputPlugin)
  .use(PlayerActions.plugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .addSystem(
    Startup,
    system(
      { textures: Assets(Texture), commands: Commands },
      ({ textures, commands }) => {
        const tileTex = textures.add(makeTileTexture());
        const shipTex = textures.add(makeShipTexture());
        const gemTex = textures.add(makeGemTexture());
        const droneTex = textures.add(makeDroneTexture());

        // Orthographic 2D camera (1 world unit = 1 pixel at zoom 1)
        commands.spawn(
          Camera2D({
            zoom: 1,
            clearColor: Color.srgb(0.05, 0.07, 0.12)
          }),
          Transform.fromXYZ(0, 0, 0)
        );

        // Background tile grid (Z = -10)
        const tileSize = 108;
        for(let gx = -4; gx <= 4; gx++) {
          for(let gy = -2; gy <= 2; gy++) {
            commands.spawn(
              Sprite({
                texture: tileTex,
                width: tileSize - 4,
                height: tileSize - 4,
                color: Color.white()
              }),
              Transform.fromXYZ(gx * tileSize, gy * tileSize, -10)
            );
          }
        }

        // Collectible gems arranged around the arena (Z = 0)
        const gemCoords: Array<[number, number]> = [
          [-380, 170],
          [380, 170],
          [-380, -170],
          [380, -170],
          [0, 210],
          [0, -210],
          [-230, 0],
          [230, 0]
        ];
        for(let i = 0; i < gemCoords.length; i++) {
          const [gx, gy] = gemCoords[i]!;
          commands.spawn(
            Sprite({
              texture: gemTex,
              width: 38,
              height: 38,
              color: Color.white()
            }),
            Transform.fromXYZ(gx, gy, 0),
            Gem({ baseX: gx, baseY: gy, phase: i * 0.85 })
          );
        }

        // Orbiting patrol drones (Z = 4)
        const drones: Array<{ cx: number, cy: number, rx: number, ry: number, speed: number, phase: number }> = [
          { cx: 0, cy: 0, rx: 280, ry: 150, speed: 1.1, phase: 0 },
          { cx: 0, cy: 0, rx: 280, ry: 150, speed: 1.1, phase: Math.PI },
          { cx: -280, cy: 0, rx: 110, ry: 110, speed: -1.65, phase: 0.5 },
          { cx: 280, cy: 0, rx: 110, ry: 110, speed: 1.65, phase: 2.1 }
        ];
        for(const d of drones) {
          commands.spawn(
            Sprite({
              texture: droneTex,
              width: 44,
              height: 44,
              color: Color.white()
            }),
            Transform.fromXYZ(d.cx + Math.cos(d.phase) * d.rx, d.cy + Math.sin(d.phase) * d.ry, 4),
            Orbiter2D({
              centerX: d.cx,
              centerY: d.cy,
              radiusX: d.rx,
              radiusY: d.ry,
              speed: d.speed,
              phase: d.phase
            })
          );
        }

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
    ).named("Sprites2D::setup")
  )
  .addSystem(Update, playerControl)
  .addSystem(
    FixedUpdate,
    system(
      {
        fixed: FixedTime,
        players: query({ t: mut(Transform), v: Velocity2D }).where(Player)
      },
      ({ fixed, players }) => {
        const dt = fixed.dt;
        for(const [, { t, v }] of players) {
          const nx = Math.max(-ARENA_HALF_W, Math.min(ARENA_HALF_W, t.position.x + v.vx * dt));
          const ny = Math.max(-ARENA_HALF_H, Math.min(ARENA_HALF_H, t.position.y + v.vy * dt));
          t.position.set(nx, ny, 10);
        }
      }
    ).named("Sprites2D::fixedMove")
  )
  .addSystem(Update, animateSprites)
  .addSystem(Update, drawGizmos);
