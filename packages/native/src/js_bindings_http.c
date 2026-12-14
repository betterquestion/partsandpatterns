#include "host_internal.h"

static void free_js_http_headers(WorkerHttpHeader *headers, size_t count) {
  if (!headers) return;
  for (size_t i = 0; i < count; i++) {
    free(headers[i].name);
    free(headers[i].value);
  }
  free(headers);
}

static JSValue js_http_request(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "http.request requires (method, url, options?)");
  const char *method = JS_ToCString(ctx, argv[0]);
  if (!method) return JS_EXCEPTION;
  const char *url = JS_ToCString(ctx, argv[1]);
  if (!url) {
    JS_FreeCString(ctx, method);
    return JS_EXCEPTION;
  }

  WorkerHttpRequestParams params;
  memset(&params, 0, sizeof(params));
  params.method = method;
  params.url = url;

  WorkerHttpHeader *headers = NULL;
  size_t header_count = 0;
  JSValue body_ab = JS_UNDEFINED;
  const char *body_str = NULL;

  if (argc >= 3 && !JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
    if (!JS_IsObject(argv[2])) {
      JS_FreeCString(ctx, method);
      JS_FreeCString(ctx, url);
      return JS_ThrowTypeError(ctx, "http.request options must be an object");
    }

    JSValue headers_val = JS_GetPropertyStr(ctx, argv[2], "headers");
    if (JS_IsException(headers_val)) goto fail_exc;
    if (!JS_IsUndefined(headers_val) && !JS_IsNull(headers_val)) {
      if (!JS_IsObject(headers_val)) {
        JS_FreeValue(ctx, headers_val);
        JS_ThrowTypeError(ctx, "http.request options.headers must be an object");
        goto fail_exc;
      }
      JSPropertyEnum *props = NULL;
      uint32_t prop_count = 0;
      if (JS_GetOwnPropertyNames(ctx, &props, &prop_count, headers_val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
        JS_FreeValue(ctx, headers_val);
        goto fail_exc;
      }
      if (prop_count > 0) {
        headers = (WorkerHttpHeader *)calloc(prop_count, sizeof(WorkerHttpHeader));
        if (!headers) {
          JS_FreePropertyEnum(ctx, props, prop_count);
          JS_FreeValue(ctx, headers_val);
          JS_ThrowOutOfMemory(ctx);
          goto fail_exc;
        }
        for (uint32_t i = 0; i < prop_count; i++) {
          const char *k = JS_AtomToCString(ctx, props[i].atom);
          if (!k) {
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            goto fail_exc;
          }
          JSValue v_val = JS_GetProperty(ctx, headers_val, props[i].atom);
          if (JS_IsException(v_val)) {
            JS_FreeCString(ctx, k);
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            goto fail_exc;
          }
          const char *v = JS_ToCString(ctx, v_val);
          JS_FreeValue(ctx, v_val);
          if (!v) {
            JS_FreeCString(ctx, k);
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            goto fail_exc;
          }
          size_t klen = strlen(k);
          size_t vlen = strlen(v);
          headers[header_count].name = (char *)malloc(klen + 1);
          headers[header_count].value = (char *)malloc(vlen + 1);
          if (!headers[header_count].name || !headers[header_count].value) {
            free(headers[header_count].name);
            free(headers[header_count].value);
            headers[header_count].name = NULL;
            headers[header_count].value = NULL;
            JS_FreeCString(ctx, k);
            JS_FreeCString(ctx, v);
            JS_FreePropertyEnum(ctx, props, prop_count);
            JS_FreeValue(ctx, headers_val);
            JS_ThrowOutOfMemory(ctx);
            goto fail_exc;
          }
          memcpy(headers[header_count].name, k, klen + 1);
          memcpy(headers[header_count].value, v, vlen + 1);
          header_count++;
          JS_FreeCString(ctx, k);
          JS_FreeCString(ctx, v);
        }
      }
      JS_FreePropertyEnum(ctx, props, prop_count);
    }
    JS_FreeValue(ctx, headers_val);

    JSValue body_val = JS_GetPropertyStr(ctx, argv[2], "body");
    if (JS_IsException(body_val)) goto fail_exc;
    if (!JS_IsUndefined(body_val) && !JS_IsNull(body_val)) {
      if (JS_IsString(body_val)) {
        size_t slen = 0;
        body_str = JS_ToCStringLen(ctx, &slen, body_val);
        JS_FreeValue(ctx, body_val);
        if (!body_str) goto fail_exc;
        params.body = (const uint8_t *)body_str;
        params.body_len = slen;
        params.has_body = true;
      } else {
        size_t blen = 0;
        bool view_ok = false;
        uint8_t *bptr = get_byte_buffer_view(ctx, body_val, false, &body_ab, &blen, &view_ok);
        JS_FreeValue(ctx, body_val);
        if (!view_ok) goto fail_exc;
        params.body = bptr;
        params.body_len = blen;
        params.has_body = true;
      }
    } else {
      JS_FreeValue(ctx, body_val);
    }

    JSValue timeout_val = JS_GetPropertyStr(ctx, argv[2], "timeoutMs");
    if (JS_IsException(timeout_val)) goto fail_exc;
    if (!JS_IsUndefined(timeout_val) && !JS_IsNull(timeout_val)) {
      uint32_t tms = 0;
      if (JS_ToUint32(ctx, &tms, timeout_val) != 0) {
        JS_FreeValue(ctx, timeout_val);
        goto fail_exc;
      }
      params.timeout_ms = tms;
    }
    JS_FreeValue(ctx, timeout_val);

    JSValue ctimeout_val = JS_GetPropertyStr(ctx, argv[2], "connectTimeoutMs");
    if (JS_IsException(ctimeout_val)) goto fail_exc;
    if (!JS_IsUndefined(ctimeout_val) && !JS_IsNull(ctimeout_val)) {
      uint32_t ctms = 0;
      if (JS_ToUint32(ctx, &ctms, ctimeout_val) != 0) {
        JS_FreeValue(ctx, ctimeout_val);
        goto fail_exc;
      }
      params.connect_timeout_ms = ctms;
    }
    JS_FreeValue(ctx, ctimeout_val);

    JSValue max_resp_val = JS_GetPropertyStr(ctx, argv[2], "maxResponseBytes");
    if (JS_IsException(max_resp_val)) goto fail_exc;
    if (!JS_IsUndefined(max_resp_val) && !JS_IsNull(max_resp_val)) {
      int64_t mrb = 0;
      if (JS_ToInt64(ctx, &mrb, max_resp_val) != 0) {
        JS_FreeValue(ctx, max_resp_val);
        goto fail_exc;
      }
      if (mrb < 0) {
        JS_FreeValue(ctx, max_resp_val);
        JS_ThrowRangeError(ctx, "maxResponseBytes must be non-negative");
        goto fail_exc;
      }
      params.max_response_bytes = (size_t)mrb;
    }
    JS_FreeValue(ctx, max_resp_val);
  }

  params.headers = headers;
  params.header_count = header_count;

  uint32_t req_id = g_host.next_req_id++;
  bool ok = worker_io_enqueue_http_ex(req_id, &params);

  free_js_http_headers(headers, header_count);
  if (body_str) JS_FreeCString(ctx, body_str);
  if (!JS_IsUndefined(body_ab)) JS_FreeValue(ctx, body_ab);
  JS_FreeCString(ctx, method);
  JS_FreeCString(ctx, url);

  if (!ok) {
    return JS_ThrowInternalError(ctx, "Failed to enqueue HTTP request (invalid arguments or queue full)");
  }
  return JS_NewUint32(ctx, req_id);

fail_exc:
  free_js_http_headers(headers, header_count);
  if (body_str) JS_FreeCString(ctx, body_str);
  if (!JS_IsUndefined(body_ab)) JS_FreeValue(ctx, body_ab);
  JS_FreeCString(ctx, method);
  JS_FreeCString(ctx, url);
  return JS_EXCEPTION;
}

static JSValue js_http_cancel(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t req_id = 0;
  if (JS_ToUint32(ctx, &req_id, argv[0]) != 0) return JS_EXCEPTION;
  worker_io_cancel(req_id);
  return JS_UNDEFINED;
}

static JSValue js_http_poll(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;

  WorkerCompletion comp;
  uint32_t http_idx = 0;
  while (worker_io_pop_http_completion(&comp)) {
    JSValue item = JS_NewObject(ctx);
    if (JS_IsException(item)) {
      worker_completion_free(&comp);
      JS_FreeValue(ctx, arr);
      return JS_EXCEPTION;
    }
    JS_SetPropertyStr(ctx, item, "requestId", JS_NewUint32(ctx, comp.request_id));
    if (comp.ok) {
      JSValue body_u8 = make_uint8_array(ctx, comp.data, comp.data_len);
      if (JS_IsException(body_u8)) {
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JSValue headers_obj = JS_NewObject(ctx);
      if (JS_IsException(headers_obj)) {
        JS_FreeValue(ctx, body_u8);
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      for (size_t i = 0; i < comp.header_count; i++) {
        if (comp.headers[i].name && comp.headers[i].value) {
          JSValue val_str = JS_NewString(ctx, comp.headers[i].value);
          if (JS_IsException(val_str)) {
            JS_FreeValue(ctx, headers_obj);
            JS_FreeValue(ctx, body_u8);
            JS_FreeValue(ctx, item);
            worker_completion_free(&comp);
            JS_FreeValue(ctx, arr);
            return JS_EXCEPTION;
          }
          JS_SetPropertyStr(ctx, headers_obj, comp.headers[i].name, val_str);
        }
      }
      JSValue status_text = JS_NewString(ctx, comp.http_status_text);
      if (JS_IsException(status_text)) {
        JS_FreeValue(ctx, headers_obj);
        JS_FreeValue(ctx, body_u8);
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JS_SetPropertyStr(ctx, item, "status", JS_NewInt32(ctx, comp.http_status));
      JS_SetPropertyStr(ctx, item, "statusText", status_text);
      JS_SetPropertyStr(ctx, item, "headers", headers_obj);
      JS_SetPropertyStr(ctx, item, "body", body_u8);
    } else {
      JSValue err_str = JS_NewString(ctx, comp.error);
      if (JS_IsException(err_str)) {
        JS_FreeValue(ctx, item);
        worker_completion_free(&comp);
        JS_FreeValue(ctx, arr);
        return JS_EXCEPTION;
      }
      JS_SetPropertyStr(ctx, item, "error", err_str);
    }
    JS_SetPropertyUint32(ctx, arr, http_idx++, item);
    worker_completion_free(&comp);
  }
  return arr;
}

void install_http_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue http_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, http_obj, "request", JS_NewCFunction(ctx, js_http_request, "request", 3));
  JS_SetPropertyStr(ctx, http_obj, "poll", JS_NewCFunction(ctx, js_http_poll, "poll", 0));
  JS_SetPropertyStr(ctx, http_obj, "cancel", JS_NewCFunction(ctx, js_http_cancel, "cancel", 1));
  JS_SetPropertyStr(ctx, host_obj, "http", http_obj);
}
