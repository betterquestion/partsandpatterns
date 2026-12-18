#include "host_internal.h"

static JSValue js_addons_has(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  bool found = parts_and_patterns_plugins_has_addon(name);
  JS_FreeCString(ctx, name);
  return JS_NewBool(ctx, found);
}

static JSValue js_addons_list(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  int count = parts_and_patterns_plugins_addon_count();
  for (int i = 0; i < count; i++) {
    const char *name = parts_and_patterns_plugins_addon_name(i);
    if (name) {
      JSValue str = JS_NewString(ctx, name);
      if (JS_IsException(str)) {
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JS_SetPropertyUint32(ctx, arr, (uint32_t)i, str);
    }
  }
  return arr;
}

static JSValue js_addons_invoke(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "addons.invoke(name, op, inBuf?, outBuf?) requires name and op");
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  uint32_t op = 0;
  if (JS_ToUint32(ctx, &op, argv[1]) != 0) {
    JS_FreeCString(ctx, name);
    return JS_EXCEPTION;
  }

  JSValue in_ab = JS_UNDEFINED;
  JSValue out_ab = JS_UNDEFINED;
  size_t in_len = 0;
  size_t out_cap = 0;
  bool in_ok = true;
  bool out_ok = true;
  const uint8_t *in_ptr = argc >= 3 ? get_byte_buffer_view(ctx, argv[2], true, &in_ab, &in_len, &in_ok) : NULL;
  if (!in_ok) {
    JS_FreeCString(ctx, name);
    if (!JS_IsUndefined(in_ab)) JS_FreeValue(ctx, in_ab);
    return JS_EXCEPTION;
  }
  uint8_t *out_ptr = argc >= 4 ? get_byte_buffer_view(ctx, argv[3], true, &out_ab, &out_cap, &out_ok) : NULL;
  if (!out_ok) {
    JS_FreeCString(ctx, name);
    if (!JS_IsUndefined(in_ab)) JS_FreeValue(ctx, in_ab);
    if (!JS_IsUndefined(out_ab)) JS_FreeValue(ctx, out_ab);
    return JS_EXCEPTION;
  }

  size_t written = 0;
  int rc = parts_and_patterns_plugins_invoke_addon(name, op, in_ptr, in_len, out_ptr, out_cap, &written);

  JS_FreeCString(ctx, name);
  if (!JS_IsUndefined(in_ab)) JS_FreeValue(ctx, in_ab);
  if (!JS_IsUndefined(out_ab)) JS_FreeValue(ctx, out_ab);

  if (rc < 0) {
    return JS_NewInt32(ctx, rc);
  }
  return JS_NewInt64(ctx, (int64_t)written);
}

static JSValue make_capability_object(JSContext *ctx, const PartsAndPatternsCapabilityReport *r) {
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, r->name));
  JS_SetPropertyStr(ctx, obj, "supported", JS_NewBool(ctx, r->supported));
  if (r->reason[0] != '\0') {
    JS_SetPropertyStr(ctx, obj, "reason", JS_NewString(ctx, r->reason));
  }
  if (r->detail[0] != '\0') {
    JS_SetPropertyStr(ctx, obj, "detail", JS_NewString(ctx, r->detail));
  }
  return obj;
}

static JSValue js_capabilities_has(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  bool supported = parts_and_patterns_plugins_has_named_capability(name);
  JS_FreeCString(ctx, name);
  return JS_NewBool(ctx, supported);
}

static JSValue js_capabilities_inspect(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NULL;
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  const PartsAndPatternsCapabilityReport *r = parts_and_patterns_plugins_find_capability(name);
  JS_FreeCString(ctx, name);
  if (!r) return JS_NULL;
  return make_capability_object(ctx, r);
}

static JSValue js_capabilities_list(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  int count = parts_and_patterns_plugins_capability_count();
  for (int i = 0; i < count; i++) {
    const PartsAndPatternsCapabilityReport *r = parts_and_patterns_plugins_capability_at(i);
    if (!r) continue;
    JSValue item = make_capability_object(ctx, r);
    if (JS_IsException(item)) {
      JS_FreeValue(ctx, arr);
      return JS_EXCEPTION;
    }
    JS_SetPropertyUint32(ctx, arr, (uint32_t)i, item);
  }
  return arr;
}

static JSValue js_capabilities_runtime(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  PartsAndPatternsRuntimeInfo info;
  parts_and_patterns_plugins_get_runtime_info(&info);
  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) return obj;
  JS_SetPropertyStr(ctx, obj, "os", JS_NewString(ctx, info.os ? info.os : "unknown"));
  JS_SetPropertyStr(ctx, obj, "arch", JS_NewString(ctx, info.arch ? info.arch : "unknown"));
  JS_SetPropertyStr(ctx, obj, "gpuBackend", JS_NewString(ctx, info.gpu_backend ? info.gpu_backend : "unknown"));
  if (info.gpu_device) JS_SetPropertyStr(ctx, obj, "gpuDevice", JS_NewString(ctx, info.gpu_device));
  if (info.gpu_driver) JS_SetPropertyStr(ctx, obj, "gpuDriver", JS_NewString(ctx, info.gpu_driver));
  JS_SetPropertyStr(ctx, obj, "shaderFormats", JS_NewUint32(ctx, info.shader_formats));
  JS_SetPropertyStr(ctx, obj, "fp16", JS_NewBool(ctx, info.gpu_fp16 != 0));
  return obj;
}

void install_addons_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue addons_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, addons_obj, "has", JS_NewCFunction(ctx, js_addons_has, "has", 1));
  JS_SetPropertyStr(ctx, addons_obj, "list", JS_NewCFunction(ctx, js_addons_list, "list", 0));
  JS_SetPropertyStr(ctx, addons_obj, "invoke", JS_NewCFunction(ctx, js_addons_invoke, "invoke", 4));
  JS_SetPropertyStr(ctx, host_obj, "addons", addons_obj);

  JSValue caps_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, caps_obj, "has", JS_NewCFunction(ctx, js_capabilities_has, "has", 1));
  JS_SetPropertyStr(ctx, caps_obj, "inspect", JS_NewCFunction(ctx, js_capabilities_inspect, "inspect", 1));
  JS_SetPropertyStr(ctx, caps_obj, "list", JS_NewCFunction(ctx, js_capabilities_list, "list", 0));
  JS_SetPropertyStr(ctx, caps_obj, "runtime", JS_NewCFunction(ctx, js_capabilities_runtime, "runtime", 0));
  JS_SetPropertyStr(ctx, host_obj, "capabilities", caps_obj);
}
