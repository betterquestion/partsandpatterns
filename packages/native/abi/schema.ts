export interface AbiEnumDef {
  readonly name: string,
  readonly cPrefix: string,
  readonly values: ReadonlyArray<{ readonly name: string, readonly value: number }>
}

export interface AbiStructField {
  readonly name: string,
  readonly type: "u8" | "u16" | "u32" | "i32" | "f32" | "f64"
}

export interface AbiStructDef {
  readonly name: string,
  readonly fields: readonly AbiStructField[]
}

export const ABI_SCHEMA = {
  version: 1,
  enums: [
    {
      name: "CapabilityId",
      cPrefix: "PARTS_AND_PATTERNS_CAP_",
      values: [
        { name: "Application", value: 1 },
        { name: "Windowing", value: 2 },
        { name: "Presentation", value: 3 },
        { name: "Gpu", value: 4 },
        { name: "Input", value: 5 },
        { name: "Filesystem", value: 6 },
        { name: "Http", value: 7 },
        { name: "Audio", value: 8 },
        { name: "Physics2D", value: 9 },
        { name: "Physics3D", value: 10 },
        { name: "Reconstruction", value: 11 }
      ]
    },
    {
      name: "AppLifecyclePhase",
      cPrefix: "PARTS_AND_PATTERNS_PHASE_",
      values: [
        { name: "Active", value: 0 },
        { name: "Backgrounding", value: 1 },
        { name: "Suspended", value: 2 },
        { name: "Resuming", value: 3 },
        { name: "Terminating", value: 4 }
      ]
    },
    {
      name: "CursorMode",
      cPrefix: "PARTS_AND_PATTERNS_CURSOR_",
      values: [
        { name: "Visible", value: 0 },
        { name: "Hidden", value: 1 },
        { name: "Locked", value: 2 },
        { name: "Confined", value: 3 }
      ]
    },
    {
      name: "PlatformEventKind",
      cPrefix: "PARTS_AND_PATTERNS_EVT_",
      values: [
        { name: "Lifecycle", value: 1 },
        { name: "WindowResized", value: 2 },
        { name: "WindowCloseRequested", value: 3 },
        { name: "WindowFocus", value: 4 },
        { name: "KeyDown", value: 10 },
        { name: "KeyUp", value: 11 },
        { name: "MouseMove", value: 12 },
        { name: "MouseButtonDown", value: 13 },
        { name: "MouseButtonUp", value: 14 },
        { name: "MouseWheel", value: 15 },
        { name: "GamepadConnected", value: 20 },
        { name: "GamepadDisconnected", value: 21 },
        { name: "GamepadButtonDown", value: 22 },
        { name: "GamepadButtonUp", value: 23 },
        { name: "GamepadAxis", value: 24 },
        { name: "TextInput", value: 30 },
        { name: "TextComposition", value: 31 },
        { name: "TouchDown", value: 40 },
        { name: "TouchMove", value: 41 },
        { name: "TouchUp", value: 42 }
      ]
    }
  ] satisfies readonly AbiEnumDef[],
  structs: [
    {
      name: "KeyEventRecord",
      fields: [
        { name: "kind", type: "u32" },
        { name: "scanCode", type: "u32" },
        { name: "keyCode", type: "u32" },
        { name: "modifiers", type: "u32" },
        { name: "repeat", type: "u8" }
      ]
    },
    {
      name: "MouseMoveRecord",
      fields: [
        { name: "x", type: "f32" },
        { name: "y", type: "f32" },
        { name: "deltaX", type: "f32" },
        { name: "deltaY", type: "f32" }
      ]
    },
    {
      name: "GamepadAxisRecord",
      fields: [
        { name: "gamepadId", type: "u32" },
        { name: "axis", type: "u32" },
        { name: "value", type: "f32" }
      ]
    }
  ] satisfies readonly AbiStructDef[]
} as const;
