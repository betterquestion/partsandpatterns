import { emit, FixedLast, Last, PreUpdate, system, type Game, type Plugin } from "../app/index.ts";
import { PlatformResource } from "../platform/index.ts";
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

export const InputPlugin: Plugin = {
  name: "InputPlugin",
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
                if(!evt.repeat) kb._onKeyDown(evt.scanCode, evt.keyCode);
                break;
              case "keyUp":
                kb._onKeyUp(evt.scanCode, evt.keyCode);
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
      ).named("InputPlugin::ingest")
    );

    // FixedLast: consume fixed-tick buffered edges so fast taps fire once on the first fixed tick
    game.addSystem(
      FixedLast,
      system({ kb: Keyboard, ms: Mouse, gps: Gamepads }, ({ kb, ms, gps }) => {
        kb._clearFixedEdges();
        ms._clearFixedEdges();
        gps._clearFixedEdges();
      }).named("InputPlugin::clearFixedEdges")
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
      ).named("InputPlugin::clearFrameEdges")
    );
  }
};
