import { emit, FixedLast, Last, Feature, PostUpdate, PreUpdate, system, type Game } from "../app/index.ts";
import { PlatformResource } from "../platform/index.ts";
import type { ScanCodeValue } from "./codes.ts";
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
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
  Return: "Enter",
  "Left Shift": "ShiftLeft",
  "Right Shift": "ShiftRight",
  "Left Ctrl": "ControlLeft",
  "Right Ctrl": "ControlRight",
  "Left Alt": "AltLeft",
  "Right Alt": "AltRight",
  "Left GUI": "MetaLeft",
  "Right GUI": "MetaRight"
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
          kb: Keyboard,
          ms: Mouse,
          gps: Gamepads,
          txt: TextInput,
          tch: Touches,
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
      system({ kb: Keyboard, ms: Mouse, gps: Gamepads }, ({ kb, ms, gps }) => {
        kb._clearFixedEdges();
        ms._clearFixedEdges();
        gps._clearFixedEdges();
      }).named("InputFeature::clearFixedEdges")
    );

    // Last: clear per-frame edges once per frame
    game.addSystem(
      Last,
      system(
        { kb: Keyboard, ms: Mouse, gps: Gamepads, txt: TextInput, tch: Touches },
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
