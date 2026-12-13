import type { AudioClipData } from "partsandpatterns/audio";
import { bool, Component, defineResource, f32, i32, type Handle } from "partsandpatterns/ecs";
import { axis2D, createActionResource, defineActions, digital, ScanCode } from "partsandpatterns/input";

export const TILE_SIZE = 10;
export const OUTER_HALF_X = 19.2;
export const OUTER_HALF_Z = 14.2;
export const INNER_HALF_X = 10.6;
export const INNER_HALF_Z = 5.6;

// Clockwise oval racing line waypoints around the 4x3 circuit
export const WAYPOINTS: ReadonlyArray<readonly [number, number]> = [
  [5, 10],
  [14.5, 10],
  [15.2, 6.5],
  [15.2, 0],
  [15.2, -6.5],
  [14.5, -10],
  [5, -10],
  [-5, -10],
  [-14.5, -10],
  [-15.2, -6.5],
  [-15.2, 0],
  [-15.2, 6.5],
  [-14.5, 10],
  [-5, 10]
];

export const Controls = createActionResource("RallyControls", defineActions({
  drive: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: "LeftStick"
  }),
  boost: digital(ScanCode.Space, ScanCode.ShiftLeft)
}));

export const Racer = Component.Struct("Racer", {
  id: i32(0),
  isPlayer: bool(false),
  speed: f32(0),
  yaw: f32(Math.PI * 0.5),
  steerAngle: f32(0),
  wheelSpin: f32(0),
  waypointIndex: i32(0),
  laneOffset: f32(0),
  targetSpeed: f32(15),
  lap: i32(1),
  progress: f32(0),
  passedHalfway: bool(false),
  skidCooldown: f32(0),
  impactCooldown: f32(0)
});

export const WheelPart = Component.Struct("WheelPart", {
  isFront: bool(false),
  racerId: i32(0)
});

export const PlayerEngineAudio = Component.Tag("PlayerEngineAudio");
export const RaceHudLine1 = Component.Tag("RaceHudLine1");
export const RaceHudLine2 = Component.Tag("RaceHudLine2");
export const RaceHudLine3 = Component.Tag("RaceHudLine3");

export interface RallyState {
  lapTime: number,
  bestLap: number,
  overheadCam: boolean,
  boostCharge: number,
  sfxImpact: Handle<AudioClipData> | null,
  sfxSkid: Handle<AudioClipData> | null
}

export const RallyStateRes = defineResource<RallyState>("RallyState", () => ({
  lapTime: 0,
  bestLap: 0,
  overheadCam: false,
  boostCharge: 1.0,
  sfxImpact: null,
  sfxSkid: null
}));
