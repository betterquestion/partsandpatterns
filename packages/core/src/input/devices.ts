import { defineEvent } from "../app/index.ts";
import { defineResource, type ExclusiveReadonly } from "../ecs/index.ts";
import { CursorMode, type CursorModeValue } from "../platform/index.ts";
import { ScanCode, type GamepadAxisValue, type GamepadButtonValue, type MouseButtonValue, type ScanCodeValue } from "./codes.ts";

class ButtonTrack<T extends string> {
  private readonly held = new Set<T>();
  private readonly pressed = new Set<T>();
  private readonly released = new Set<T>();
  private readonly fixedPressed = new Set<T>();
  private readonly fixedReleased = new Set<T>();

  _press(code: T): void {
    if(!this.held.has(code)) {
      this.pressed.add(code);
      this.fixedPressed.add(code);
    }
    this.held.add(code);
  }

  _release(code: T): void {
    if(this.held.has(code)) {
      this.released.add(code);
      this.fixedReleased.add(code);
    }
    this.held.delete(code);
  }

  down(code: T): boolean { return this.held.has(code); }
  justPressed(code: T): boolean { return this.pressed.has(code); }
  justReleased(code: T): boolean { return this.released.has(code); }
  fixedJustPressed(code: T): boolean { return this.fixedPressed.has(code); }
  fixedJustReleased(code: T): boolean { return this.fixedReleased.has(code); }

  _clearFrameEdges(): void {
    this.pressed.clear();
    this.released.clear();
  }

  _clearFixedEdges(): void {
    this.fixedPressed.clear();
    this.fixedReleased.clear();
  }
}

export class KeyboardState {
  private readonly scans = new ButtonTrack<ScanCodeValue>();
  private readonly keys = new ButtonTrack<string>();
  private readonly heldKeyByScan = new Map<ScanCodeValue, string>();

  get shift(): boolean {
    return this.scans.down(ScanCode.ShiftLeft) || this.scans.down(ScanCode.ShiftRight);
  }

  get ctrl(): boolean {
    return this.scans.down(ScanCode.ControlLeft) || this.scans.down(ScanCode.ControlRight);
  }

  get alt(): boolean {
    return this.scans.down(ScanCode.AltLeft) || this.scans.down(ScanCode.AltRight);
  }

  get meta(): boolean {
    return this.scans.down(ScanCode.MetaLeft) || this.scans.down(ScanCode.MetaRight);
  }

  down(code: ScanCodeValue): boolean { return this.scans.down(code); }
  justPressed(code: ScanCodeValue): boolean { return this.scans.justPressed(code); }
  justReleased(code: ScanCodeValue): boolean { return this.scans.justReleased(code); }
  fixedJustPressed(code: ScanCodeValue): boolean { return this.scans.fixedJustPressed(code); }
  fixedJustReleased(code: ScanCodeValue): boolean { return this.scans.fixedJustReleased(code); }

  keyDown(key: string): boolean { return this.keys.down(key); }
  keyJustPressed(key: string): boolean { return this.keys.justPressed(key); }
  keyJustReleased(key: string): boolean { return this.keys.justReleased(key); }

  private isLogicalKeyHeldByAnyScan(keyCode: string): boolean {
    for(const heldKey of this.heldKeyByScan.values()) {
      if(heldKey === keyCode) return true;
    }
    return false;
  }

  _onKeyDown(scanCode: ScanCodeValue, keyCode: string): void {
    this.scans._press(scanCode);
    const prevKey = this.heldKeyByScan.get(scanCode);
    if(prevKey !== undefined && prevKey !== keyCode) {
      this.heldKeyByScan.set(scanCode, keyCode);
      if(!this.isLogicalKeyHeldByAnyScan(prevKey)) {
        this.keys._release(prevKey);
      }
      this.keys._press(keyCode);
      return;
    }
    this.heldKeyByScan.set(scanCode, keyCode);
    this.keys._press(keyCode);
  }

  _onKeyUp(scanCode: ScanCodeValue, keyCode: string): void {
    this.scans._release(scanCode);
    const recordedKey = this.heldKeyByScan.get(scanCode);
    this.heldKeyByScan.delete(scanCode);
    const keyToRelease = recordedKey ?? keyCode;
    if(!this.isLogicalKeyHeldByAnyScan(keyToRelease)) {
      this.keys._release(keyToRelease);
    }
  }

  _clearFrameEdges(): void {
    this.scans._clearFrameEdges();
    this.keys._clearFrameEdges();
  }

  _clearFixedEdges(): void {
    this.scans._clearFixedEdges();
    this.keys._clearFixedEdges();
  }
}

export class MouseState {
  x = 0;
  y = 0;
  logicalX = 0;
  logicalY = 0;
  deltaX = 0;
  deltaY = 0;
  wheelX = 0;
  wheelY = 0;
  cursorMode: CursorModeValue = CursorMode.Visible;
  private readonly buttons = new ButtonTrack<MouseButtonValue>();
  private onCursorModeChange?: (mode: CursorModeValue) => void;

  _setCursorHandler(fn: (mode: CursorModeValue) => void): void {
    this.onCursorModeChange = fn;
  }

  setCursorMode(mode: CursorModeValue): void {
    this.cursorMode = mode;
    this.onCursorModeChange?.(mode);
  }

  down(button: MouseButtonValue): boolean { return this.buttons.down(button); }
  justPressed(button: MouseButtonValue): boolean { return this.buttons.justPressed(button); }
  justReleased(button: MouseButtonValue): boolean { return this.buttons.justReleased(button); }
  fixedJustPressed(button: MouseButtonValue): boolean { return this.buttons.fixedJustPressed(button); }
  fixedJustReleased(button: MouseButtonValue): boolean { return this.buttons.fixedJustReleased(button); }

  _onMove(x: number, y: number, dx: number, dy: number, dpiScale = 1): void {
    this.x = x;
    this.y = y;
    const invDpi = dpiScale > 0 ? 1 / dpiScale : 1;
    this.logicalX = x * invDpi;
    this.logicalY = y * invDpi;
    this.deltaX += dx;
    this.deltaY += dy;
  }

  _onWheel(dx: number, dy: number): void {
    this.wheelX += dx;
    this.wheelY += dy;
  }

  _onButtonDown(button: MouseButtonValue): void { this.buttons._press(button); }
  _onButtonUp(button: MouseButtonValue): void { this.buttons._release(button); }

  _clearFrameEdges(): void {
    this.buttons._clearFrameEdges();
    this.deltaX = 0;
    this.deltaY = 0;
    this.wheelX = 0;
    this.wheelY = 0;
  }

  _clearFixedEdges(): void {
    this.buttons._clearFixedEdges();
  }
}

export interface RumbleRequest {
  readonly gamepadId: number,
  readonly lowFrequency: number,
  readonly highFrequency: number,
  readonly durationMs: number
}

export class GamepadDevice {
  readonly id: number;
  readonly name: string;
  deadzone = 0.15;
  private readonly buttons = new ButtonTrack<GamepadButtonValue>();
  private readonly axes = new Map<string, number>();
  private readonly prevFrameAxes = new Map<string, number>();
  private readonly prevFixedAxes = new Map<string, number>();
  private readonly frameMinAxes = new Map<string, number>();
  private readonly frameMaxAxes = new Map<string, number>();
  private readonly fixedMinAxes = new Map<string, number>();
  private readonly fixedMaxAxes = new Map<string, number>();
  private readonly onRumble: (req: RumbleRequest) => void;

  constructor(id: number, name: string, onRumble: (req: RumbleRequest) => void) {
    this.id = id;
    this.name = name;
    this.onRumble = onRumble;
  }

  down(button: GamepadButtonValue): boolean { return this.buttons.down(button); }
  justPressed(button: GamepadButtonValue): boolean { return this.buttons.justPressed(button); }
  justReleased(button: GamepadButtonValue): boolean { return this.buttons.justReleased(button); }
  fixedJustPressed(button: GamepadButtonValue): boolean { return this.buttons.fixedJustPressed(button); }
  fixedJustReleased(button: GamepadButtonValue): boolean { return this.buttons.fixedJustReleased(button); }

  private applyDeadzone(rawValue: number): number {
    if(!Number.isFinite(rawValue)) return 0;
    const clamped = Math.max(-1, Math.min(1, rawValue));
    const dz = Number.isNaN(this.deadzone) ? 0 : Math.max(0, this.deadzone);
    if(dz >= 1) return 0;
    const abs = Math.abs(clamped);
    if(abs <= dz) return 0;
    const scaled = (abs - dz) / (1 - dz);
    const out = (clamped >= 0 ? 1 : -1) * Math.min(1, scaled);
    return Object.is(out, -0) ? 0 : out;
  }

  private axisEdgePressed(
    name: GamepadAxisValue,
    threshold: number,
    prevMap: Map<string, number>,
    minMap: Map<string, number>,
    maxMap: Map<string, number>
  ): boolean {
    if(!Number.isFinite(threshold)) return false;
    const currRaw = this.axes.get(name) ?? 0;
    const prev = this.applyDeadzone(prevMap.get(name) ?? 0);
    const curr = this.applyDeadzone(currRaw);
    const min = this.applyDeadzone(minMap.get(name) ?? currRaw);
    const max = this.applyDeadzone(maxMap.get(name) ?? currRaw);
    return (prev < threshold && max >= threshold) || (min < threshold && curr >= threshold);
  }

  private axisEdgeReleased(
    name: GamepadAxisValue,
    threshold: number,
    prevMap: Map<string, number>,
    minMap: Map<string, number>,
    maxMap: Map<string, number>
  ): boolean {
    if(!Number.isFinite(threshold)) return false;
    const currRaw = this.axes.get(name) ?? 0;
    const prev = this.applyDeadzone(prevMap.get(name) ?? 0);
    const curr = this.applyDeadzone(currRaw);
    const min = this.applyDeadzone(minMap.get(name) ?? currRaw);
    const max = this.applyDeadzone(maxMap.get(name) ?? currRaw);
    return (prev >= threshold && min < threshold) || (max >= threshold && curr < threshold);
  }

  axis(name: GamepadAxisValue): number {
    return this.applyDeadzone(this.axes.get(name) ?? 0);
  }

  rawAxis(name: GamepadAxisValue): number {
    return this.axes.get(name) ?? 0;
  }

  axisJustPressed(name: GamepadAxisValue, threshold = 0.5): boolean {
    return this.axisEdgePressed(name, threshold, this.prevFrameAxes, this.frameMinAxes, this.frameMaxAxes);
  }

  axisJustReleased(name: GamepadAxisValue, threshold = 0.5): boolean {
    return this.axisEdgeReleased(name, threshold, this.prevFrameAxes, this.frameMinAxes, this.frameMaxAxes);
  }

  fixedAxisJustPressed(name: GamepadAxisValue, threshold = 0.5): boolean {
    return this.axisEdgePressed(name, threshold, this.prevFixedAxes, this.fixedMinAxes, this.fixedMaxAxes);
  }

  fixedAxisJustReleased(name: GamepadAxisValue, threshold = 0.5): boolean {
    return this.axisEdgeReleased(name, threshold, this.prevFixedAxes, this.fixedMinAxes, this.fixedMaxAxes);
  }

  rumble(lowFrequency: number, highFrequency: number, durationMs: number): void {
    this.onRumble({ gamepadId: this.id, lowFrequency, highFrequency, durationMs });
  }

  _onButtonDown(btn: GamepadButtonValue): void { this.buttons._press(btn); }
  _onButtonUp(btn: GamepadButtonValue): void { this.buttons._release(btn); }

  _onAxis(axis: string, value: number): void {
    const clamped = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
    const clean = Object.is(clamped, -0) ? 0 : clamped;
    this.axes.set(axis, clean);

    const frameMin = this.frameMinAxes.get(axis);
    this.frameMinAxes.set(axis, frameMin === undefined ? clean : Math.min(frameMin, clean));
    const frameMax = this.frameMaxAxes.get(axis);
    this.frameMaxAxes.set(axis, frameMax === undefined ? clean : Math.max(frameMax, clean));

    const fixedMin = this.fixedMinAxes.get(axis);
    this.fixedMinAxes.set(axis, fixedMin === undefined ? clean : Math.min(fixedMin, clean));
    const fixedMax = this.fixedMaxAxes.get(axis);
    this.fixedMaxAxes.set(axis, fixedMax === undefined ? clean : Math.max(fixedMax, clean));
  }

  _clearFrameEdges(): void {
    this.buttons._clearFrameEdges();
    this.prevFrameAxes.clear();
    for(const [axis, value] of this.axes) {
      this.prevFrameAxes.set(axis, value);
    }
    this.frameMinAxes.clear();
    this.frameMaxAxes.clear();
  }

  _clearFixedEdges(): void {
    this.buttons._clearFixedEdges();
    this.prevFixedAxes.clear();
    for(const [axis, value] of this.axes) {
      this.prevFixedAxes.set(axis, value);
    }
    this.fixedMinAxes.clear();
    this.fixedMaxAxes.clear();
  }
}

export class GamepadsState {
  private readonly devices = new Map<number, GamepadDevice>();
  readonly pendingRumbles: RumbleRequest[] = [];

  get(id: number): GamepadDevice | undefined {
    return this.devices.get(id);
  }

  first(): GamepadDevice | undefined {
    for(const dev of this.devices.values()) return dev;
    return undefined;
  }

  all(): readonly GamepadDevice[] {
    return Array.from(this.devices.values());
  }

  connectedIds(): readonly number[] {
    return Array.from(this.devices.keys());
  }

  _connect(id: number, name: string): GamepadDevice {
    const dev = new GamepadDevice(id, name, req => this.pendingRumbles.push(req));
    this.devices.set(id, dev);
    return dev;
  }

  _disconnect(id: number): boolean {
    return this.devices.delete(id);
  }

  _clearFrameEdges(): void {
    for(const dev of this.devices.values()) dev._clearFrameEdges();
    this.pendingRumbles.length = 0;
  }

  _clearFixedEdges(): void {
    for(const dev of this.devices.values()) dev._clearFixedEdges();
  }
}

export class TextInputState {
  enabled = false;
  text = "";
  composition = "";
  cursor = 0;

  _appendText(str: string): void {
    if(this.enabled) {
      this.text += str;
    }
  }

  _setComposition(str: string, cursor: number): void {
    if(this.enabled) {
      this.composition = str;
      this.cursor = cursor;
    }
  }

  _clearFrameEdges(): void {
    this.text = "";
  }
}

export interface TouchFinger {
  readonly id: number,
  x: number,
  y: number
}

export class TouchesState {
  private readonly active = new Map<number, TouchFinger>();
  readonly justStarted: TouchFinger[] = [];
  readonly justEnded: TouchFinger[] = [];

  get(id: number): TouchFinger | undefined {
    return this.active.get(id);
  }

  all(): readonly TouchFinger[] {
    return Array.from(this.active.values());
  }

  _onDown(id: number, x: number, y: number): void {
    const finger: TouchFinger = { id, x, y };
    this.active.set(id, finger);
    this.justStarted.push(finger);
  }

  _onMove(id: number, x: number, y: number): void {
    const existing = this.active.get(id);
    if(existing) {
      existing.x = x;
      existing.y = y;
    }
  }

  _onUp(id: number, x: number, y: number): void {
    this.active.delete(id);
    this.justEnded.push({ id, x, y });
  }

  _clearFrameEdges(): void {
    this.justStarted.length = 0;
    this.justEnded.length = 0;
  }
}

export const GamepadConnectedEvent = defineEvent<{ readonly id: number, readonly name: string }>("GamepadConnected");
export const GamepadDisconnectedEvent = defineEvent<{ readonly id: number }>("GamepadDisconnected");

export type ReadonlyKeyboardState = ExclusiveReadonly<
  KeyboardState,
  "_onKeyDown" | "_onKeyUp" | "_clearFrameEdges" | "_clearFixedEdges"
>;

export type ReadonlyMouseState = ExclusiveReadonly<
  MouseState,
  "setCursorMode" | "_setCursorHandler" | "_onMove" | "_onWheel" | "_onButtonDown" | "_onButtonUp" | "_clearFrameEdges" | "_clearFixedEdges"
>;

export type ReadonlyGamepadDevice = ExclusiveReadonly<
  GamepadDevice,
  "rumble" | "_onButtonDown" | "_onButtonUp" | "_onAxis" | "_clearFrameEdges" | "_clearFixedEdges"
>;

export type ReadonlyGamepadsState = ExclusiveReadonly<
  GamepadsState,
  "get" | "first" | "all" | "pendingRumbles" | "_connect" | "_disconnect" | "_clearFrameEdges" | "_clearFixedEdges"
> & {
  readonly pendingRumbles: readonly RumbleRequest[],
  get(id: number): ReadonlyGamepadDevice | undefined,
  first(): ReadonlyGamepadDevice | undefined,
  all(): readonly ReadonlyGamepadDevice[]
};

export type ReadonlyTextInputState = ExclusiveReadonly<
  TextInputState,
  "_appendText" | "_setComposition" | "_clearFrameEdges"
>;

export type ReadonlyTouchFinger = Readonly<TouchFinger>;

export type ReadonlyTouchesState = ExclusiveReadonly<
  TouchesState,
  "get" | "all" | "justStarted" | "justEnded" | "_onDown" | "_onMove" | "_onUp" | "_clearFrameEdges"
> & {
  readonly justStarted: readonly ReadonlyTouchFinger[],
  readonly justEnded: readonly ReadonlyTouchFinger[],
  get(id: number): ReadonlyTouchFinger | undefined,
  all(): readonly ReadonlyTouchFinger[]
};

export const Keyboard = defineResource<KeyboardState, ReadonlyKeyboardState>("Keyboard", () => new KeyboardState());
export type Keyboard = ReadonlyKeyboardState;
export const Mouse = defineResource<MouseState, ReadonlyMouseState>("Mouse", () => new MouseState());
export type Mouse = ReadonlyMouseState;
export const Gamepads = defineResource<GamepadsState, ReadonlyGamepadsState>("Gamepads", () => new GamepadsState());
export type Gamepads = ReadonlyGamepadsState;
export const TextInput = defineResource<TextInputState, ReadonlyTextInputState>("TextInput", () => new TextInputState());
export type TextInput = ReadonlyTextInputState;
export const Touches = defineResource<TouchesState, ReadonlyTouchesState>("Touches", () => new TouchesState());
export type Touches = ReadonlyTouchesState;
