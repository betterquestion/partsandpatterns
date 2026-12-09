import { describe, expect, it } from "bun:test";
import { createGame, FixedUpdate, read, system, Update } from "../src/app/index.ts";
import {
  ActionMap,
  axis2D,
  createActionResource,
  defineActions,
  digital,
  GamepadAxis,
  GamepadButton,
  GamepadConnectedEvent,
  Gamepads,
  InputFeature,
  Keyboard,
  Mouse,
  MouseButton,
  ScanCode,
  TextInput,
  Touches
} from "../src/input/index.ts";
import { createHeadlessPlatform, CursorMode, PlatformResource } from "../src/platform/index.ts";

describe("partsandpatterns/input", () => {
  it("tracks Keyboard, Mouse, Gamepads, TextInput, Touches with frame-safe & fixed-tick edge clearing", () => {
    const platform = createHeadlessPlatform();
    let fixedJumpPresses = 0;
    let updateJumpPresses = 0;
    const connectedNames: string[] = [];

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .addSystem(FixedUpdate, system({ kb: Keyboard }, ({ kb }) => {
        if(kb.fixedJustPressed(ScanCode.Space)) fixedJumpPresses++;
      }))
      .addSystem(Update, system(
        { kb: Keyboard, conn: read(GamepadConnectedEvent) },
        ({ kb, conn }) => {
          if(kb.justPressed(ScanCode.Space)) updateJumpPresses++;
          for(const c of conn) connectedNames.push(c.name);
        }
      ))
      .start();

    // Push key press, mouse move, gamepad connect + axis, text input, touch
    const textInput = game.world.requireResource(TextInput);
    textInput.enabled = true;

    platform.input.push({ kind: "keyDown", scanCode: ScanCode.Space, keyCode: " " });
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.ShiftLeft, keyCode: "Shift" });
    platform.input.push({ kind: "mouseMove", x: 100, y: 200, deltaX: 12, deltaY: -4 });
    platform.input.push({ kind: "mouseButtonDown", button: MouseButton.Left });
    platform.input.push({ kind: "gamepadConnected", gamepadId: 1, name: "DualSense" });
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.LeftStickX, value: 0.05 }); // below deadzone
    platform.input.push({ kind: "textInput", text: "abc" });
    platform.input.push({ kind: "touchDown", fingerId: 7, x: 50, y: 60 });

    // Step a long frame that executes 2 FixedUpdate ticks -> Space tap must fire ONCE in FixedUpdate and ONCE in Update!
    game.frame(2 / 60);

    expect(fixedJumpPresses).toBe(1);
    expect(updateJumpPresses).toBe(1);
    expect(connectedNames).toEqual(["DualSense"]);

    const kb = game.world.requireResource(Keyboard);
    const ms = game.world.requireResource(Mouse);
    const gps = game.world.requireResource(Gamepads);
    const tch = game.world.requireResource(Touches);

    // Held states persist after Last; edges and deltas are cleared
    expect(kb.down(ScanCode.Space)).toBe(true);
    expect(kb.shift).toBe(true);
    expect(kb.justPressed(ScanCode.Space)).toBe(false);
    expect(ms.down(MouseButton.Left)).toBe(true);
    expect(ms.deltaX).toBe(0);
    expect(gps.get(1)?.axis(GamepadAxis.LeftStickX)).toBe(0); // deadzone applied
    expect(tch.get(7)?.x).toBe(50);

    ms.setCursorMode(CursorMode.Locked);
    expect(platform.windowing.cursorMode).toBe(CursorMode.Locked);
  });

  it("supports declarative ActionMap with axis2D, digital, rebinding, and JSON serialization", () => {
    const Controls = defineActions({
      move: axis2D({
        wasd: { up: ScanCode.KeyW, down: ScanCode.KeyS, left: ScanCode.KeyA, right: ScanCode.KeyD },
        stick: GamepadAxis.LeftStick
      }),
      jump: digital(ScanCode.Space, GamepadButton.South),
      fire: digital(MouseButton.Left, GamepadAxis.RightTrigger)
    });

    const platform = createHeadlessPlatform();
    const game = createGame({ mode: "test" })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .start();

    const kb = game.world.requireResource(Keyboard);
    const ms = game.world.requireResource(Mouse);
    const gps = game.world.requireResource(Gamepads);
    const actions = new ActionMap(Controls, kb, ms, gps);

    platform.input.push({ kind: "keyDown", scanCode: ScanCode.KeyW, keyCode: "w" });
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.KeyD, keyCode: "d" });
    platform.input.push({ kind: "gamepadConnected", gamepadId: 1, name: "Pad" });
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.RightTrigger, value: 0.9 });

    game.frame(1 / 60);

    // Diagonal WASD normalized to unit length
    const v = actions.vec2("move");
    expect(v.x).toBeCloseTo(Math.SQRT1_2, 4);
    expect(v.y).toBeCloseTo(Math.SQRT1_2, 4);
    expect(actions.down("fire")).toBe(true);

    // Rebind & serialize
    actions.rebindDigital("jump", [ScanCode.KeyE]);
    const serialized = actions.serializeBindings();
    const restored = new ActionMap(Controls, kb, ms, gps);
    restored.loadBindings(serialized);

    platform.input.push({ kind: "keyDown", scanCode: ScanCode.KeyE, keyCode: "e" });
    game.frame(1 / 60);
    expect(restored.down("jump")).toBe(true);

    // ActionMap registered directly via createActionResource + DPI-scaled logical mouse coords
    const ControlsRes = createActionResource("Player", Controls);
    const dpiPlat = createHeadlessPlatform({ dpiScale: 2 });
    let sawJumpInSystem = false;
    const game2 = createGame({ mode: "test" })
      .insertResource(PlatformResource, dpiPlat)
      .use(InputFeature)
      .use(ControlsRes)
      .addSystem(
        Update,
        system({ input: ControlsRes }, ({ input }) => {
          sawJumpInSystem = input.down("jump");
        })
      )
      .start();

    dpiPlat.input.push({ kind: "mouseMove", x: 200, y: 100, deltaX: 10, deltaY: 20 });
    dpiPlat.input.push({ kind: "keyDown", scanCode: ScanCode.Space, keyCode: " " });
    game2.frame(1 / 60);

    expect(game2.world.requireResource(Mouse).logicalX).toBe(100);
    expect(game2.world.requireResource(Mouse).logicalY).toBe(50);
    expect(sawJumpInSystem).toBe(true);
    expect(game2.world.requireResource(ControlsRes).down("jump")).toBe(true);
    expect(game2.world.requireResource(ControlsRes.token).down("jump")).toBe(true);
    expect(ControlsRes.feature).toBe(ControlsRes);
  });
});
