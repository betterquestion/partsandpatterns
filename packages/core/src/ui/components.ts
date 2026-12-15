import { defineEvent } from "../app/index.ts";
import {
  bool,
  color,
  Component,
  f32,
  handle,
  i32,
  managed,
  type Entity
} from "../ecs/index.ts";
import type { TextureData } from "../render/index.ts";
import type { FontData, UiFontStyle, UiVerticalAlign } from "./font.ts";

export type UiVal = number | "auto" | `${number}%`;
export type UiDisplay = "flex" | "none";
export type UiFlexDirection = "row" | "column";
export type UiJustify = "start" | "center" | "end" | "space-between" | "space-around";
export type UiAlign = "start" | "center" | "end" | "stretch";
export type UiPositionType = "relative" | "absolute";
export type UiOverflow = "visible" | "clip";
export type UiTextAlign = "left" | "center" | "right";
export type UiInteractionState = "none" | "hovered" | "pressed";

export interface UiEdges {
  readonly top: number,
  readonly right: number,
  readonly bottom: number,
  readonly left: number
}

export function uiEdges(all: number): UiEdges;
export function uiEdges(vertical: number, horizontal: number): UiEdges;
export function uiEdges(top: number, right: number, bottom: number, left: number): UiEdges;
export function uiEdges(a: number, b?: number, c?: number, d?: number): UiEdges {
  if(b === undefined) return { top: a, right: a, bottom: a, left: a };
  if(c === undefined) return { top: a, right: b, bottom: a, left: b };
  return { top: a, right: b, bottom: c, left: d ?? b };
}

const ZERO_EDGES: UiEdges = { top: 0, right: 0, bottom: 0, left: 0 };

export const ComputedLayout = Component.Struct("ComputedLayout", {
  x: f32(0),
  y: f32(0),
  width: f32(0),
  height: f32(0),
  clipX: f32(0),
  clipY: f32(0),
  clipWidth: f32(0),
  clipHeight: f32(0),
  visible: bool(true)
});

export const UiNode = Component.Struct(
  "UiNode",
  {
    display: managed<UiDisplay>(() => "flex"),
    direction: managed<UiFlexDirection>(() => "column"),
    justify: managed<UiJustify>(() => "start"),
    align: managed<UiAlign>(() => "stretch"),
    width: managed<UiVal>(() => "auto"),
    height: managed<UiVal>(() => "auto"),
    minWidth: f32(0),
    minHeight: f32(0),
    padding: managed<UiEdges>(() => ZERO_EDGES),
    margin: managed<UiEdges>(() => ZERO_EDGES),
    gap: f32(0),
    flexGrow: f32(0),
    flexShrink: f32(1),
    positionType: managed<UiPositionType>(() => "relative"),
    left: managed<UiVal>(() => "auto"),
    top: managed<UiVal>(() => "auto"),
    right: managed<UiVal>(() => "auto"),
    bottom: managed<UiVal>(() => "auto"),
    overflow: managed<UiOverflow>(() => "visible"),
    zIndex: i32(0)
  },
  {
    requires: [() => ComputedLayout()]
  }
);

export const BackgroundColor = Component.Struct("BackgroundColor", {
  color: color(0, 0, 0, 0)
});

export const Border = Component.Struct("Border", {
  color: color(1, 1, 1, 1),
  width: f32(1)
});

export const UiImage = Component.Struct("UiImage", {
  texture: handle<TextureData>(),
  color: color(1, 1, 1, 1)
});

export const UiText = Component.Struct("UiText", {
  text: managed<string>(() => ""),
  font: handle<FontData>(),
  fontSize: f32(16),
  fontStyle: managed<UiFontStyle>(() => "normal"),
  color: color(1, 1, 1, 1),
  align: managed<UiTextAlign>(() => "left"),
  verticalAlign: managed<UiVerticalAlign>(() => "center"),
  wrap: bool(false)
});

export const Interaction = Component.Struct("Interaction", {
  state: managed<UiInteractionState>(() => "none"),
  focusable: bool(true),
  focused: bool(false)
});

// ---------------------------------------------------------------------------
// UI Events
// ---------------------------------------------------------------------------

export interface UiPointerEvent {
  readonly entity: Entity,
  readonly x: number,
  readonly y: number
}

export interface UiFocusEvent {
  readonly previous: Entity | null,
  readonly current: Entity | null
}

export const PointerEnter = defineEvent<UiPointerEvent>("Ui::PointerEnter");
export const PointerLeave = defineEvent<UiPointerEvent>("Ui::PointerLeave");
export const Click = defineEvent<UiPointerEvent>("Ui::Click");
export const FocusChanged = defineEvent<UiFocusEvent>("Ui::FocusChanged");
