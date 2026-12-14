#include "host_internal.h"

static JSValue make_float32_array(JSContext *ctx, const float *data, size_t count) {
  return make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, data, count * sizeof(float));
}

static JSValue js_audio_is_available(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_audio_is_available());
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

static JSValue js_audio_decode_wav(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "audio.decodeWav requires a Uint8Array");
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
    return JS_ThrowTypeError(ctx, "audio.decodeWav expected non-empty buffer");
  }

  float *samples = NULL;
  size_t sample_count = 0;
  int sample_rate = 0;
  int channels = 0;
  bool ok = parts_and_patterns_audio_decode_wav(raw, byte_len, &samples, &sample_count, &sample_rate, &channels);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  if (!ok || !samples) {
    return JS_ThrowInternalError(ctx, "audio.decodeWav failed to decode WAV data");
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
  return JS_NewBool(ctx, parts_and_patterns_audio_play_voice(voice_id, clip_id, (float)volume, (float)pitch, (float)pan, loop));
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
  return obj;
}

static JSValue js_audio_get_active_voice_count(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewInt32(ctx, parts_and_patterns_audio_get_active_voice_count());
}

void install_audio_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue audio_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, audio_obj, "isAvailable", JS_NewCFunction(ctx, js_audio_is_available, "isAvailable", 0));
  JS_SetPropertyStr(ctx, audio_obj, "freeClip", JS_NewCFunction(ctx, js_audio_free_clip, "freeClip", 1));
  JS_SetPropertyStr(ctx, audio_obj, "uploadClip", JS_NewCFunction(ctx, js_audio_upload_clip, "uploadClip", 4));
  JS_SetPropertyStr(ctx, audio_obj, "decodeWav", JS_NewCFunction(ctx, js_audio_decode_wav, "decodeWav", 1));
  JS_SetPropertyStr(ctx, audio_obj, "play", JS_NewCFunction(ctx, js_audio_play, "play", 6));
  JS_SetPropertyStr(ctx, audio_obj, "updateVoice", JS_NewCFunction(ctx, js_audio_update_voice, "updateVoice", 5));
  JS_SetPropertyStr(ctx, audio_obj, "pauseVoice", JS_NewCFunction(ctx, js_audio_pause_voice, "pauseVoice", 1));
  JS_SetPropertyStr(ctx, audio_obj, "resumeVoice", JS_NewCFunction(ctx, js_audio_resume_voice, "resumeVoice", 1));
  JS_SetPropertyStr(ctx, audio_obj, "isPlaying", JS_NewCFunction(ctx, js_audio_is_playing, "isPlaying", 1));
  JS_SetPropertyStr(ctx, audio_obj, "stop", JS_NewCFunction(ctx, js_audio_stop, "stop", 1));
  JS_SetPropertyStr(ctx, audio_obj, "setPaused", JS_NewCFunction(ctx, js_audio_set_paused, "setPaused", 1));
  JS_SetPropertyStr(ctx, audio_obj, "getVoiceDiagnostics", JS_NewCFunction(ctx, js_audio_get_voice_diagnostics, "getVoiceDiagnostics", 1));
  JS_SetPropertyStr(ctx, audio_obj, "getActiveVoiceCount", JS_NewCFunction(ctx, js_audio_get_active_voice_count, "getActiveVoiceCount", 0));
  JS_SetPropertyStr(ctx, host_obj, "audio", audio_obj);
}
