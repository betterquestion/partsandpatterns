import { defineResource, type Entity } from "../ecs/index.ts";
import { Color } from "../math/index.ts";
import type {
  UiProgressDirection,
  UiScrollAxis,
  UiSliderOrientation
} from "./components.ts";
import { pushUiQuadRGBA, type UiClipRect } from "./font.ts";

export interface UiThemeData {
  focusRingColor: Color,
  focusRingWidth: number,
  focusRingOffset: number
}

export const UiTheme = defineResource<UiThemeData>("UiTheme", () => ({
  focusRingColor: Color.hex(0x38bdf8),
  focusRingWidth: 2,
  focusRingOffset: 0
}));
export type UiTheme = Readonly<UiThemeData>;

export function clampNumber(v: number, min: number, max: number): number {
  if(v < min) return min;
  if(v > max) return max;
  return v;
}

// ---------------------------------------------------------------------------
// Slider Math
// ---------------------------------------------------------------------------

export function snapSliderValue(raw: number, min: number, max: number, step: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  let v = clampNumber(raw, lo, hi);
  if(step > 0 && Number.isFinite(step)) {
    v = lo + Math.round((v - lo) / step) * step;
    v = clampNumber(v, lo, hi);
    // Avoid floating point noise like 0.30000000000000004
    const decimals = Math.max(0, Math.min(6, -Math.floor(Math.log10(step)) + 1));
    const factor = Math.pow(10, decimals);
    v = Math.round(v * factor) / factor;
    v = clampNumber(v, lo, hi);
  }
  return v;
}

export function sliderNormalized(value: number, min: number, max: number): number {
  const span = max - min;
  if(Math.abs(span) < 1e-9) return 0;
  return clampNumber((value - min) / span, 0, 1);
}

export function pointerToSliderValue(
  px: number,
  py: number,
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
  thumbSize: number,
  orientation: UiSliderOrientation,
  min: number,
  max: number,
  step: number
): number {
  const halfThumb = thumbSize * 0.5;
  let t = 0;
  if(orientation === "horizontal") {
    const usable = Math.max(1, innerW - thumbSize);
    t = clampNumber((px - (innerX + halfThumb)) / usable, 0, 1);
  } else {
    const usable = Math.max(1, innerH - thumbSize);
    // Bottom = min, Top = max
    t = 1 - clampNumber((py - (innerY + halfThumb)) / usable, 0, 1);
  }
  return snapSliderValue(min + t * (max - min), min, max, step);
}

// ---------------------------------------------------------------------------
// Text Input Editing Helpers
// ---------------------------------------------------------------------------

export interface TextEditResult {
  readonly value: string,
  readonly caretIndex: number,
  readonly selectionStart: number,
  readonly changed: boolean
}

export function clampCaret(index: number, length: number): number {
  if(!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(length, Math.trunc(index)));
}

export function getSelectionRange(caretIndex: number, selectionStart: number, length: number): [number, number] {
  const a = clampCaret(selectionStart, length);
  const b = clampCaret(caretIndex, length);
  return a <= b ? [a, b] : [b, a];
}

export function getSelectedText(value: string, caretIndex: number, selectionStart: number): string {
  const [start, end] = getSelectionRange(caretIndex, selectionStart, value.length);
  return start === end ? "" : value.slice(start, end);
}

export function insertTextAtCaret(
  value: string,
  caretIndex: number,
  selectionStart: number,
  insert: string,
  maxLength: number
): TextEditResult {
  const clean = insert.replace(/[\r\n]/g, "");
  const [start, end] = getSelectionRange(caretIndex, selectionStart, value.length);
  if(clean.length === 0 && start === end) {
    return { value, caretIndex: start, selectionStart: start, changed: false };
  }
  const before = value.slice(0, start);
  const after = value.slice(end);
  let inserted = clean;
  if(maxLength > 0) {
    const room = Math.max(0, maxLength - (before.length + after.length));
    if(inserted.length > room) inserted = inserted.slice(0, room);
  }
  const nextValue = before + inserted + after;
  const nextCaret = before.length + inserted.length;
  return {
    value: nextValue,
    caretIndex: nextCaret,
    selectionStart: nextCaret,
    changed: nextValue !== value
  };
}

export function deleteBackwardAtCaret(
  value: string,
  caretIndex: number,
  selectionStart: number
): TextEditResult {
  const [start, end] = getSelectionRange(caretIndex, selectionStart, value.length);
  if(start !== end) {
    const nextValue = value.slice(0, start) + value.slice(end);
    return { value: nextValue, caretIndex: start, selectionStart: start, changed: true };
  }
  if(start === 0) {
    return { value, caretIndex: 0, selectionStart: 0, changed: false };
  }
  const nextValue = value.slice(0, start - 1) + value.slice(start);
  return { value: nextValue, caretIndex: start - 1, selectionStart: start - 1, changed: true };
}

export function deleteForwardAtCaret(
  value: string,
  caretIndex: number,
  selectionStart: number
): TextEditResult {
  const [start, end] = getSelectionRange(caretIndex, selectionStart, value.length);
  if(start !== end) {
    const nextValue = value.slice(0, start) + value.slice(end);
    return { value: nextValue, caretIndex: start, selectionStart: start, changed: true };
  }
  if(start >= value.length) {
    return { value, caretIndex: value.length, selectionStart: value.length, changed: false };
  }
  const nextValue = value.slice(0, start) + value.slice(start + 1);
  return { value: nextValue, caretIndex: start, selectionStart: start, changed: true };
}

export function hitTestTextCaret(
  localX: number,
  displayText: string,
  measurePrefixWidth: (prefix: string) => number
): number {
  if(displayText.length === 0 || localX <= 0) return 0;
  let prevW = 0;
  for(let i = 1; i <= displayText.length; i++) {
    const w = measurePrefixWidth(displayText.slice(0, i));
    const mid = (prevW + w) * 0.5;
    if(localX < mid) return i - 1;
    prevW = w;
  }
  return displayText.length;
}

// ---------------------------------------------------------------------------
// Scrollbar Geometry Helpers
// ---------------------------------------------------------------------------

export interface ScrollbarRect {
  readonly trackX: number,
  readonly trackY: number,
  readonly trackW: number,
  readonly trackH: number,
  readonly thumbX: number,
  readonly thumbY: number,
  readonly thumbW: number,
  readonly thumbH: number
}

export function computeVerticalScrollbar(
  lx: number,
  ly: number,
  lw: number,
  lh: number,
  sbW: number,
  scrollY: number,
  maxScrollY: number,
  contentHeight: number,
  hasHorizontalBar: boolean
): ScrollbarRect | null {
  if(maxScrollY <= 0.5 || sbW <= 0 || lw <= sbW || lh <= 4) return null;
  const trackX = lx + lw - sbW;
  const trackY = ly;
  const trackW = sbW;
  const trackH = Math.max(4, lh - (hasHorizontalBar ? sbW : 0));
  const totalH = Math.max(contentHeight, lh + maxScrollY);
  const ratio = clampNumber(lh / Math.max(1, totalH), 0.1, 1);
  const thumbH = Math.max(16, Math.min(trackH, trackH * ratio));
  const travel = Math.max(0, trackH - thumbH);
  const t = maxScrollY > 0 ? clampNumber(scrollY / maxScrollY, 0, 1) : 0;
  return {
    trackX,
    trackY,
    trackW,
    trackH,
    thumbX: trackX,
    thumbY: trackY + t * travel,
    thumbW: trackW,
    thumbH
  };
}

export function computeHorizontalScrollbar(
  lx: number,
  ly: number,
  lw: number,
  lh: number,
  sbW: number,
  scrollX: number,
  maxScrollX: number,
  contentWidth: number,
  hasVerticalBar: boolean
): ScrollbarRect | null {
  if(maxScrollX <= 0.5 || sbW <= 0 || lh <= sbW || lw <= 4) return null;
  const trackX = lx;
  const trackY = ly + lh - sbW;
  const trackW = Math.max(4, lw - (hasVerticalBar ? sbW : 0));
  const trackH = sbW;
  const totalW = Math.max(contentWidth, lw + maxScrollX);
  const ratio = clampNumber(lw / Math.max(1, totalW), 0.1, 1);
  const thumbW = Math.max(16, Math.min(trackW, trackW * ratio));
  const travel = Math.max(0, trackW - thumbW);
  const t = maxScrollX > 0 ? clampNumber(scrollX / maxScrollX, 0, 1) : 0;
  return {
    trackX,
    trackY,
    trackW,
    trackH,
    thumbX: trackX + t * travel,
    thumbY: trackY,
    thumbW,
    thumbH: trackH
  };
}

// ---------------------------------------------------------------------------
// Widget Solid Quad Emitters
// ---------------------------------------------------------------------------

export function emitSliderQuads(
  out: number[],
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
  value: number,
  min: number,
  max: number,
  orientation: UiSliderOrientation,
  trackThickness: number,
  thumbSize: number,
  trackR: number,
  trackG: number,
  trackB: number,
  trackA: number,
  fillR: number,
  fillG: number,
  fillB: number,
  fillA: number,
  thumbR: number,
  thumbG: number,
  thumbB: number,
  thumbA: number,
  clip: UiClipRect
): void {
  const t = sliderNormalized(value, min, max);
  const halfThumb = thumbSize * 0.5;
  if(orientation === "horizontal") {
    const cy = innerY + innerH * 0.5;
    const trackY = cy - trackThickness * 0.5;
    const trackX = innerX + halfThumb;
    const trackW = Math.max(0, innerW - thumbSize);
    if(trackW > 0 && trackA > 0) {
      pushUiQuadRGBA(out, trackX, trackY, trackW, trackThickness, 0, 0, 1, 1, trackR, trackG, trackB, trackA, clip);
    }
    const fillW = trackW * t;
    if(fillW > 0 && fillA > 0) {
      pushUiQuadRGBA(out, trackX, trackY, fillW, trackThickness, 0, 0, 1, 1, fillR, fillG, fillB, fillA, clip);
    }
    const thumbX = trackX + fillW - halfThumb;
    const thumbY = cy - halfThumb;
    if(thumbSize > 0 && thumbA > 0) {
      pushUiQuadRGBA(out, thumbX, thumbY, thumbSize, thumbSize, 0, 0, 1, 1, thumbR, thumbG, thumbB, thumbA, clip);
    }
  } else {
    const cx = innerX + innerW * 0.5;
    const trackX = cx - trackThickness * 0.5;
    const trackY = innerY + halfThumb;
    const trackH = Math.max(0, innerH - thumbSize);
    if(trackH > 0 && trackA > 0) {
      pushUiQuadRGBA(out, trackX, trackY, trackThickness, trackH, 0, 0, 1, 1, trackR, trackG, trackB, trackA, clip);
    }
    const fillH = trackH * t;
    if(fillH > 0 && fillA > 0) {
      pushUiQuadRGBA(out, trackX, trackY + trackH - fillH, trackThickness, fillH, 0, 0, 1, 1, fillR, fillG, fillB, fillA, clip);
    }
    const thumbX = cx - halfThumb;
    const thumbY = trackY + trackH - fillH - halfThumb;
    if(thumbSize > 0 && thumbA > 0) {
      pushUiQuadRGBA(out, thumbX, thumbY, thumbSize, thumbSize, 0, 0, 1, 1, thumbR, thumbG, thumbB, thumbA, clip);
    }
  }
}

export function emitCheckboxQuads(
  out: number[],
  innerX: number,
  innerY: number,
  innerH: number,
  boxSize: number,
  checked: boolean,
  boxR: number,
  boxG: number,
  boxB: number,
  boxA: number,
  checkedR: number,
  checkedG: number,
  checkedB: number,
  checkedA: number,
  checkR: number,
  checkG: number,
  checkB: number,
  checkA: number,
  borderW: number,
  borderR: number,
  borderG: number,
  borderB: number,
  borderA: number,
  clip: UiClipRect
): void {
  const bx = innerX;
  const by = innerY + Math.max(0, (innerH - boxSize) * 0.5);
  const fillR = checked ? checkedR : boxR;
  const fillG = checked ? checkedG : boxG;
  const fillB = checked ? checkedB : boxB;
  const fillA = checked ? checkedA : boxA;

  if(fillA > 0) {
    pushUiQuadRGBA(out, bx, by, boxSize, boxSize, 0, 0, 1, 1, fillR, fillG, fillB, fillA, clip);
  }
  if(borderW > 0 && borderA > 0) {
    const bw = Math.min(borderW, boxSize * 0.5);
    pushUiQuadRGBA(out, bx, by, boxSize, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA, clip);
    pushUiQuadRGBA(out, bx, by + boxSize - bw, boxSize, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA, clip);
    pushUiQuadRGBA(out, bx, by + bw, bw, Math.max(0, boxSize - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA, clip);
    pushUiQuadRGBA(out, bx + boxSize - bw, by + bw, bw, Math.max(0, boxSize - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA, clip);
  }
  if(checked && checkA > 0) {
    const inset = Math.max(3, Math.round(boxSize * 0.25));
    const markSize = Math.max(2, boxSize - inset * 2);
    pushUiQuadRGBA(out, bx + inset, by + inset, markSize, markSize, 0, 0, 1, 1, checkR, checkG, checkB, checkA, clip);
  }
}

export function emitToggleQuads(
  out: number[],
  innerX: number,
  innerY: number,
  innerH: number,
  trackW: number,
  trackH: number,
  checked: boolean,
  offR: number,
  offG: number,
  offB: number,
  offA: number,
  onR: number,
  onG: number,
  onB: number,
  onA: number,
  knobR: number,
  knobG: number,
  knobB: number,
  knobA: number,
  clip: UiClipRect
): void {
  const tx = innerX;
  const ty = innerY + Math.max(0, (innerH - trackH) * 0.5);
  const tr = checked ? onR : offR;
  const tg = checked ? onG : offG;
  const tb = checked ? onB : offB;
  const ta = checked ? onA : offA;
  if(ta > 0) {
    pushUiQuadRGBA(out, tx, ty, trackW, trackH, 0, 0, 1, 1, tr, tg, tb, ta, clip);
  }
  const pad = Math.max(2, Math.round(trackH * 0.14));
  const knobSize = Math.max(4, trackH - pad * 2);
  const kx = checked ? tx + trackW - pad - knobSize : tx + pad;
  const ky = ty + pad;
  if(knobA > 0) {
    pushUiQuadRGBA(out, kx, ky, knobSize, knobSize, 0, 0, 1, 1, knobR, knobG, knobB, knobA, clip);
  }
}

export function emitProgressBarQuads(
  out: number[],
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number,
  value: number,
  min: number,
  max: number,
  direction: UiProgressDirection,
  trackR: number,
  trackG: number,
  trackB: number,
  trackA: number,
  fillR: number,
  fillG: number,
  fillB: number,
  fillA: number,
  clip: UiClipRect
): void {
  if(innerW <= 0 || innerH <= 0) return;
  if(trackA > 0) {
    pushUiQuadRGBA(out, innerX, innerY, innerW, innerH, 0, 0, 1, 1, trackR, trackG, trackB, trackA, clip);
  }
  const t = sliderNormalized(value, min, max);
  if(t <= 0 || fillA <= 0) return;
  if(direction === "left-to-right") {
    pushUiQuadRGBA(out, innerX, innerY, innerW * t, innerH, 0, 0, 1, 1, fillR, fillG, fillB, fillA, clip);
  } else if(direction === "right-to-left") {
    const fw = innerW * t;
    pushUiQuadRGBA(out, innerX + innerW - fw, innerY, fw, innerH, 0, 0, 1, 1, fillR, fillG, fillB, fillA, clip);
  } else if(direction === "bottom-to-top") {
    const fh = innerH * t;
    pushUiQuadRGBA(out, innerX, innerY + innerH - fh, innerW, fh, 0, 0, 1, 1, fillR, fillG, fillB, fillA, clip);
  } else {
    pushUiQuadRGBA(out, innerX, innerY, innerW, innerH * t, 0, 0, 1, 1, fillR, fillG, fillB, fillA, clip);
  }
}

export function emitScrollbarQuads(
  out: number[],
  lx: number,
  ly: number,
  lw: number,
  lh: number,
  axis: UiScrollAxis,
  sbW: number,
  scrollX: number,
  scrollY: number,
  maxScrollX: number,
  maxScrollY: number,
  contentWidth: number,
  contentHeight: number,
  trackR: number,
  trackG: number,
  trackB: number,
  trackA: number,
  thumbR: number,
  thumbG: number,
  thumbB: number,
  thumbA: number,
  clip: UiClipRect
): void {
  const showV = (axis === "vertical" || axis === "both") && maxScrollY > 0.5;
  const showH = (axis === "horizontal" || axis === "both") && maxScrollX > 0.5;
  if(showV) {
    const r = computeVerticalScrollbar(lx, ly, lw, lh, sbW, scrollY, maxScrollY, contentHeight, showH);
    if(r) {
      if(trackA > 0) {
        pushUiQuadRGBA(out, r.trackX, r.trackY, r.trackW, r.trackH, 0, 0, 1, 1, trackR, trackG, trackB, trackA, clip);
      }
      if(thumbA > 0) {
        pushUiQuadRGBA(out, r.thumbX, r.thumbY, r.thumbW, r.thumbH, 0, 0, 1, 1, thumbR, thumbG, thumbB, thumbA, clip);
      }
    }
  }
  if(showH) {
    const r = computeHorizontalScrollbar(lx, ly, lw, lh, sbW, scrollX, maxScrollX, contentWidth, showV);
    if(r) {
      if(trackA > 0) {
        pushUiQuadRGBA(out, r.trackX, r.trackY, r.trackW, r.trackH, 0, 0, 1, 1, trackR, trackG, trackB, trackA, clip);
      }
      if(thumbA > 0) {
        pushUiQuadRGBA(out, r.thumbX, r.thumbY, r.thumbW, r.thumbH, 0, 0, 1, 1, thumbR, thumbG, thumbB, thumbA, clip);
      }
    }
  }
}

export interface PendingScrollbar {
  readonly entity: Entity,
  readonly verts: number[]
}
