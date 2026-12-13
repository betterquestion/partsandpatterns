import type { AudioClipData } from "partsandpatterns/audio";
import { Component, defineResource, f32, managed, type Entity, type Handle } from "partsandpatterns/ecs";
import { axis2D, createActionResource, defineActions, digital, ScanCode } from "partsandpatterns/input";
import type { MeshData, StandardMaterialData } from "partsandpatterns/render";

export const Controls = createActionResource("IslandControls", defineActions({
  move: axis2D({
    wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
    arrows: { up: ScanCode.ArrowUp, down: ScanCode.ArrowDown, left: ScanCode.ArrowLeft, right: ScanCode.ArrowRight },
    stick: "LeftStick"
  }),
  jump: digital(ScanCode.Space)
}));

export const Player = Component.Tag("Player");
export const CharacterVisual = Component.Tag("CharacterVisual");
export const Coin = Component.Tag("Coin");
export const GoalFlag = Component.Tag("GoalFlag");

export const Limb = Component.Struct("Limb", {
  part: managed<"legL" | "legR" | "armL" | "armR" | "antenna">(() => "legL")
});

export const Cloud = Component.Struct("Cloud", {
  baseX: f32(0),
  baseY: f32(0),
  baseZ: f32(0),
  speed: f32(0.4),
  phase: f32(0)
});

export const HudCoins = Component.Tag("HudCoins");
export const HudStatus = Component.Tag("HudStatus");

export const PLAYER_SPAWN = [0, 1.6, 0.5] as const;
export const COIN_SPOTS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1.1, -1.6],
  [0, 1.9, -4.6],
  [3.2, 2.7, -6.4],
  [5.4, 3.5, -9.8],
  [1.8, 4.1, -12.6],
  [1.7, 5.1, -14.8],
  [-2.2, 4.9, -14.2],
  [-5.2, 5.8, -17.2],
  [-2.5, 6.7, -20.4],
  [0, 7.5, -23.2]
];

export interface CoinAssets {
  mesh: Handle<MeshData>,
  material: Handle<StandardMaterialData>
}

export interface IslandState {
  collectedCoins: Set<Entity>,
  coinAssets: CoinAssets | null,
  won: boolean,
  elapsed: number,
  facingYaw: number,
  cameraYaw: number,
  walkPhase: number,
  wasGrounded: boolean,
  jumpsLeft: number,
  jumpCooldown: number,
  sfxJump: Handle<AudioClipData> | null,
  sfxCoin: Handle<AudioClipData> | null,
  sfxLand: Handle<AudioClipData> | null,
  sfxFall: Handle<AudioClipData> | null,
  sfxWin: Handle<AudioClipData> | null
}

export const IslandStateRes = defineResource<IslandState>("IslandState", () => ({
  collectedCoins: new Set(),
  coinAssets: null,
  won: false,
  elapsed: 0,
  facingYaw: Math.PI,
  cameraYaw: 0,
  walkPhase: 0,
  wasGrounded: true,
  jumpsLeft: 2,
  jumpCooldown: 0,
  sfxJump: null,
  sfxCoin: null,
  sfxLand: null,
  sfxFall: null,
  sfxWin: null
}));
