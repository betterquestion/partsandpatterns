import { defineEvent } from "../app/index.ts";
import { defineResource } from "../ecs/index.ts";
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

  _onKeyDown(scanCode: ScanCodeValue, keyCode: string): void {
    this.scans._press(scanCode);
    this.keys._press(keyCode);
  }

  _onKeyUp(scanCode: ScanCodeValue, keyCode: string): void {
    this.scans._release(scanCode);
    this.keys._release(keyCode);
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

  axis(name: GamepadAxisValue): number {
    const raw = this.axes.get(name) ?? 0;
    if(Math.abs(raw) < this.deadzone) return 0;
    const sign = raw >= 0 ? 1 : -1;
    return sign * ((Math.abs(raw) - this.deadzone) / (1 - this.deadzone));
  }

  rawAxis(name: GamepadAxisValue): number {
    return this.axes.get(name) ?? 0;
  }

  rumble(lowFrequency: number, highFrequency: number, durationMs: number): void {
    this.onRumble({ gamepadId: this.id, lowFrequency, highFrequency, durationMs });
  }

  _onButtonDown(btn: GamepadButtonValue): void { this.buttons._press(btn); }
  _onButtonUp(btn: GamepadButtonValue): void { this.buttons._release(btn); }
  _onAxis(axis: string, value: number): void { this.axes.set(axis, value); }
  _clearFrameEdges(): void { this.buttons._clearFrameEdges(); }
  _clearFixedEdges(): void { this.buttons._clearFixedEdges(); }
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

export const Keyboard = defineResource<KeyboardState>("Keyboard", () => new KeyboardState());
export type Keyboard = Readonly<KeyboardState>;
export const Mouse = defineResource<MouseState>("Mouse", () => new MouseState());
export type Mouse = Readonly<MouseState>;
export const Gamepads = defineResource<GamepadsState>("Gamepads", () => new GamepadsState());
export type Gamepads = Readonly<GamepadsState>;
export const TextInput = defineResource<TextInputState>("TextInput", () => new TextInputState());
export type TextInput = Readonly<TextInputState>;
export const Touches = defineResource<TouchesState>("Touches", () => new TouchesState());
export type Touches = Readonly<TouchesState>;
