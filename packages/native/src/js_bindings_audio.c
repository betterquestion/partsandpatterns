#include "host_internal.h"
#include "asset_packs.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static JSValue make_float32_array(JSContext *ctx, const float *data, size_t count) {
  return make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, data, count * sizeof(float));
}

static JSValue js_audio_is_available(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_audio_is_available());
}

static JSValue js_audio_get_decoders(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  char buf[512] = {0};
  parts_and_patterns_audio_get_decoders(buf, sizeof(buf));
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  uint32_t idx = 0;
  char *p = buf;
  while (p && *p) {
    char *comma = strchr(p, ',');
    if (comma) *comma = '\0';
    JS_SetPropertyUint32(ctx, arr, idx++, JS_NewString(ctx, p));
    p = comma ? comma + 1 : NULL;
  }
  return arr;
}

static JSValue js_audio_free_clip(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  uint32_t id;
  if (argc < 1) return JS_NewBool(ctx, false);
  if (JS_ToUint32(ctx, &id, argv[0]) != 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_audio_free_clip(id));
}

static JSValue js_audio_upload_clip(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_NewBool(ctx, false);
  uint32_t clip_id = 0;
  int32_t sample_rate = 48000;
  int32_t channels = 1;
  if (JS_ToUint32(ctx, &clip_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToInt32(ctx, &sample_rate, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToInt32(ctx, &channels, argv[3]) != 0) return JS_EXCEPTION;

  JSValue ab = JS_UNDEFINED;
  size_t count = 0;
  const float *samples = get_f32_view(ctx, argv[1], &ab, &count);
  if (!samples) return JS_EXCEPTION;
  bool ok = parts_and_patterns_audio_upload_clip(clip_id, samples, count, sample_rate, channels);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  return JS_NewBool(ctx, ok);
}

static JSValue make_clip_meta_obj(JSContext *ctx, int sample_rate, int channels, double duration) {
  JSValue out = JS_NewObject(ctx);
  if (JS_IsException(out)) return out;
  JS_SetPropertyStr(ctx, out, "sampleRate", JS_NewInt32(ctx, sample_rate));
  JS_SetPropertyStr(ctx, out, "channels", JS_NewInt32(ctx, channels));
  JS_SetPropertyStr(ctx, out, "duration", JS_NewFloat64(ctx, duration));
  return out;
}

static JSValue js_audio_load_clip_file(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "audio.loadClipFile requires (clipId, relativePath, [stream])");
  uint32_t clip_id = 0;
  if (JS_ToUint32(ctx, &clip_id, argv[0]) != 0) return JS_EXCEPTION;

  size_t rel_len = 0;
  const char *rel = JS_ToCStringLen(ctx, &rel_len, argv[1]);
  if (!rel) return JS_EXCEPTION;
  char safe_rel[1024];
  if (!sandbox_relative_path(rel, rel_len, safe_rel, sizeof(safe_rel))) {
    JS_FreeCString(ctx, rel);
    return JS_ThrowRangeError(ctx, "Invalid or unsafe sandbox path");
  }
  JS_FreeCString(ctx, rel);

  bool stream = false;
  if (argc >= 3 && !JS_IsUndefined(argv[2])) {
    if (!js_to_bool_checked(ctx, argv[2], &stream)) return JS_EXCEPTION;
  }

  int sample_rate = 0;
  int channels = 0;
  double duration = 0.0;
  bool ok = false;

  if (g_host.asset_root[0]) {
    char full_path[2048];
    int n = snprintf(full_path, sizeof(full_path), "%s/%s", g_host.asset_root, safe_rel);
    if (n > 0 && (size_t)n < sizeof(full_path)) {
      ok = parts_and_patterns_audio_load_clip_file(clip_id, full_path, stream, &sample_rate, &channels, &duration);
    }
  }

  if (!ok) {
    size_t len = 0;
    uint8_t *data = asset_read(g_host.asset_root, safe_rel, &len);
    if (!data) {
      return JS_NULL;
    }
    ok = parts_and_patterns_audio_load_clip_bytes(clip_id, data, len, stream, &sample_rate, &channels, &duration);
    free(data);
  }

  if (!ok) return JS_NULL;
  return make_clip_meta_obj(ctx, sample_rate, channels, duration);
}

static JSValue js_audio_load_clip_bytes(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_ThrowTypeError(ctx, "audio.loadClipBytes requires (clipId, bytes, [stream])");
  uint32_t clip_id = 0;
  if (JS_ToUint32(ctx, &clip_id, argv[0]) != 0) return JS_EXCEPTION;

  JSValue ab = JS_UNDEFINED;
  size_t byte_len = 0;
  bool view_ok = false;
  uint8_t *raw = get_byte_buffer_view(ctx, argv[1], false, &ab, &byte_len, &view_ok);
  if (!view_ok) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_EXCEPTION;
  }

  bool stream = false;
  if (argc >= 3 && !JS_IsUndefined(argv[2])) {
    if (!js_to_bool_checked(ctx, argv[2], &stream)) {
      if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
      return JS_EXCEPTION;
    }
  }

  int sample_rate = 0;
  int channels = 0;
  double duration = 0.0;
  bool ok = byte_len > 0 &&
    parts_and_patterns_audio_load_clip_bytes(clip_id, raw, byte_len, stream, &sample_rate, &channels, &duration);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (!ok) return JS_NULL;
  return make_clip_meta_obj(ctx, sample_rate, channels, duration);
}

static JSValue js_audio_decode_common(JSContext *ctx, int argc, JSValueConst *argv, const char *fn_name) {
  if (argc < 1) return JS_ThrowTypeError(ctx, "%s requires a Uint8Array", fn_name);
  JSValue ab = JS_UNDEFINED;
  size_t byte_len = 0;
  bool view_ok = false;
  uint8_t *raw = get_byte_buffer_view(ctx, argv[0], false, &ab, &byte_len, &view_ok);
  if (!view_ok) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_EXCEPTION;
  }
  if (byte_len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_ThrowTypeError(ctx, "%s expected non-empty buffer", fn_name);
  }

  float *samples = NULL;
  size_t sample_count = 0;
  int sample_rate = 0;
  int channels = 0;
  bool ok = parts_and_patterns_audio_decode(raw, byte_len, &samples, &sample_count, &sample_rate, &channels);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (!ok || !samples) {
    return JS_ThrowInternalError(ctx, "%s failed to decode audio data", fn_name);
  }

  JSValue samples_arr = make_float32_array(ctx, samples, sample_count);
  free(samples);
  if (JS_IsException(samples_arr)) return samples_arr;

  JSValue out = JS_NewObject(ctx);
  if (JS_IsException(out)) {
    JS_FreeValue(ctx, samples_arr);
    return out;
  }
  JS_SetPropertyStr(ctx, out, "sampleRate", JS_NewInt32(ctx, sample_rate));
  JS_SetPropertyStr(ctx, out, "channels", JS_NewInt32(ctx, channels));
  JS_SetPropertyStr(ctx, out, "samples", samples_arr);
  return out;
}

static JSValue js_audio_decode(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  return js_audio_decode_common(ctx, argc, argv, "audio.decode");
}

static JSValue js_audio_decode_wav(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  return js_audio_decode_common(ctx, argc, argv, "audio.decodeWav");
}

static JSValue js_audio_configure_bus(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_NewBool(ctx, false);
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  const char *parent = NULL;
  if (!JS_IsNull(argv[1]) && !JS_IsUndefined(argv[1])) {
    parent = JS_ToCString(ctx, argv[1]);
    if (!parent) {
      JS_FreeCString(ctx, name);
      return JS_EXCEPTION;
    }
  }
  double volume = 1.0;
  bool muted = false;
  if (JS_ToFloat64(ctx, &volume, argv[2]) != 0 || !js_to_bool_checked(ctx, argv[3], &muted)) {
    JS_FreeCString(ctx, name);
    if (parent) JS_FreeCString(ctx, parent);
    return JS_EXCEPTION;
  }
  bool ok = parts_and_patterns_audio_configure_bus(name, parent, (float)volume, muted);
  JS_FreeCString(ctx, name);
  if (parent) JS_FreeCString(ctx, parent);
  return JS_NewBool(ctx, ok);
}

static JSValue js_audio_set_bus_lowpass(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_NewBool(ctx, false);
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  bool enabled = false;
  double cutoff = 20000.0;
  double resonance = 0.70710678;
  if (!js_to_bool_checked(ctx, argv[1], &enabled) ||
      JS_ToFloat64(ctx, &cutoff, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &resonance, argv[3]) != 0) {
    JS_FreeCString(ctx, name);
    return JS_EXCEPTION;
  }
  bool ok = parts_and_patterns_audio_set_bus_lowpass(name, enabled, (float)cutoff, (float)resonance);
  JS_FreeCString(ctx, name);
  return JS_NewBool(ctx, ok);
}

static JSValue js_audio_set_bus_reverb(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 5) return JS_NewBool(ctx, false);
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  bool enabled = false;
  double room_size = 0.5;
  double damping = 0.5;
  double wet = 0.25;
  if (!js_to_bool_checked(ctx, argv[1], &enabled) ||
      JS_ToFloat64(ctx, &room_size, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &damping, argv[3]) != 0 ||
      JS_ToFloat64(ctx, &wet, argv[4]) != 0) {
    JS_FreeCString(ctx, name);
    return JS_EXCEPTION;
  }
  bool ok = parts_and_patterns_audio_set_bus_reverb(name, enabled, (float)room_size, (float)damping, (float)wet);
  JS_FreeCString(ctx, name);
  return JS_NewBool(ctx, ok);
}

static JSValue js_audio_play(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 6) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0, clip_id = 0;
  double volume = 1.0, pitch = 1.0, pan = 0.0;
  bool loop = false;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToUint32(ctx, &clip_id, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &volume, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pitch, argv[3]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pan, argv[4]) != 0) return JS_EXCEPTION;
  if (!js_to_bool_checked(ctx, argv[5], &loop)) return JS_EXCEPTION;

  const char *bus_name = NULL;
  if (argc >= 7 && !JS_IsUndefined(argv[6]) && !JS_IsNull(argv[6])) {
    bus_name = JS_ToCString(ctx, argv[6]);
    if (!bus_name) return JS_EXCEPTION;
  }

  bool ok = parts_and_patterns_audio_play_voice_on_bus(
    voice_id,
    clip_id,
    bus_name ? bus_name : "master",
    (float)volume,
    (float)pitch,
    (float)pan,
    loop
  );
  if (bus_name) JS_FreeCString(ctx, bus_name);
  return JS_NewBool(ctx, ok);
}

static JSValue js_audio_update_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  double volume = 1.0, pitch = 1.0, pan = 0.0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &volume, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pitch, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &pan, argv[3]) != 0) return JS_EXCEPTION;
  bool has_loop = argc >= 5 && !JS_IsUndefined(argv[4]);
  bool loop = false;
  if (has_loop && !js_to_bool_checked(ctx, argv[4], &loop)) return JS_EXCEPTION;
  parts_and_patterns_audio_update_voice(voice_id, (float)volume, (float)pitch, (float)pan, has_loop, loop);
  return JS_UNDEFINED;
}

static JSValue js_audio_set_voice_bus(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 2) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  const char *bus_name = JS_ToCString(ctx, argv[1]);
  if (!bus_name) return JS_EXCEPTION;
  bool ok = parts_and_patterns_audio_set_voice_bus(voice_id, bus_name);
  JS_FreeCString(ctx, bus_name);
  return JS_NewBool(ctx, ok);
}

static JSValue js_audio_pause_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  parts_and_patterns_audio_pause_voice(voice_id);
  return JS_UNDEFINED;
}

static JSValue js_audio_resume_voice(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0;
  JS_ToUint32(ctx, &voice_id, argv[0]);
  return JS_NewBool(ctx, parts_and_patterns_audio_resume_voice(voice_id));
}

static JSValue js_audio_is_playing(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NewBool(ctx, false);
  uint32_t voice_id = 0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_audio_is_voice_playing(voice_id));
}

static JSValue js_audio_stop(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t voice_id = 0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  parts_and_patterns_audio_stop_voice(voice_id);
  return JS_UNDEFINED;
}

static JSValue js_audio_set_paused(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  bool paused = false;
  if (!js_to_bool_checked(ctx, argv[0], &paused)) return JS_EXCEPTION;
  parts_and_patterns_audio_set_paused(paused);
  return JS_UNDEFINED;
}

static JSValue js_audio_get_voice_diagnostics(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NULL;
  uint32_t voice_id = 0;
  if (JS_ToUint32(ctx, &voice_id, argv[0]) != 0) return JS_EXCEPTION;
  PartsAndPatternsAudioVoiceDiagnostics diag;
  if (!parts_and_patterns_audio_get_voice_diagnostics(voice_id, &diag)) {
    return JS_NULL;
  }
  JSValue obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, obj, "active", JS_NewBool(ctx, diag.active));
  JS_SetPropertyStr(ctx, obj, "paused", JS_NewBool(ctx, diag.paused));
  JS_SetPropertyStr(ctx, obj, "loop", JS_NewBool(ctx, diag.loop));
  JS_SetPropertyStr(ctx, obj, "sourceExhausted", JS_NewBool(ctx, diag.source_exhausted));
  JS_SetPropertyStr(ctx, obj, "clipId", JS_NewUint32(ctx, diag.clip_id));
  JS_SetPropertyStr(ctx, obj, "frameCursor", JS_NewFloat64(ctx, (double)diag.frame_cursor));
  JS_SetPropertyStr(ctx, obj, "totalFrames", JS_NewFloat64(ctx, (double)diag.total_frames));
  JS_SetPropertyStr(ctx, obj, "totalFramesRendered", JS_NewFloat64(ctx, (double)diag.total_frames_rendered));
  JS_SetPropertyStr(ctx, obj, "chunkRenders", JS_NewFloat64(ctx, (double)diag.chunk_renders));
  JS_SetPropertyStr(ctx, obj, "volume", JS_NewFloat64(ctx, diag.volume));
  JS_SetPropertyStr(ctx, obj, "pitch", JS_NewFloat64(ctx, diag.pitch));
  JS_SetPropertyStr(ctx, obj, "pan", JS_NewFloat64(ctx, diag.pan));
  JS_SetPropertyStr(ctx, obj, "lastPeakL", JS_NewFloat64(ctx, diag.last_peak_l));
  JS_SetPropertyStr(ctx, obj, "lastPeakR", JS_NewFloat64(ctx, diag.last_peak_r));
  JS_SetPropertyStr(ctx, obj, "lastRmsL", JS_NewFloat64(ctx, diag.last_rms_l));
  JS_SetPropertyStr(ctx, obj, "lastRmsR", JS_NewFloat64(ctx, diag.last_rms_r));
  JS_SetPropertyStr(ctx, obj, "busName", JS_NewString(ctx, diag.bus_name));
  return obj;
}

static JSValue js_audio_get_bus_diagnostics(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_NULL;
  const char *name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  PartsAndPatternsAudioBusDiagnostics diag;
  bool ok = parts_and_patterns_audio_get_bus_diagnostics(name, &diag);
  JS_FreeCString(ctx, name);
  if (!ok) return JS_NULL;

  JSValue obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, diag.name));
  JS_SetPropertyStr(ctx, obj, "parentName", JS_NewString(ctx, diag.parent_name));
  JS_SetPropertyStr(ctx, obj, "volume", JS_NewFloat64(ctx, diag.volume));
  JS_SetPropertyStr(ctx, obj, "effectiveGain", JS_NewFloat64(ctx, diag.effective_gain));
  JS_SetPropertyStr(ctx, obj, "muted", JS_NewBool(ctx, diag.muted));
  JS_SetPropertyStr(ctx, obj, "lowpassEnabled", JS_NewBool(ctx, diag.lowpass_enabled));
  JS_SetPropertyStr(ctx, obj, "lowpassCutoffHz", JS_NewFloat64(ctx, diag.lowpass_cutoff_hz));
  JS_SetPropertyStr(ctx, obj, "lowpassResonance", JS_NewFloat64(ctx, diag.lowpass_resonance));
  JS_SetPropertyStr(ctx, obj, "reverbEnabled", JS_NewBool(ctx, diag.reverb_enabled));
  JS_SetPropertyStr(ctx, obj, "reverbRoomSize", JS_NewFloat64(ctx, diag.reverb_room_size));
  JS_SetPropertyStr(ctx, obj, "reverbDamping", JS_NewFloat64(ctx, diag.reverb_damping));
  JS_SetPropertyStr(ctx, obj, "reverbWet", JS_NewFloat64(ctx, diag.reverb_wet));
  JS_SetPropertyStr(ctx, obj, "lastPeakL", JS_NewFloat64(ctx, diag.last_peak_l));
  JS_SetPropertyStr(ctx, obj, "lastPeakR", JS_NewFloat64(ctx, diag.last_peak_r));
  JS_SetPropertyStr(ctx, obj, "lastRmsL", JS_NewFloat64(ctx, diag.last_rms_l));
  JS_SetPropertyStr(ctx, obj, "lastRmsR", JS_NewFloat64(ctx, diag.last_rms_r));
  return obj;
}

static JSValue js_audio_get_active_voice_count(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewInt32(ctx, parts_and_patterns_audio_get_active_voice_count());
}

void install_audio_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue audio_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, audio_obj, "isAvailable", JS_NewCFunction(ctx, js_audio_is_available, "isAvailable", 0));
  JS_SetPropertyStr(ctx, audio_obj, "getDecoders", JS_NewCFunction(ctx, js_audio_get_decoders, "getDecoders", 0));
  JS_SetPropertyStr(ctx, audio_obj, "freeClip", JS_NewCFunction(ctx, js_audio_free_clip, "freeClip", 1));
  JS_SetPropertyStr(ctx, audio_obj, "uploadClip", JS_NewCFunction(ctx, js_audio_upload_clip, "uploadClip", 4));
  JS_SetPropertyStr(ctx, audio_obj, "loadClipFile", JS_NewCFunction(ctx, js_audio_load_clip_file, "loadClipFile", 3));
  JS_SetPropertyStr(ctx, audio_obj, "loadClipBytes", JS_NewCFunction(ctx, js_audio_load_clip_bytes, "loadClipBytes", 3));
  JS_SetPropertyStr(ctx, audio_obj, "decode", JS_NewCFunction(ctx, js_audio_decode, "decode", 1));
  JS_SetPropertyStr(ctx, audio_obj, "decodeWav", JS_NewCFunction(ctx, js_audio_decode_wav, "decodeWav", 1));
  JS_SetPropertyStr(ctx, audio_obj, "configureBus", JS_NewCFunction(ctx, js_audio_configure_bus, "configureBus", 4));
  JS_SetPropertyStr(ctx, audio_obj, "setBusLowPass", JS_NewCFunction(ctx, js_audio_set_bus_lowpass, "setBusLowPass", 4));
  JS_SetPropertyStr(ctx, audio_obj, "setBusReverb", JS_NewCFunction(ctx, js_audio_set_bus_reverb, "setBusReverb", 5));
  JS_SetPropertyStr(ctx, audio_obj, "play", JS_NewCFunction(ctx, js_audio_play, "play", 7));
  JS_SetPropertyStr(ctx, audio_obj, "updateVoice", JS_NewCFunction(ctx, js_audio_update_voice, "updateVoice", 5));
  JS_SetPropertyStr(ctx, audio_obj, "setVoiceBus", JS_NewCFunction(ctx, js_audio_set_voice_bus, "setVoiceBus", 2));
  JS_SetPropertyStr(ctx, audio_obj, "pauseVoice", JS_NewCFunction(ctx, js_audio_pause_voice, "pauseVoice", 1));
  JS_SetPropertyStr(ctx, audio_obj, "resumeVoice", JS_NewCFunction(ctx, js_audio_resume_voice, "resumeVoice", 1));
  JS_SetPropertyStr(ctx, audio_obj, "isPlaying", JS_NewCFunction(ctx, js_audio_is_playing, "isPlaying", 1));
  JS_SetPropertyStr(ctx, audio_obj, "stop", JS_NewCFunction(ctx, js_audio_stop, "stop", 1));
  JS_SetPropertyStr(ctx, audio_obj, "setPaused", JS_NewCFunction(ctx, js_audio_set_paused, "setPaused", 1));
  JS_SetPropertyStr(ctx, audio_obj, "getVoiceDiagnostics", JS_NewCFunction(ctx, js_audio_get_voice_diagnostics, "getVoiceDiagnostics", 1));
  JS_SetPropertyStr(ctx, audio_obj, "getBusDiagnostics", JS_NewCFunction(ctx, js_audio_get_bus_diagnostics, "getBusDiagnostics", 1));
  JS_SetPropertyStr(ctx, audio_obj, "getActiveVoiceCount", JS_NewCFunction(ctx, js_audio_get_active_voice_count, "getActiveVoiceCount", 0));
  JS_SetPropertyStr(ctx, host_obj, "audio", audio_obj);
}
