#include "host_internal.h"

static JSValue js_request_quit(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)ctx; (void)this_val; (void)argc; (void)argv;
  g_host.quit_requested = true;
  return JS_UNDEFINED;
}

static void get_window_metrics_values(int *lw, int *lh, int *pw, int *ph, double *dpi_scale, double *display_scale) {
  *lw = 0;
  *lh = 0;
  *pw = 0;
  *ph = 0;
  *dpi_scale = 1.0;
  *display_scale = 1.0;
  if (!g_host.window) return;

  SDL_GetWindowSize(g_host.window, lw, lh);
  SDL_GetWindowSizeInPixels(g_host.window, pw, ph);
  if (*pw <= 0) *pw = *lw;
  if (*ph <= 0) *ph = *lh;

  float density = SDL_GetWindowPixelDensity(g_host.window);
  float dscale = SDL_GetWindowDisplayScale(g_host.window);
  if (dscale > 0.0f) *display_scale = (double)dscale;
  if (density > 0.0f) {
    *dpi_scale = (double)density;
  } else if (*lw > 0 && *pw > 0) {
    *dpi_scale = (double)(*pw) / (double)(*lw);
  }
}

static JSValue js_get_window_size(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  int w = 0, h = 0;
  if (g_host.window) {
    SDL_GetWindowSize(g_host.window, &w, &h);
  }
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "width", JS_NewInt32(ctx, w));
  JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, h));
  return obj;
}

static JSValue js_get_window_metrics(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  int lw = 0, lh = 0, pw = 0, ph = 0;
  double dpi_scale = 1.0, display_scale = 1.0;
  get_window_metrics_values(&lw, &lh, &pw, &ph, &dpi_scale, &display_scale);
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "logicalWidth", JS_NewInt32(ctx, lw));
  JS_SetPropertyStr(ctx, obj, "logicalHeight", JS_NewInt32(ctx, lh));
  JS_SetPropertyStr(ctx, obj, "pixelWidth", JS_NewInt32(ctx, pw));
  JS_SetPropertyStr(ctx, obj, "pixelHeight", JS_NewInt32(ctx, ph));
  JS_SetPropertyStr(ctx, obj, "dpiScale", JS_NewFloat64(ctx, dpi_scale));
  JS_SetPropertyStr(ctx, obj, "displayScale", JS_NewFloat64(ctx, display_scale));
  return obj;
}

static bool apply_window_cursor_mode(PartsAndPatternsCursorMode mode) {
  g_host.cursor_mode = mode;
  if (!g_host.window) return true;

  switch (mode) {
    case PARTS_AND_PATTERNS_CURSOR_VISIBLE:
      SDL_SetWindowRelativeMouseMode(g_host.window, false);
      SDL_SetWindowMouseGrab(g_host.window, false);
      SDL_SetWindowMouseRect(g_host.window, NULL);
      SDL_ShowCursor();
      return true;
    case PARTS_AND_PATTERNS_CURSOR_HIDDEN:
      SDL_SetWindowRelativeMouseMode(g_host.window, false);
      SDL_SetWindowMouseGrab(g_host.window, false);
      SDL_SetWindowMouseRect(g_host.window, NULL);
      SDL_HideCursor();
      return true;
    case PARTS_AND_PATTERNS_CURSOR_LOCKED: {
      SDL_SetWindowMouseRect(g_host.window, NULL);
      SDL_SetWindowMouseGrab(g_host.window, false);
      bool rel_ok = SDL_SetWindowRelativeMouseMode(g_host.window, true);
      if (!rel_ok) {
        SDL_HideCursor();
      }
      return rel_ok;
    }
    case PARTS_AND_PATTERNS_CURSOR_CONFINED: {
      SDL_SetWindowRelativeMouseMode(g_host.window, false);
      SDL_ShowCursor();
      int w = 0, h = 0;
      SDL_GetWindowSize(g_host.window, &w, &h);
      SDL_Rect rect = { 0, 0, w > 0 ? w : 1, h > 0 ? h : 1 };
      bool rect_ok = SDL_SetWindowMouseRect(g_host.window, &rect);
      bool grab_ok = SDL_SetWindowMouseGrab(g_host.window, true);
      return rect_ok || grab_ok;
    }
    default:
      return false;
  }
}

static JSValue js_set_cursor_mode(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "setCursorMode requires a CursorMode value");
  int32_t mode = 0;
  if (JS_ToInt32(ctx, &mode, argv[0]) != 0) return JS_EXCEPTION;
  if (mode < PARTS_AND_PATTERNS_CURSOR_VISIBLE || mode > PARTS_AND_PATTERNS_CURSOR_CONFINED) {
    return JS_ThrowRangeError(ctx, "Invalid CursorMode value: %d", mode);
  }
  bool ok = apply_window_cursor_mode((PartsAndPatternsCursorMode)mode);
  return JS_NewBool(ctx, ok);
}

static JSValue js_get_cursor_mode(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewInt32(ctx, (int32_t)g_host.cursor_mode);
}

static JSValue js_set_text_input_enabled(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "setTextInputEnabled requires a boolean");
  bool enabled = false;
  if (!js_to_bool_checked(ctx, argv[0], &enabled)) return JS_EXCEPTION;
  if (!g_host.window) return JS_FALSE;
  bool ok = enabled ? SDL_StartTextInput(g_host.window) : SDL_StopTextInput(g_host.window);
  return JS_NewBool(ctx, ok);
}

static JSValue js_get_clipboard_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  if (!SDL_HasClipboardText()) return JS_NewString(ctx, "");
  char *text = SDL_GetClipboardText();
  if (!text) return JS_NewString(ctx, "");
  JSValue res = JS_NewString(ctx, text);
  SDL_free(text);
  return res;
}

static JSValue js_set_clipboard_text(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "setClipboardText requires a string");
  if (!JS_IsString(argv[0])) return JS_ThrowTypeError(ctx, "setClipboardText argument must be a string");
  const char *text = JS_ToCString(ctx, argv[0]);
  if (!text) return JS_EXCEPTION;
  bool ok = SDL_SetClipboardText(text);
  JS_FreeCString(ctx, text);
  return JS_NewBool(ctx, ok);
}

static SDL_Gamepad *find_open_gamepad(SDL_JoystickID id) {
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (g_host.gamepads[i].in_use && g_host.gamepads[i].id == id) {
      return g_host.gamepads[i].pad;
    }
  }
  return NULL;
}

static SDL_Gamepad *open_gamepad_slot(SDL_JoystickID id) {
  SDL_Gamepad *existing = find_open_gamepad(id);
  if (existing) return existing;
  SDL_Gamepad *pad = SDL_OpenGamepad(id);
  if (!pad) return NULL;
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (!g_host.gamepads[i].in_use) {
      g_host.gamepads[i].in_use = true;
      g_host.gamepads[i].id = id;
      g_host.gamepads[i].pad = pad;
      return pad;
    }
  }
  SDL_CloseGamepad(pad);
  return NULL;
}

static void close_gamepad_slot(SDL_JoystickID id) {
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (g_host.gamepads[i].in_use && g_host.gamepads[i].id == id) {
      if (g_host.gamepads[i].pad) {
        SDL_CloseGamepad(g_host.gamepads[i].pad);
      }
      g_host.gamepads[i].in_use = false;
      g_host.gamepads[i].id = 0;
      g_host.gamepads[i].pad = NULL;
      return;
    }
  }
}

void close_all_gamepads(void) {
  for (int i = 0; i < MAX_GAMEPADS; i++) {
    if (g_host.gamepads[i].in_use) {
      if (g_host.gamepads[i].pad) {
        SDL_CloseGamepad(g_host.gamepads[i].pad);
      }
      g_host.gamepads[i].in_use = false;
      g_host.gamepads[i].id = 0;
      g_host.gamepads[i].pad = NULL;
    }
  }
}

static JSValue js_rumble_gamepad(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_ThrowTypeError(ctx, "rumbleGamepad requires (gamepadId, lowFrequency, highFrequency, durationMs)");
  uint32_t gamepad_id = 0;
  double low_f = 0.0, high_f = 0.0, dur_ms = 0.0;
  if (JS_ToUint32(ctx, &gamepad_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &low_f, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &high_f, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &dur_ms, argv[3]) != 0) return JS_EXCEPTION;

  SDL_Gamepad *pad = find_open_gamepad((SDL_JoystickID)gamepad_id);
  if (!pad) return JS_FALSE;

  if (!isfinite(low_f) || low_f < 0.0) low_f = 0.0;
  if (low_f > 1.0) low_f = 1.0;
  if (!isfinite(high_f) || high_f < 0.0) high_f = 0.0;
  if (high_f > 1.0) high_f = 1.0;
  if (!isfinite(dur_ms) || dur_ms < 0.0) dur_ms = 0.0;
  if (dur_ms > 60000.0) dur_ms = 60000.0;

  Uint16 low_u16 = (Uint16)(low_f * 65535.0 + 0.5);
  Uint16 high_u16 = (Uint16)(high_f * 65535.0 + 0.5);
  Uint32 duration_u32 = (Uint32)(dur_ms + 0.5);
  bool ok = SDL_RumbleGamepad(pad, low_u16, high_u16, duration_u32);
  return JS_NewBool(ctx, ok);
}

static const char *map_gamepad_button_name(Uint8 button) {
  switch ((SDL_GamepadButton)button) {
    case SDL_GAMEPAD_BUTTON_SOUTH: return "South";
    case SDL_GAMEPAD_BUTTON_EAST: return "East";
    case SDL_GAMEPAD_BUTTON_WEST: return "West";
    case SDL_GAMEPAD_BUTTON_NORTH: return "North";
    case SDL_GAMEPAD_BUTTON_BACK: return "Back";
    case SDL_GAMEPAD_BUTTON_GUIDE: return "Guide";
    case SDL_GAMEPAD_BUTTON_START: return "Start";
    case SDL_GAMEPAD_BUTTON_LEFT_STICK: return "LeftStick";
    case SDL_GAMEPAD_BUTTON_RIGHT_STICK: return "RightStick";
    case SDL_GAMEPAD_BUTTON_LEFT_SHOULDER: return "LeftShoulder";
    case SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER: return "RightShoulder";
    case SDL_GAMEPAD_BUTTON_DPAD_UP: return "DPadUp";
    case SDL_GAMEPAD_BUTTON_DPAD_DOWN: return "DPadDown";
    case SDL_GAMEPAD_BUTTON_DPAD_LEFT: return "DPadLeft";
    case SDL_GAMEPAD_BUTTON_DPAD_RIGHT: return "DPadRight";
    case SDL_GAMEPAD_BUTTON_MISC1: return "Misc1";
    case SDL_GAMEPAD_BUTTON_RIGHT_PADDLE1: return "RightPaddle1";
    case SDL_GAMEPAD_BUTTON_LEFT_PADDLE1: return "LeftPaddle1";
    case SDL_GAMEPAD_BUTTON_RIGHT_PADDLE2: return "RightPaddle2";
    case SDL_GAMEPAD_BUTTON_LEFT_PADDLE2: return "LeftPaddle2";
    case SDL_GAMEPAD_BUTTON_TOUCHPAD: return "Touchpad";
    default: return NULL;
  }
}

static const char *map_gamepad_axis_name(Uint8 axis) {
  switch ((SDL_GamepadAxis)axis) {
    case SDL_GAMEPAD_AXIS_LEFTX: return "LeftStickX";
    case SDL_GAMEPAD_AXIS_LEFTY: return "LeftStickY";
    case SDL_GAMEPAD_AXIS_RIGHTX: return "RightStickX";
    case SDL_GAMEPAD_AXIS_RIGHTY: return "RightStickY";
    case SDL_GAMEPAD_AXIS_LEFT_TRIGGER: return "LeftTrigger";
    case SDL_GAMEPAD_AXIS_RIGHT_TRIGGER: return "RightTrigger";
    default: return NULL;
  }
}

JSValue poll_sdl_events_to_js(JSContext *ctx) {
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  uint32_t idx = 0;
  SDL_Event ev;
  while (SDL_PollEvent(&ev)) {
    if (ev.type == SDL_EVENT_QUIT) {
      g_host.quit_requested = true;
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "lifecycle"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_LIFECYCLE));
        JS_SetPropertyStr(ctx, obj, "phase", JS_NewInt32(ctx, PARTS_AND_PATTERNS_PHASE_TERMINATING));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
      continue;
    }

    if (
      ev.type == SDL_EVENT_WILL_ENTER_BACKGROUND ||
      ev.type == SDL_EVENT_DID_ENTER_BACKGROUND ||
      ev.type == SDL_EVENT_WILL_ENTER_FOREGROUND ||
      ev.type == SDL_EVENT_DID_ENTER_FOREGROUND ||
      ev.type == SDL_EVENT_TERMINATING
    ) {
      PartsAndPatternsAppLifecyclePhase phase = PARTS_AND_PATTERNS_PHASE_ACTIVE;
      if (ev.type == SDL_EVENT_WILL_ENTER_BACKGROUND) phase = PARTS_AND_PATTERNS_PHASE_BACKGROUNDING;
      else if (ev.type == SDL_EVENT_DID_ENTER_BACKGROUND) phase = PARTS_AND_PATTERNS_PHASE_SUSPENDED;
      else if (ev.type == SDL_EVENT_WILL_ENTER_FOREGROUND) phase = PARTS_AND_PATTERNS_PHASE_RESUMING;
      else if (ev.type == SDL_EVENT_DID_ENTER_FOREGROUND) phase = PARTS_AND_PATTERNS_PHASE_ACTIVE;
      else if (ev.type == SDL_EVENT_TERMINATING) {
        phase = PARTS_AND_PATTERNS_PHASE_TERMINATING;
        g_host.quit_requested = true;
      }
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "lifecycle"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_LIFECYCLE));
        JS_SetPropertyStr(ctx, obj, "phase", JS_NewInt32(ctx, (int32_t)phase));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (
      ev.type == SDL_EVENT_WINDOW_RESIZED ||
      ev.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED ||
      ev.type == SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED
    ) {
      int lw = 0, lh = 0, pw = 0, ph = 0;
      double dpi_scale = 1.0, display_scale = 1.0;
      get_window_metrics_values(&lw, &lh, &pw, &ph, &dpi_scale, &display_scale);
      if (ev.type == SDL_EVENT_WINDOW_RESIZED && ev.window.data1 > 0 && ev.window.data2 > 0) {
        lw = ev.window.data1;
        lh = ev.window.data2;
        if (pw <= 0 || ph <= 0) {
          pw = (int)(lw * dpi_scale + 0.5);
          ph = (int)(lh * dpi_scale + 0.5);
        }
      } else if (ev.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED && ev.window.data1 > 0 && ev.window.data2 > 0) {
        pw = ev.window.data1;
        ph = ev.window.data2;
        if (lw > 0) dpi_scale = (double)pw / (double)lw;
      }
      if (g_host.cursor_mode == PARTS_AND_PATTERNS_CURSOR_CONFINED && g_host.window) {
        SDL_Rect rect = { 0, 0, lw > 0 ? lw : 1, lh > 0 ? lh : 1 };
        SDL_SetWindowMouseRect(g_host.window, &rect);
      }
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "windowResized"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_WINDOWRESIZED));
        JS_SetPropertyStr(ctx, obj, "width", JS_NewInt32(ctx, lw));
        JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, lh));
        JS_SetPropertyStr(ctx, obj, "pixelWidth", JS_NewInt32(ctx, pw));
        JS_SetPropertyStr(ctx, obj, "pixelHeight", JS_NewInt32(ctx, ph));
        JS_SetPropertyStr(ctx, obj, "dpiScale", JS_NewFloat64(ctx, dpi_scale));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_WINDOW_FOCUS_GAINED || ev.type == SDL_EVENT_WINDOW_FOCUS_LOST) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "windowFocus"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_WINDOWFOCUS));
        JS_SetPropertyStr(ctx, obj, "focused", JS_NewBool(ctx, ev.type == SDL_EVENT_WINDOW_FOCUS_GAINED));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_WINDOW_CLOSE_REQUESTED) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "windowCloseRequested"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_WINDOWCLOSEREQUESTED));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_KEY_DOWN || ev.type == SDL_EVENT_KEY_UP) {
      PartsAndPatternsKeyEventRecord rec;
      rec.kind = ev.type == SDL_EVENT_KEY_DOWN ? PARTS_AND_PATTERNS_EVT_KEYDOWN : PARTS_AND_PATTERNS_EVT_KEYUP;
      rec.scanCode = (uint32_t)ev.key.scancode;
      rec.keyCode = (uint32_t)ev.key.key;
      rec.modifiers = (uint32_t)ev.key.mod;
      rec.repeat = ev.key.repeat ? 1U : 0U;

      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, rec.kind == PARTS_AND_PATTERNS_EVT_KEYDOWN ? "keyDown" : "keyUp"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, rec.kind));
        JS_SetPropertyStr(ctx, obj, "scanCode", JS_NewString(ctx, SDL_GetScancodeName(ev.key.scancode)));
        JS_SetPropertyStr(ctx, obj, "keyCode", JS_NewString(ctx, SDL_GetKeyName(ev.key.key)));
        JS_SetPropertyStr(ctx, obj, "modifiers", JS_NewUint32(ctx, rec.modifiers));
        JS_SetPropertyStr(ctx, obj, "repeat", JS_NewBool(ctx, rec.repeat != 0));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_MOUSE_MOTION) {
      PartsAndPatternsMouseMoveRecord rec;
      rec.x = ev.motion.x;
      rec.y = ev.motion.y;
      rec.deltaX = ev.motion.xrel;
      rec.deltaY = ev.motion.yrel;

      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "mouseMove"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_MOUSEMOVE));
        JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, rec.x));
        JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, rec.y));
        JS_SetPropertyStr(ctx, obj, "deltaX", JS_NewFloat64(ctx, rec.deltaX));
        JS_SetPropertyStr(ctx, obj, "deltaY", JS_NewFloat64(ctx, rec.deltaY));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN || ev.type == SDL_EVENT_MOUSE_BUTTON_UP) {
      const char *btn = "left";
      if (ev.button.button == SDL_BUTTON_RIGHT) btn = "right";
      else if (ev.button.button == SDL_BUTTON_MIDDLE) btn = "middle";
      else if (ev.button.button == SDL_BUTTON_X1) btn = "x1";
      else if (ev.button.button == SDL_BUTTON_X2) btn = "x2";
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        bool is_down = ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN;
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, is_down ? "mouseButtonDown" : "mouseButtonUp"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, is_down ? PARTS_AND_PATTERNS_EVT_MOUSEBUTTONDOWN : PARTS_AND_PATTERNS_EVT_MOUSEBUTTONUP));
        JS_SetPropertyStr(ctx, obj, "button", JS_NewString(ctx, btn));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_MOUSE_WHEEL) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "mouseWheel"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_MOUSEWHEEL));
        JS_SetPropertyStr(ctx, obj, "deltaX", JS_NewFloat64(ctx, ev.wheel.x));
        JS_SetPropertyStr(ctx, obj, "deltaY", JS_NewFloat64(ctx, ev.wheel.y));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_ADDED) {
      SDL_Gamepad *pad = open_gamepad_slot(ev.gdevice.which);
      const char *name = pad ? SDL_GetGamepadName(pad) : SDL_GetGamepadNameForID(ev.gdevice.which);
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "gamepadConnected"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_GAMEPADCONNECTED));
        JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, (uint32_t)ev.gdevice.which));
        JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, name ? name : "Gamepad"));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_REMOVED) {
      close_gamepad_slot(ev.gdevice.which);
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "gamepadDisconnected"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_GAMEPADDISCONNECTED));
        JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, (uint32_t)ev.gdevice.which));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_BUTTON_DOWN || ev.type == SDL_EVENT_GAMEPAD_BUTTON_UP) {
      const char *btn_name = map_gamepad_button_name(ev.gbutton.button);
      if (btn_name) {
        JSValue obj = JS_NewObject(ctx);
        if (!JS_IsException(obj)) {
          bool is_down = ev.type == SDL_EVENT_GAMEPAD_BUTTON_DOWN;
          JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, is_down ? "gamepadButtonDown" : "gamepadButtonUp"));
          JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, is_down ? PARTS_AND_PATTERNS_EVT_GAMEPADBUTTONDOWN : PARTS_AND_PATTERNS_EVT_GAMEPADBUTTONUP));
          JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, (uint32_t)ev.gbutton.which));
          JS_SetPropertyStr(ctx, obj, "button", JS_NewString(ctx, btn_name));
          JS_SetPropertyUint32(ctx, arr, idx++, obj);
        } else {
          JS_FreeValue(ctx, JS_GetException(ctx));
        }
      }
    } else if (ev.type == SDL_EVENT_GAMEPAD_AXIS_MOTION) {
      const char *axis_name = map_gamepad_axis_name(ev.gaxis.axis);
      if (axis_name) {
        float norm = ev.gaxis.value < 0
          ? (float)ev.gaxis.value / 32768.0f
          : (float)ev.gaxis.value / 32767.0f;
        if (norm < -1.0f) norm = -1.0f;
        if (norm > 1.0f) norm = 1.0f;
        if (
          (ev.gaxis.axis == SDL_GAMEPAD_AXIS_LEFT_TRIGGER || ev.gaxis.axis == SDL_GAMEPAD_AXIS_RIGHT_TRIGGER) &&
          norm < 0.0f
        ) {
          norm = 0.0f;
        }
        PartsAndPatternsGamepadAxisRecord rec;
        rec.gamepadId = (uint32_t)ev.gaxis.which;
        rec.axis = (uint32_t)ev.gaxis.axis;
        rec.value = norm;

        JSValue obj = JS_NewObject(ctx);
        if (!JS_IsException(obj)) {
          JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "gamepadAxis"));
          JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_GAMEPADAXIS));
          JS_SetPropertyStr(ctx, obj, "gamepadId", JS_NewUint32(ctx, rec.gamepadId));
          JS_SetPropertyStr(ctx, obj, "axis", JS_NewString(ctx, axis_name));
          JS_SetPropertyStr(ctx, obj, "value", JS_NewFloat64(ctx, rec.value));
          JS_SetPropertyUint32(ctx, arr, idx++, obj);
        } else {
          JS_FreeValue(ctx, JS_GetException(ctx));
        }
      }
    } else if (ev.type == SDL_EVENT_TEXT_INPUT) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "textInput"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_TEXTINPUT));
        JS_SetPropertyStr(ctx, obj, "text", JS_NewString(ctx, ev.text.text ? ev.text.text : ""));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (ev.type == SDL_EVENT_TEXT_EDITING) {
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, "textComposition"));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, PARTS_AND_PATTERNS_EVT_TEXTCOMPOSITION));
        JS_SetPropertyStr(ctx, obj, "text", JS_NewString(ctx, ev.edit.text ? ev.edit.text : ""));
        JS_SetPropertyStr(ctx, obj, "cursor", JS_NewInt32(ctx, ev.edit.start >= 0 ? ev.edit.start : 0));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else if (
      ev.type == SDL_EVENT_FINGER_DOWN ||
      ev.type == SDL_EVENT_FINGER_MOTION ||
      ev.type == SDL_EVENT_FINGER_UP ||
      ev.type == SDL_EVENT_FINGER_CANCELED
    ) {
      int win_w = 0, win_h = 0;
      if (g_host.window) SDL_GetWindowSize(g_host.window, &win_w, &win_h);
      double tx = win_w > 0 ? (double)ev.tfinger.x * (double)win_w : (double)ev.tfinger.x;
      double ty = win_h > 0 ? (double)ev.tfinger.y * (double)win_h : (double)ev.tfinger.y;
      const char *kind_str = "touchUp";
      uint32_t abi_kind = PARTS_AND_PATTERNS_EVT_TOUCHUP;
      if (ev.type == SDL_EVENT_FINGER_DOWN) {
        kind_str = "touchDown";
        abi_kind = PARTS_AND_PATTERNS_EVT_TOUCHDOWN;
      } else if (ev.type == SDL_EVENT_FINGER_MOTION) {
        kind_str = "touchMove";
        abi_kind = PARTS_AND_PATTERNS_EVT_TOUCHMOVE;
      }
      JSValue obj = JS_NewObject(ctx);
      if (!JS_IsException(obj)) {
        JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, kind_str));
        JS_SetPropertyStr(ctx, obj, "abiKind", JS_NewUint32(ctx, abi_kind));
        JS_SetPropertyStr(ctx, obj, "fingerId", JS_NewFloat64(ctx, (double)ev.tfinger.fingerID));
        JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, tx));
        JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, ty));
        JS_SetPropertyUint32(ctx, arr, idx++, obj);
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    }
  }
  return arr;
}

void install_window_bindings(JSContext *ctx, JSValue host_obj) {
  JS_SetPropertyStr(ctx, host_obj, "requestQuit", JS_NewCFunction(ctx, js_request_quit, "requestQuit", 0));
  JS_SetPropertyStr(ctx, host_obj, "getWindowSize", JS_NewCFunction(ctx, js_get_window_size, "getWindowSize", 0));
  JS_SetPropertyStr(ctx, host_obj, "getWindowMetrics", JS_NewCFunction(ctx, js_get_window_metrics, "getWindowMetrics", 0));
  JS_SetPropertyStr(ctx, host_obj, "setCursorMode", JS_NewCFunction(ctx, js_set_cursor_mode, "setCursorMode", 1));
  JS_SetPropertyStr(ctx, host_obj, "getCursorMode", JS_NewCFunction(ctx, js_get_cursor_mode, "getCursorMode", 0));
  JS_SetPropertyStr(ctx, host_obj, "rumbleGamepad", JS_NewCFunction(ctx, js_rumble_gamepad, "rumbleGamepad", 4));
  JS_SetPropertyStr(ctx, host_obj, "setTextInputEnabled", JS_NewCFunction(ctx, js_set_text_input_enabled, "setTextInputEnabled", 1));
  JS_SetPropertyStr(ctx, host_obj, "getClipboardText", JS_NewCFunction(ctx, js_get_clipboard_text, "getClipboardText", 0));
  JS_SetPropertyStr(ctx, host_obj, "setClipboardText", JS_NewCFunction(ctx, js_set_clipboard_text, "setClipboardText", 1));
}
