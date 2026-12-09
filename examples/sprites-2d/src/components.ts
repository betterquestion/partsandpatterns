import { Component, f32 } from "partsandpatterns/ecs";

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

export const Dashing = Component.Tag("Dashing");
export const Player = Component.Tag("Player");

export const Velocity2D = Component.Struct("Velocity2D", {
  vx: f32(0),
  vy: f32(0),
  facingX: f32(1),
  facingY: f32(0)
});

export const Orbiter2D = Component.Struct("Orbiter2D", {
  centerX: f32(0),
  centerY: f32(0),
  radiusX: f32(120),
  radiusY: f32(120),
  speed: f32(1),
  phase: f32(0)
});

export const Gem = Component.Struct("Gem", {
  baseX: f32(0),
  baseY: f32(0),
  phase: f32(0)
});

export const ARENA_HALF_W = 540;
export const ARENA_HALF_H = 290;
