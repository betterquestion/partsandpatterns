import { describe, expect, it } from "bun:test";
import {
  createGame,
  FixedLast,
  FixedUpdate,
  Last,
  PreUpdate,
  read,
  system,
  Update
} from "../src/app/index.ts";
import { mut, type Mutable } from "../src/ecs/index.ts";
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
  type GamepadsState,
  InputFeature,
  Keyboard,
  type KeyboardState,
  Mouse,
  MouseButton,
  type MouseState,
  normalizeScanCode,
  ScanCode,
  TextInput,
  type TextInputState,
  Touches,
  type TouchesState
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

  it("declares mut() in InputFeature so warnWriteAmbiguities detects unordered access in PreUpdate, FixedLast, and Last", () => {
    const warnings: string[] = [];
    const platform = createHeadlessPlatform();

    createGame({
      mode: "dev",
      warnWriteAmbiguities: true,
      onWarning: msg => warnings.push(msg)
    })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .addSystem(PreUpdate, system({ kb: Keyboard }, () => {}).named("UnorderedPreUpdateReader"))
      .addSystem(FixedLast, system({ gps: Gamepads }, () => {}).named("UnorderedFixedLastReader"))
      .addSystem(Last, system({ ms: Mouse, txt: TextInput, tch: Touches }, () => {}).named("UnorderedLastReader"))
      .start();

    expect(warnings.some(w => w.includes("InputFeature::ingest") && w.includes("UnorderedPreUpdateReader"))).toBe(true);
    expect(warnings.some(w => w.includes("InputFeature::clearFixedEdges") && w.includes("UnorderedFixedLastReader"))).toBe(true);
    expect(warnings.some(w => w.includes("InputFeature::clearFrameEdges") && w.includes("UnorderedLastReader"))).toBe(true);
  });

  it("enforces ExclusiveReadonly on read-only input params and allows mutation with mut()", () => {
    const platform = createHeadlessPlatform();
    let enabledAfterMut = false;

    const readonlyCheck = system(
      { kb: Keyboard, ms: Mouse, gps: Gamepads, txt: TextInput, tch: Touches },
      ({ kb, ms, gps, txt, tch }) => {
        void kb.down(ScanCode.KeyA);
        void ms.down(MouseButton.Left);
        void gps.first()?.axis(GamepadAxis.LeftStickX);
        void txt.text;
        void tch.all();

        // @ts-expect-error read-only Keyboard must not expose internal mutators
        void kb._onKeyDown;
        // @ts-expect-error read-only Keyboard must not expose frame edge clearing
        void kb._clearFrameEdges;
        // @ts-expect-error read-only Mouse must not expose setCursorMode
        void ms.setCursorMode;
        // @ts-expect-error read-only Mouse must not expose internal mutators
        void ms._onMove;
        // @ts-expect-error read-only Gamepads must not expose _connect
        void gps._connect;
        // @ts-expect-error read-only GamepadDevice must not expose _onAxis
        void gps.first()?._onAxis;
        // @ts-expect-error read-only GamepadDevice must not expose rumble
        void gps.first()?.rumble;
        // @ts-expect-error read-only TextInput must not expose _appendText
        void txt._appendText;
        // @ts-expect-error read-only Touches must not expose _onDown
        void tch._onDown;
      }
    );

    const mutableCheck = system(
      { kb: mut(Keyboard), ms: mut(Mouse), gps: mut(Gamepads), txt: mut(TextInput), tch: mut(Touches) },
      ({ kb, ms, gps, txt, tch }) => {
        const kbTyped: KeyboardState = kb;
        const msTyped: MouseState = ms;
        const gpsTyped: GamepadsState = gps;
        const txtTyped: TextInputState = txt;
        const tchTyped: TouchesState = tch;
        const kbFromMut: Mutable<Keyboard> = kbTyped;
        const msFromMut: Mutable<Mouse> = msTyped;
        const gpsFromMut: Mutable<Gamepads> = gpsTyped;
        const txtFromMut: Mutable<TextInput> = txtTyped;
        const tchFromMut: Mutable<Touches> = tchTyped;
        void kbFromMut;
        void msFromMut;
        void gpsFromMut;
        void txtFromMut;
        void tchFromMut;
        txt.enabled = true;
        ms.setCursorMode(CursorMode.Hidden);
        enabledAfterMut = txt.enabled;
      }
    );

    const game = createGame({ mode: "test" })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .addSystem(Update, readonlyCheck)
      .addSystem(Update, mutableCheck)
      .start();

    game.frame(1 / 60);
    expect(enabledAfterMut).toBe(true);
    expect(platform.windowing.cursorMode).toBe(CursorMode.Hidden);
  });

  it("tracks previous-tick GamepadAxis threshold edges for ActionMap.pressed and released", () => {
    const Controls = defineActions({
      fire: digital(GamepadAxis.RightTrigger),
      dash: { kind: "digital", bindings: [GamepadAxis.LeftStickX], triggerThreshold: 0.4 },
      invalidThreshold: { kind: "digital", bindings: [GamepadAxis.RightTrigger], triggerThreshold: Number.NEGATIVE_INFINITY }
    });
    const ControlsRes = createActionResource("PadEdges", Controls);
    const platform = createHeadlessPlatform();

    const fixedEvents: string[] = [];
    const updateEvents: string[] = [];

    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .use(ControlsRes)
      .addSystem(FixedUpdate, system({ input: ControlsRes }, ({ input }) => {
        fixedEvents.push(
          `f:${input.down("fire") ? 1 : 0}${input.pressed("fire", true) ? "P" : ""}${input.released("fire", true) ? "R" : ""}`
        );
      }))
      .addSystem(Update, system({ input: ControlsRes }, ({ input }) => {
        updateEvents.push(
          `u:${input.down("fire") ? 1 : 0}${input.pressed("fire") ? "P" : ""}${input.released("fire") ? "R" : ""}` +
          `|d:${input.down("dash") ? 1 : 0}${input.pressed("dash") ? "P" : ""}${input.released("dash") ? "R" : ""}`
        );
      }))
      .start();

    platform.input.push({ kind: "gamepadConnected", gamepadId: 1, name: "Pad" });
    // Frame 1: trigger rises above threshold; run 2 fixed ticks so fixed press fires once
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.RightTrigger, value: 0.9 });
    game.frame(2 / 60);

    // Frame 2: held above threshold (and updated with another above-threshold value) -> no edges
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.RightTrigger, value: 0.85 });
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.LeftStickX, value: 0.6 });
    game.frame(1 / 60);

    // Frame 3: trigger drops below threshold; run 2 fixed ticks so fixed release fires once
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.RightTrigger, value: 0.1 });
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.LeftStickX, value: 0.2 });
    game.frame(2 / 60);

    // Frame 4: fast tap (up and back down within one frame) fires both press and release edges
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.RightTrigger, value: 0.9 });
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.RightTrigger, value: 0.0 });
    game.frame(1 / 60);

    // Frame 5: 0-fixed-tick frame where trigger presses above threshold; Update sees press immediately,
    // FixedUpdate sees it on Frame 6 when a fixed tick finally runs.
    platform.input.push({ kind: "gamepadAxis", gamepadId: 1, axis: GamepadAxis.RightTrigger, value: 0.9 });
    game.frame(0.002);
    // Frame 6: 1 fixed tick, trigger still held -> FixedUpdate sees buffered press, Update sees no new edge
    game.frame(1 / 60);

    const actions = game.world.requireResource(ControlsRes);
    expect(actions.down("invalidThreshold")).toBe(false);
    expect(actions.pressed("invalidThreshold")).toBe(false);
    expect(actions.released("invalidThreshold")).toBe(false);

    expect(fixedEvents).toEqual([
      "f:1P",
      "f:1",
      "f:1",
      "f:0R",
      "f:0",
      "f:0PR",
      "f:1P"
    ]);
    expect(updateEvents).toEqual([
      "u:1P|d:0",
      "u:1|d:1P",
      "u:0R|d:0R",
      "u:0PR|d:0",
      "u:1P|d:0",
      "u:1|d:0"
    ]);
  });

  it("releases logical key recorded on keyDown even when modifiers change before keyUp", () => {
    const platform = createHeadlessPlatform();
    const log: string[] = [];

    const game = createGame({ mode: "test" })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .addSystem(Update, system({ kb: Keyboard }, ({ kb }) => {
        log.push(
          `scanA:${kb.down(ScanCode.KeyA) ? 1 : 0}` +
          `,a:${kb.keyDown("a") ? 1 : 0}${kb.keyJustPressed("a") ? "P" : ""}${kb.keyJustReleased("a") ? "R" : ""}` +
          `,A:${kb.keyDown("A") ? 1 : 0}` +
          `,shift:${kb.keyDown("Shift") ? 1 : 0}`
        );
      }))
      .start();

    // Press KeyA ("a")
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.KeyA, keyCode: "a" });
    game.frame(1 / 60);

    // Hold repeat + press ShiftLeft ("Shift") + shifted repeat of KeyA ("A")
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.KeyA, keyCode: "a", repeat: true });
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.ShiftLeft, keyCode: "Shift" });
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.KeyA, keyCode: "A", repeat: true });
    game.frame(1 / 60);

    // Release KeyA while Shift is held (OS reports keyCode "A") -> must release "a", not leave it stuck
    platform.input.push({ kind: "keyUp", scanCode: ScanCode.KeyA, keyCode: "A" });
    game.frame(1 / 60);

    // Pressing ShiftRight while ShiftLeft is held, then releasing ShiftLeft must keep logical "Shift" held
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.ShiftRight, keyCode: "Shift" });
    platform.input.push({ kind: "keyUp", scanCode: ScanCode.ShiftLeft, keyCode: "Shift" });
    game.frame(1 / 60);

    // Releasing ShiftRight clears logical "Shift"
    platform.input.push({ kind: "keyUp", scanCode: ScanCode.ShiftRight, keyCode: "Shift" });
    game.frame(1 / 60);

    expect(log).toEqual([
      "scanA:1,a:1P,A:0,shift:0",
      "scanA:1,a:1,A:0,shift:1",
      "scanA:0,a:0R,A:0,shift:1",
      "scanA:0,a:0,A:0,shift:1",
      "scanA:0,a:0,A:0,shift:0"
    ]);
  });

  it("produces finite clamped GamepadDevice axis values across extreme deadzones and raw inputs", () => {
    const platform = createHeadlessPlatform();
    const game = createGame({ mode: "test" })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .start();

    platform.input.push({ kind: "gamepadConnected", gamepadId: 1, name: "Pad" });
    game.frame(1 / 60);

    const pad = game.world.requireResource(Gamepads).get(1)!;

    // deadzone === 1 and |raw| === 1 must not produce NaN
    pad.deadzone = 1;
    pad._onAxis(GamepadAxis.LeftStickX, 1);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0);
    expect(Number.isFinite(pad.axis(GamepadAxis.LeftStickX))).toBe(true);
    pad._onAxis(GamepadAxis.LeftStickX, -1);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0);

    // deadzone > 1 and Infinity -> 0
    pad.deadzone = 1.5;
    pad._onAxis(GamepadAxis.LeftStickX, 1);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0);
    pad.deadzone = Number.POSITIVE_INFINITY;
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0);

    // negative or NaN deadzone clamps to 0
    pad.deadzone = -0.5;
    pad._onAxis(GamepadAxis.LeftStickX, 0.5);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0.5);
    pad.deadzone = Number.NaN;
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0.5);

    // |raw| > 1 clamps to [-1, 1] for both rawAxis and axis
    pad.deadzone = 0.15;
    pad._onAxis(GamepadAxis.LeftStickX, 2.5);
    expect(pad.rawAxis(GamepadAxis.LeftStickX)).toBe(1);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(1);
    pad._onAxis(GamepadAxis.LeftStickX, -3.2);
    expect(pad.rawAxis(GamepadAxis.LeftStickX)).toBe(-1);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(-1);

    // Non-finite raw values sanitize to 0
    pad._onAxis(GamepadAxis.LeftStickX, Number.NaN);
    expect(pad.rawAxis(GamepadAxis.LeftStickX)).toBe(0);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0);
    pad._onAxis(GamepadAxis.LeftStickX, Number.POSITIVE_INFINITY);
    expect(pad.rawAxis(GamepadAxis.LeftStickX)).toBe(0);
    expect(pad.axis(GamepadAxis.LeftStickX)).toBe(0);
  });

  it("normalizes SDL3 scancode names for punctuation, brackets, keypad, navigation, function keys, and platform modifiers", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      // Letters & digits
      ["W", ScanCode.KeyW],
      ["a", ScanCode.KeyA],
      ["0", ScanCode.Digit0],
      ["9", ScanCode.Digit9],
      // Punctuation & brackets
      ["-", ScanCode.Minus],
      ["=", ScanCode.Equal],
      ["[", ScanCode.BracketLeft],
      ["]", ScanCode.BracketRight],
      ["\\", ScanCode.Backslash],
      ["#", ScanCode.IntlHash],
      [";", ScanCode.Semicolon],
      ["'", ScanCode.Quote],
      ["`", ScanCode.Backquote],
      [",", ScanCode.Comma],
      [".", ScanCode.Period],
      ["/", ScanCode.Slash],
      ["NonUSBackslash", ScanCode.IntlBackslash],
      // Navigation & control
      ["Up", ScanCode.ArrowUp],
      ["Down", ScanCode.ArrowDown],
      ["Left", ScanCode.ArrowLeft],
      ["Right", ScanCode.ArrowRight],
      ["Return", ScanCode.Enter],
      ["Insert", ScanCode.Insert],
      ["Delete", ScanCode.Delete],
      ["Home", ScanCode.Home],
      ["End", ScanCode.End],
      ["PageUp", ScanCode.PageUp],
      ["PageDown", ScanCode.PageDown],
      // Locks & system
      ["CapsLock", ScanCode.CapsLock],
      ["Numlock", ScanCode.NumLock],
      ["ScrollLock", ScanCode.ScrollLock],
      ["PrintScreen", ScanCode.PrintScreen],
      ["Pause", ScanCode.Pause],
      ["Application", ScanCode.ContextMenu],
      ["Menu", ScanCode.ContextMenu],
      // Function keys F1-F12
      ["F1", ScanCode.F1],
      ["F6", ScanCode.F6],
      ["F12", ScanCode.F12],
      // Keypad
      ["Keypad 0", ScanCode.Numpad0],
      ["Keypad 5", ScanCode.Numpad5],
      ["Keypad 9", ScanCode.Numpad9],
      ["Keypad /", ScanCode.NumpadDivide],
      ["Keypad *", ScanCode.NumpadMultiply],
      ["Keypad -", ScanCode.NumpadSubtract],
      ["Keypad +", ScanCode.NumpadAdd],
      ["Keypad Enter", ScanCode.NumpadEnter],
      ["Keypad .", ScanCode.NumpadDecimal],
      ["Keypad =", ScanCode.NumpadEqual],
      ["Keypad ,", ScanCode.NumpadComma],
      // Modifiers including macOS/Windows SDL3 platform overrides
      ["Left Shift", ScanCode.ShiftLeft],
      ["Right Shift", ScanCode.ShiftRight],
      ["Left Ctrl", ScanCode.ControlLeft],
      ["Right Ctrl", ScanCode.ControlRight],
      ["Left Alt", ScanCode.AltLeft],
      ["Right Alt", ScanCode.AltRight],
      ["Left Option", ScanCode.AltLeft],
      ["Right Option", ScanCode.AltRight],
      ["Left GUI", ScanCode.MetaLeft],
      ["Right GUI", ScanCode.MetaRight],
      ["Left Command", ScanCode.MetaLeft],
      ["Right Command", ScanCode.MetaRight],
      ["Left Windows", ScanCode.MetaLeft],
      ["Right Windows", ScanCode.MetaRight]
    ];

    for(const [raw, expected] of cases) {
      expect(normalizeScanCode(raw)).toBe(expected);
    }

    // End-to-end ingestion through InputFeature with SDL3 raw scancode names
    const platform = createHeadlessPlatform();
    const game = createGame({ mode: "test" })
      .insertResource(PlatformResource, platform)
      .use(InputFeature)
      .start();

    platform.input.push({ kind: "keyDown", scanCode: "[", keyCode: "[" });
    platform.input.push({ kind: "keyDown", scanCode: "Keypad Enter", keyCode: "Enter" });
    platform.input.push({ kind: "keyDown", scanCode: "PageDown", keyCode: "PageDown" });
    platform.input.push({ kind: "keyDown", scanCode: "F11", keyCode: "F11" });
    game.frame(1 / 60);

    const kb = game.world.requireResource(Keyboard);
    expect(kb.down(ScanCode.BracketLeft)).toBe(true);
    expect(kb.down(ScanCode.NumpadEnter)).toBe(true);
    expect(kb.down(ScanCode.PageDown)).toBe(true);
    expect(kb.down(ScanCode.F11)).toBe(true);
  });
});
