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
import type { Color } from "../math/index.ts";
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
export type UiScrollAxis = "vertical" | "horizontal" | "both";
export type UiSliderOrientation = "horizontal" | "vertical";
export type UiProgressDirection = "left-to-right" | "right-to-left" | "bottom-to-top" | "top-to-bottom";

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
  focused: bool(false),
  disabled: bool(false)
});

export const UiInteractiveStyle = Component.Struct("UiInteractiveStyle", {
  hoverBackground: managed<Color | null>(() => null),
  pressedBackground: managed<Color | null>(() => null),
  focusedBackground: managed<Color | null>(() => null),
  disabledBackground: managed<Color | null>(() => null),
  hoverBorderColor: managed<Color | null>(() => null),
  pressedBorderColor: managed<Color | null>(() => null),
  focusedBorderColor: managed<Color | null>(() => null),
  disabledBorderColor: managed<Color | null>(() => null),
  hoverTextColor: managed<Color | null>(() => null),
  pressedTextColor: managed<Color | null>(() => null),
  focusedTextColor: managed<Color | null>(() => null),
  disabledTextColor: managed<Color | null>(() => null),
  focusRingColor: managed<Color | null>(() => null),
  /** Focus ring width in logical pixels. Negative inherits UiTheme.focusRingWidth; 0 disables the ring. */
  focusRingWidth: f32(-1),
  /** Outset offset from the node border box in logical pixels. */
  focusRingOffset: f32(0)
});

export const UiScroll = Component.Struct(
  "UiScroll",
  {
    scrollX: f32(0),
    scrollY: f32(0),
    axis: managed<UiScrollAxis>(() => "vertical"),
    wheelSpeed: f32(36),
    dragScroll: bool(true),
    showScrollbar: bool(true),
    scrollbarWidth: f32(8),
    scrollbarTrackColor: color(1, 1, 1, 0.12),
    scrollbarThumbColor: color(1, 1, 1, 0.45),
    scrollbarThumbHoverColor: color(1, 1, 1, 0.72),
    contentWidth: f32(0),
    contentHeight: f32(0),
    maxScrollX: f32(0),
    maxScrollY: f32(0)
  },
  {
    requires: [() => UiNode({ overflow: "clip" })]
  }
);

export const UiTextInput = Component.Struct(
  "UiTextInput",
  {
    value: managed<string>(() => ""),
    placeholder: managed<string>(() => ""),
    placeholderColor: color(0.6, 0.65, 0.72, 0.85),
    caretIndex: i32(0),
    selectionStart: i32(0),
    selectionColor: color(0.22, 0.56, 0.96, 0.45),
    caretColor: color(0.95, 0.97, 1, 1),
    maxLength: i32(0),
    password: bool(false),
    readOnly: bool(false),
    disabled: bool(false),
    font: handle<FontData>(),
    fontSize: f32(16),
    color: color(1, 1, 1, 1)
  },
  {
    requires: [() => UiNode({ overflow: "clip" }), () => Interaction()]
  }
);

export const UiSlider = Component.Struct(
  "UiSlider",
  {
    value: f32(0),
    min: f32(0),
    max: f32(1),
    step: f32(0),
    orientation: managed<UiSliderOrientation>(() => "horizontal"),
    disabled: bool(false),
    trackThickness: f32(6),
    thumbSize: f32(16),
    trackColor: color(0.22, 0.25, 0.32, 1),
    fillColor: color(0.22, 0.74, 0.97, 1),
    thumbColor: color(0.95, 0.97, 1, 1),
    thumbHoverColor: color(1, 1, 1, 1),
    thumbPressedColor: color(0.8, 0.92, 1, 1)
  },
  {
    requires: [() => UiNode(), () => Interaction()]
  }
);

export const UiCheckbox = Component.Struct(
  "UiCheckbox",
  {
    checked: bool(false),
    disabled: bool(false),
    boxSize: f32(18),
    boxColor: color(0.16, 0.19, 0.25, 1),
    checkedColor: color(0.22, 0.74, 0.97, 1),
    checkColor: color(0.06, 0.09, 0.14, 1),
    borderColor: color(0.45, 0.52, 0.62, 1),
    borderWidth: f32(2)
  },
  {
    requires: [() => UiNode(), () => Interaction()]
  }
);

export const UiToggle = Component.Struct(
  "UiToggle",
  {
    checked: bool(false),
    disabled: bool(false),
    trackWidth: f32(38),
    trackHeight: f32(20),
    offColor: color(0.25, 0.29, 0.36, 1),
    onColor: color(0.22, 0.74, 0.97, 1),
    knobColor: color(0.96, 0.98, 1, 1)
  },
  {
    requires: [() => UiNode(), () => Interaction()]
  }
);

export const UiProgressBar = Component.Struct(
  "UiProgressBar",
  {
    value: f32(0),
    min: f32(0),
    max: f32(1),
    trackColor: color(0.18, 0.21, 0.28, 1),
    fillColor: color(0.22, 0.74, 0.97, 1),
    direction: managed<UiProgressDirection>(() => "left-to-right")
  },
  {
    requires: [() => UiNode()]
  }
);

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

export interface UiScrollEvent {
  readonly entity: Entity,
  readonly scrollX: number,
  readonly scrollY: number
}

export interface UiTextEvent {
  readonly entity: Entity,
  readonly value: string
}

export interface UiValueEvent {
  readonly entity: Entity,
  readonly value: number
}

export interface UiToggleEvent {
  readonly entity: Entity,
  readonly checked: boolean
}

export const PointerEnter = defineEvent<UiPointerEvent>("Ui::PointerEnter");
export const PointerLeave = defineEvent<UiPointerEvent>("Ui::PointerLeave");
export const Click = defineEvent<UiPointerEvent>("Ui::Click");
export const FocusChanged = defineEvent<UiFocusEvent>("Ui::FocusChanged");
export const UiScrollChanged = defineEvent<UiScrollEvent>("Ui::ScrollChanged");
export const UiTextChanged = defineEvent<UiTextEvent>("Ui::TextChanged");
export const UiTextSubmitted = defineEvent<UiTextEvent>("Ui::TextSubmitted");
export const UiValueChanged = defineEvent<UiValueEvent>("Ui::ValueChanged");
export const UiToggleChanged = defineEvent<UiToggleEvent>("Ui::ToggleChanged");
