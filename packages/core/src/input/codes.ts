export const ScanCode = {
  KeyA: "KeyA",
  KeyB: "KeyB",
  KeyC: "KeyC",
  KeyD: "KeyD",
  KeyE: "KeyE",
  KeyF: "KeyF",
  KeyG: "KeyG",
  KeyH: "KeyH",
  KeyI: "KeyI",
  KeyJ: "KeyJ",
  KeyK: "KeyK",
  KeyL: "KeyL",
  KeyM: "KeyM",
  KeyN: "KeyN",
  KeyO: "KeyO",
  KeyP: "KeyP",
  KeyQ: "KeyQ",
  KeyR: "KeyR",
  KeyS: "KeyS",
  KeyT: "KeyT",
  KeyU: "KeyU",
  KeyV: "KeyV",
  KeyW: "KeyW",
  KeyX: "KeyX",
  KeyY: "KeyY",
  KeyZ: "KeyZ",
  Digit0: "Digit0",
  Digit1: "Digit1",
  Digit2: "Digit2",
  Digit3: "Digit3",
  Digit4: "Digit4",
  Digit5: "Digit5",
  Digit6: "Digit6",
  Digit7: "Digit7",
  Digit8: "Digit8",
  Digit9: "Digit9",
  Space: "Space",
  Enter: "Enter",
  Escape: "Escape",
  Tab: "Tab",
  Backspace: "Backspace",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  ShiftLeft: "ShiftLeft",
  ShiftRight: "ShiftRight",
  ControlLeft: "ControlLeft",
  ControlRight: "ControlRight",
  AltLeft: "AltLeft",
  AltRight: "AltRight",
  MetaLeft: "MetaLeft",
  MetaRight: "MetaRight"
} as const;

export type ScanCodeValue = (typeof ScanCode)[keyof typeof ScanCode] | (string & {});

export const MouseButton = {
  Left: "left",
  Right: "right",
  Middle: "middle",
  X1: "x1",
  X2: "x2"
} as const;

export type MouseButtonValue = (typeof MouseButton)[keyof typeof MouseButton];

export const GamepadButton = {
  South: "South",
  East: "East",
  West: "West",
  North: "North",
  LeftShoulder: "LeftShoulder",
  RightShoulder: "RightShoulder",
  Back: "Back",
  Start: "Start",
  Guide: "Guide",
  LeftStick: "LeftStick",
  RightStick: "RightStick",
  DPadUp: "DPadUp",
  DPadDown: "DPadDown",
  DPadLeft: "DPadLeft",
  DPadRight: "DPadRight"
} as const;

export type GamepadButtonValue = (typeof GamepadButton)[keyof typeof GamepadButton] | (string & {});

export const GamepadAxis = {
  LeftStick: "LeftStick",
  RightStick: "RightStick",
  LeftStickX: "LeftStickX",
  LeftStickY: "LeftStickY",
  RightStickX: "RightStickX",
  RightStickY: "RightStickY",
  LeftTrigger: "LeftTrigger",
  RightTrigger: "RightTrigger"
} as const;

export type GamepadAxisValue = (typeof GamepadAxis)[keyof typeof GamepadAxis] | (string & {});
