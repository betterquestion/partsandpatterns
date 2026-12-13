import { emit, FixedLast, Last, Feature, PostUpdate, PreUpdate, system, type Game } from "../app/index.ts";
import { mut } from "../ecs/index.ts";
import { PlatformResource } from "../platform/index.ts";
import { ScanCode, type ScanCodeValue } from "./codes.ts";
import {
  GamepadConnectedEvent,
  GamepadDisconnectedEvent,
  Gamepads,
  GamepadsState,
  Keyboard,
  KeyboardState,
  Mouse,
  MouseState,
  TextInput,
  TextInputState,
  Touches,
  TouchesState
} from "./devices.ts";

const SDL_SCANCODE_MAP: Record<string, ScanCodeValue> = {
  // Navigation
  Up: ScanCode.ArrowUp,
  Down: ScanCode.ArrowDown,
  Left: ScanCode.ArrowLeft,
  Right: ScanCode.ArrowRight,
  Insert: ScanCode.Insert,
  Delete: ScanCode.Delete,
  Home: ScanCode.Home,
  End: ScanCode.End,
  PageUp: ScanCode.PageUp,
  PageDown: ScanCode.PageDown,

  // Control & whitespace
  Return: ScanCode.Enter,
  Escape: ScanCode.Escape,
  Backspace: ScanCode.Backspace,
  Tab: ScanCode.Tab,
  Space: ScanCode.Space,

  // Punctuation & brackets (SDL_keymap.c SDL_scancode_names)
  "-": ScanCode.Minus,
  "=": ScanCode.Equal,
  "[": ScanCode.BracketLeft,
  "]": ScanCode.BracketRight,
  "\\": ScanCode.Backslash,
  "#": ScanCode.IntlHash,
  ";": ScanCode.Semicolon,
  "'": ScanCode.Quote,
  "`": ScanCode.Backquote,
  ",": ScanCode.Comma,
  ".": ScanCode.Period,
  "/": ScanCode.Slash,
  NonUSBackslash: ScanCode.IntlBackslash,

  // Locks & system
  CapsLock: ScanCode.CapsLock,
  Numlock: ScanCode.NumLock,
  ScrollLock: ScanCode.ScrollLock,
  PrintScreen: ScanCode.PrintScreen,
  Pause: ScanCode.Pause,
  Application: ScanCode.ContextMenu,
  Menu: ScanCode.ContextMenu,

  // Function keys
  F1: ScanCode.F1,
  F2: ScanCode.F2,
  F3: ScanCode.F3,
  F4: ScanCode.F4,
  F5: ScanCode.F5,
  F6: ScanCode.F6,
  F7: ScanCode.F7,
  F8: ScanCode.F8,
  F9: ScanCode.F9,
  F10: ScanCode.F10,
  F11: ScanCode.F11,
  F12: ScanCode.F12,

  // Keypad / Numpad
  "Keypad 0": ScanCode.Numpad0,
  "Keypad 1": ScanCode.Numpad1,
  "Keypad 2": ScanCode.Numpad2,
  "Keypad 3": ScanCode.Numpad3,
  "Keypad 4": ScanCode.Numpad4,
  "Keypad 5": ScanCode.Numpad5,
  "Keypad 6": ScanCode.Numpad6,
  "Keypad 7": ScanCode.Numpad7,
  "Keypad 8": ScanCode.Numpad8,
  "Keypad 9": ScanCode.Numpad9,
  "Keypad /": ScanCode.NumpadDivide,
  "Keypad *": ScanCode.NumpadMultiply,
  "Keypad -": ScanCode.NumpadSubtract,
  "Keypad +": ScanCode.NumpadAdd,
  "Keypad Enter": ScanCode.NumpadEnter,
  "Keypad .": ScanCode.NumpadDecimal,
  "Keypad =": ScanCode.NumpadEqual,
  "Keypad ,": ScanCode.NumpadComma,

  // Modifiers (including SDL3 macOS/Windows SDL_SetScancodeName overrides)
  "Left Shift": ScanCode.ShiftLeft,
  "Right Shift": ScanCode.ShiftRight,
  "Left Ctrl": ScanCode.ControlLeft,
  "Right Ctrl": ScanCode.ControlRight,
  "Left Alt": ScanCode.AltLeft,
  "Right Alt": ScanCode.AltRight,
  "Left Option": ScanCode.AltLeft,
  "Right Option": ScanCode.AltRight,
  "Left GUI": ScanCode.MetaLeft,
  "Right GUI": ScanCode.MetaRight,
  "Left Command": ScanCode.MetaLeft,
  "Right Command": ScanCode.MetaRight,
  "Left Windows": ScanCode.MetaLeft,
  "Right Windows": ScanCode.MetaRight
};

/** Normalizes SDL3 `SDL_GetScancodeName` strings (e.g. `"W"`, `"Up"`, `"Return"`) to Web-standard `ScanCode` values. */
export function normalizeScanCode(raw: string): ScanCodeValue {
  if(raw.length === 1) {
    const code = raw.charCodeAt(0);
    if(code >= 65 && code <= 90) return `Key${raw}`;
    if(code >= 97 && code <= 122) return `Key${raw.toUpperCase()}`;
    if(code >= 48 && code <= 57) return `Digit${raw}`;
  }
  return SDL_SCANCODE_MAP[raw] ?? raw;
}

export class InputFeature extends Feature {
  build(game: Game): void {
    game.addEvent(GamepadConnectedEvent);
    game.addEvent(GamepadDisconnectedEvent);

    let platform = game.world.getResource(PlatformResource);
    if(!platform) {
      platform = PlatformResource.defaultFactory!();
      game.insertResource(PlatformResource, platform);
    }

    const keyboard = new KeyboardState();
    const mouse = new MouseState();
    mouse._setCursorHandler(mode => platform.windowing.setCursorMode(mode));
    const gamepads = new GamepadsState();
    const textInput = new TextInputState();
    const touches = new TouchesState();

    game.insertResource(Keyboard, keyboard);
    game.insertResource(Mouse, mouse);
    game.insertResource(Gamepads, gamepads);
    game.insertResource(TextInput, textInput);
    game.insertResource(Touches, touches);

    let lastTextInputEnabled = textInput.enabled;
    game.addSystem(
      PostUpdate,
      system({ platform: PlatformResource, gps: Gamepads, txt: TextInput }, ({ platform: plat, gps, txt }) => {
        if(txt.enabled !== lastTextInputEnabled) {
          lastTextInputEnabled = txt.enabled;
          plat.setTextInputEnabled?.(txt.enabled);
        }
        const rumbles = gps.pendingRumbles;
        for(let i = 0; i < rumbles.length; i++) {
          const req = rumbles[i]!;
          plat.rumbleGamepad?.(req.gamepadId, req.lowFrequency, req.highFrequency, req.durationMs);
        }
      }).named("InputFeature::flushOutputs")
    );

    // PreUpdate: ingest raw platform input events into device states
    game.addSystem(
      PreUpdate,
      system(
        {
          platform: PlatformResource,
          kb: mut(Keyboard),
          ms: mut(Mouse),
          gps: mut(Gamepads),
          txt: mut(TextInput),
          tch: mut(Touches),
          connected: emit(GamepadConnectedEvent),
          disconnected: emit(GamepadDisconnectedEvent)
        },
        ({ platform: plat, kb, ms, gps, txt, tch, connected, disconnected }) => {
          const events = plat.input.drain();
          for(let i = 0; i < events.length; i++) {
            const evt = events[i]!;
            switch(evt.kind) {
              case "keyDown":
                if(!evt.repeat) kb._onKeyDown(normalizeScanCode(evt.scanCode), evt.keyCode);
                break;
              case "keyUp":
                kb._onKeyUp(normalizeScanCode(evt.scanCode), evt.keyCode);
                break;
              case "mouseMove":
                ms._onMove(evt.x, evt.y, evt.deltaX, evt.deltaY, plat.presentation.dpiScale);
                break;
              case "mouseButtonDown":
                ms._onButtonDown(evt.button);
                break;
              case "mouseButtonUp":
                ms._onButtonUp(evt.button);
                break;
              case "mouseWheel":
                ms._onWheel(evt.deltaX, evt.deltaY);
                break;
              case "gamepadConnected":
                gps._connect(evt.gamepadId, evt.name);
                connected.send({ id: evt.gamepadId, name: evt.name });
                break;
              case "gamepadDisconnected":
                gps._disconnect(evt.gamepadId);
                disconnected.send({ id: evt.gamepadId });
                break;
              case "gamepadButtonDown":
                gps.get(evt.gamepadId)?._onButtonDown(evt.button);
                break;
              case "gamepadButtonUp":
                gps.get(evt.gamepadId)?._onButtonUp(evt.button);
                break;
              case "gamepadAxis":
                gps.get(evt.gamepadId)?._onAxis(evt.axis, evt.value);
                break;
              case "textInput":
                txt._appendText(evt.text);
                break;
              case "textComposition":
                txt._setComposition(evt.text, evt.cursor);
                break;
              case "touchDown":
                tch._onDown(evt.fingerId, evt.x, evt.y);
                break;
              case "touchMove":
                tch._onMove(evt.fingerId, evt.x, evt.y);
                break;
              case "touchUp":
                tch._onUp(evt.fingerId, evt.x, evt.y);
                break;
            }
          }
        }
      ).named("InputFeature::ingest")
    );

    // FixedLast: consume fixed-tick buffered edges so fast taps fire once on the first fixed tick
    game.addSystem(
      FixedLast,
      system({ kb: mut(Keyboard), ms: mut(Mouse), gps: mut(Gamepads) }, ({ kb, ms, gps }) => {
        kb._clearFixedEdges();
        ms._clearFixedEdges();
        gps._clearFixedEdges();
      }).named("InputFeature::clearFixedEdges")
    );

    // Last: clear per-frame edges once per frame
    game.addSystem(
      Last,
      system(
        { kb: mut(Keyboard), ms: mut(Mouse), gps: mut(Gamepads), txt: mut(TextInput), tch: mut(Touches) },
        ({ kb, ms, gps, txt, tch }) => {
          kb._clearFrameEdges();
          ms._clearFrameEdges();
          gps._clearFrameEdges();
          txt._clearFrameEdges();
          tch._clearFrameEdges();
        }
      ).named("InputFeature::clearFrameEdges")
    );
  }
}
