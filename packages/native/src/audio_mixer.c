#include "parts_and_patterns_audio.h"

#include <SDL3/SDL.h>

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define MAX_AUDIO_CLIPS 128
#define MAX_AUDIO_VOICES 64
#define MAX_AUDIO_CHANNELS 32
#define AUDIO_STREAM_CHUNK_FRAMES 256
#define AUDIO_PI 3.14159265358979323846f
#define AUDIO_SQRT1_2 0.70710678118654752440f

typedef struct AudioClipSlot {
  bool used;
  uint32_t clip_id;
  float *samples;
  size_t sample_count;
  int sample_rate;
  int channels;
} AudioClipSlot;

typedef struct AudioVoiceSlot {
  bool used;
  uint32_t voice_id;
  uint32_t clip_id;
  AudioClipSlot *clip;
  SDL_AudioStream *stream;
  size_t frame_cursor;
  size_t total_frames_rendered;
  uint64_t chunk_renders;
  float volume;
  float pitch;
  float pan;
  float last_peak_l;
  float last_peak_r;
  float last_rms_l;
  float last_rms_r;
  bool loop;
  bool paused;
  bool source_exhausted;
  bool flushed;
} AudioVoiceSlot;

static SDL_AudioDeviceID g_audio_device = 0;
static bool g_audio_ready = false;
static AudioClipSlot g_clips[MAX_AUDIO_CLIPS];
static AudioVoiceSlot g_voices[MAX_AUDIO_VOICES];

static float clamp_volume(float volume) {
  return (isfinite(volume) && volume > 0.0f) ? volume : 0.0f;
}

static float clamp_pitch(float pitch) {
  if (!isfinite(pitch)) return 1.0f;
  if (pitch < 0.1f) return 0.1f;
  if (pitch > 4.0f) return 4.0f;
  return pitch;
}

static float clamp_pan(float pan) {
  if (!isfinite(pan)) return 0.0f;
  if (pan < -1.0f) return -1.0f;
  if (pan > 1.0f) return 1.0f;
  return pan;
}

static size_t clip_frame_count(const AudioClipSlot *clip) {
  if (!clip || !clip->used || !clip->samples || clip->channels <= 0) return 0;
  return clip->sample_count / (size_t)clip->channels;
}

static AudioClipSlot *find_clip(uint32_t clip_id) {
  for (int i = 0; i < MAX_AUDIO_CLIPS; i++) {
    if (g_clips[i].used && g_clips[i].clip_id == clip_id) {
      return &g_clips[i];
    }
  }
  return NULL;
}

static AudioVoiceSlot *find_voice(uint32_t voice_id) {
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (g_voices[i].used && g_voices[i].voice_id == voice_id) {
      return &g_voices[i];
    }
  }
  return NULL;
}

static void render_clip_frames(
  const AudioClipSlot *clip,
  size_t start_frame,
  size_t frame_count,
  float pan,
  float *out_stereo
) {
  float clamped_pan = clamp_pan(pan);
  int ch = clip->channels;

  if (ch == 1) {
    float angle = (clamped_pan + 1.0f) * 0.25f * AUDIO_PI;
    float gain_l = clamped_pan >= 1.0f ? 0.0f : cosf(angle);
    float gain_r = clamped_pan <= -1.0f ? 0.0f : sinf(angle);
    for (size_t i = 0; i < frame_count; i++) {
      float s = clip->samples[start_frame + i];
      out_stereo[i * 2] = s * gain_l;
      out_stereo[i * 2 + 1] = s * gain_r;
    }
    return;
  }

  // Stereo / downmixed multichannel balance law: max per-channel gain <= 1.0 (no +3 dB boost)
  float gain_l = clamped_pan > 0.0f ? (1.0f - clamped_pan) : 1.0f;
  float gain_r = clamped_pan < 0.0f ? (1.0f + clamped_pan) : 1.0f;

  if (ch == 2) {
    for (size_t i = 0; i < frame_count; i++) {
      size_t idx = (start_frame + i) * 2;
      out_stereo[i * 2] = clip->samples[idx] * gain_l;
      out_stereo[i * 2 + 1] = clip->samples[idx + 1] * gain_r;
    }
    return;
  }

  // Downmix multichannel (>2 channels) to normalized stereo without clipping
  size_t stride = (size_t)ch;
  if (ch == 3) {
    float inv_w = 1.0f / (1.0f + AUDIO_SQRT1_2);
    for (size_t i = 0; i < frame_count; i++) {
      const float *src = &clip->samples[(start_frame + i) * stride];
      float l = (src[0] + src[2] * AUDIO_SQRT1_2) * inv_w;
      float r = (src[1] + src[2] * AUDIO_SQRT1_2) * inv_w;
      out_stereo[i * 2] = l * gain_l;
      out_stereo[i * 2 + 1] = r * gain_r;
    }
    return;
  }

  if (ch == 4) {
    for (size_t i = 0; i < frame_count; i++) {
      const float *src = &clip->samples[(start_frame + i) * stride];
      float l = (src[0] + src[2]) * 0.5f;
      float r = (src[1] + src[3]) * 0.5f;
      out_stereo[i * 2] = l * gain_l;
      out_stereo[i * 2 + 1] = r * gain_r;
    }
    return;
  }

  float wl = 1.0f + AUDIO_SQRT1_2 + 0.5f;
  float wr = 1.0f + AUDIO_SQRT1_2 + 0.5f;
  for (int c = 4; c < ch; c++) {
    if ((c & 1) == 0) wl += AUDIO_SQRT1_2;
    else wr += AUDIO_SQRT1_2;
  }
  float inv_wl = 1.0f / wl;
  float inv_wr = 1.0f / wr;

  for (size_t i = 0; i < frame_count; i++) {
    const float *src = &clip->samples[(start_frame + i) * stride];
    float l = src[0] + src[2] * AUDIO_SQRT1_2 + src[3] * 0.5f;
    float r = src[1] + src[2] * AUDIO_SQRT1_2 + src[3] * 0.5f;
    for (int c = 4; c < ch; c++) {
      if ((c & 1) == 0) l += src[c] * AUDIO_SQRT1_2;
      else r += src[c] * AUDIO_SQRT1_2;
    }
    out_stereo[i * 2] = (l * inv_wl) * gain_l;
    out_stereo[i * 2 + 1] = (r * inv_wr) * gain_r;
  }
}

static void SDLCALL audio_voice_stream_callback(
  void *userdata,
  SDL_AudioStream *stream,
  int additional_amount,
  int total_amount
) {
  (void)total_amount;
  if (additional_amount <= 0) return;

  AudioVoiceSlot *slot = (AudioVoiceSlot *)userdata;
  if (!slot || !slot->used || slot->paused || !slot->clip) return;

  const AudioClipSlot *clip = slot->clip;
  size_t total_frames = clip_frame_count(clip);
  if (total_frames == 0) {
    slot->source_exhausted = true;
    if (!slot->flushed) {
      SDL_FlushAudioStream(stream);
      slot->flushed = true;
    }
    return;
  }

  const size_t bytes_per_frame = 2 * sizeof(float);
  size_t frames_needed = ((size_t)additional_amount + bytes_per_frame - 1) / bytes_per_frame;
  float chunk[AUDIO_STREAM_CHUNK_FRAMES * 2];

  float peak_l = 0.0f;
  float peak_r = 0.0f;
  double sum_sq_l = 0.0;
  double sum_sq_r = 0.0;
  size_t rendered_this_call = 0;

  while (frames_needed > 0) {
    if (slot->frame_cursor >= total_frames) {
      if (slot->loop) {
        slot->frame_cursor = 0;
      } else {
        slot->source_exhausted = true;
        if (!slot->flushed) {
          SDL_FlushAudioStream(stream);
          slot->flushed = true;
        }
        break;
      }
    }

    size_t avail = total_frames - slot->frame_cursor;
    size_t to_render = frames_needed < AUDIO_STREAM_CHUNK_FRAMES ? frames_needed : AUDIO_STREAM_CHUNK_FRAMES;
    if (to_render > avail) to_render = avail;

    render_clip_frames(clip, slot->frame_cursor, to_render, slot->pan, chunk);
    if (!SDL_PutAudioStreamData(stream, chunk, (int)(to_render * bytes_per_frame))) {
      break;
    }

    for (size_t i = 0; i < to_render; i++) {
      float l = chunk[i * 2];
      float r = chunk[i * 2 + 1];
      float al = fabsf(l);
      float ar = fabsf(r);
      if (al > peak_l) peak_l = al;
      if (ar > peak_r) peak_r = ar;
      sum_sq_l += (double)l * (double)l;
      sum_sq_r += (double)r * (double)r;
    }

    slot->frame_cursor += to_render;
    slot->total_frames_rendered += to_render;
    slot->chunk_renders++;
    rendered_this_call += to_render;
    frames_needed -= to_render;
  }

  if (rendered_this_call > 0) {
    float vol = slot->volume;
    slot->last_peak_l = peak_l * vol;
    slot->last_peak_r = peak_r * vol;
    slot->last_rms_l = (float)sqrt(sum_sq_l / (double)rendered_this_call) * vol;
    slot->last_rms_r = (float)sqrt(sum_sq_r / (double)rendered_this_call) * vol;
  }

  if (!slot->loop && slot->frame_cursor >= total_frames) {
    slot->source_exhausted = true;
    if (!slot->flushed) {
      SDL_FlushAudioStream(stream);
      slot->flushed = true;
    }
  }
}

static bool is_slot_finished_locked(const AudioVoiceSlot *slot) {
  if (!slot || !slot->used || !slot->stream) return true;
  if (slot->paused || slot->loop || !slot->source_exhausted) return false;
  return SDL_GetAudioStreamQueued(slot->stream) <= 0 &&
    SDL_GetAudioStreamAvailable(slot->stream) <= 0;
}

static void destroy_voice_slot(AudioVoiceSlot *slot) {
  if (!slot) return;
  if (slot->stream) {
    SDL_SetAudioStreamGetCallback(slot->stream, NULL, NULL);
    SDL_DestroyAudioStream(slot->stream);
    slot->stream = NULL;
  }
  memset(slot, 0, sizeof(*slot));
}

bool parts_and_patterns_audio_free_clip(uint32_t clip_id) {
  AudioClipSlot *clip = find_clip(clip_id);
  if (!clip) return false;
  // Detach every stream callback before releasing the shared PCM buffer.
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (g_voices[i].used && g_voices[i].clip == clip) destroy_voice_slot(&g_voices[i]);
  }
  free(clip->samples);
  memset(clip, 0, sizeof(*clip));
  return true;
}

bool parts_and_patterns_audio_init(void) {
  if (g_audio_ready) return true;
  memset(g_clips, 0, sizeof(g_clips));
  memset(g_voices, 0, sizeof(g_voices));

  if (!SDL_InitSubSystem(SDL_INIT_AUDIO)) {
    return false;
  }

  SDL_AudioSpec spec;
  spec.format = SDL_AUDIO_F32;
  spec.channels = 2;
  spec.freq = 48000;

  g_audio_device = SDL_OpenAudioDevice(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK, &spec);
  if (g_audio_device == 0) {
    return false;
  }

  g_audio_ready = true;
  return true;
}

void parts_and_patterns_audio_shutdown(void) {
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (g_voices[i].used || g_voices[i].stream) {
      destroy_voice_slot(&g_voices[i]);
    }
  }
  for (int i = 0; i < MAX_AUDIO_CLIPS; i++) {
    if (g_clips[i].used && g_clips[i].samples) {
      free(g_clips[i].samples);
    }
    g_clips[i].used = false;
    g_clips[i].samples = NULL;
  }
  if (g_audio_device != 0) {
    SDL_CloseAudioDevice(g_audio_device);
    g_audio_device = 0;
  }
  g_audio_ready = false;
}

bool parts_and_patterns_audio_is_available(void) {
  return g_audio_ready;
}

bool parts_and_patterns_audio_upload_clip(
  uint32_t clip_id,
  const float *samples,
  size_t sample_count,
  int sample_rate,
  int channels
) {
  if (!samples || sample_count == 0 || sample_rate <= 0 || channels <= 0 || channels > MAX_AUDIO_CHANNELS) {
    return false;
  }
  size_t frames = sample_count / (size_t)channels;
  if (frames == 0) return false;

  AudioClipSlot *slot = find_clip(clip_id);
  if (!slot) {
    for (int i = 0; i < MAX_AUDIO_CLIPS; i++) {
      if (!g_clips[i].used) {
        slot = &g_clips[i];
        break;
      }
    }
  }
  if (!slot) return false;

  float *copy = (float *)malloc(sample_count * sizeof(float));
  if (!copy) return false;
  memcpy(copy, samples, sample_count * sizeof(float));

  // Serialize against any active voice callbacks currently reading this clip
  bool locked[MAX_AUDIO_VOICES];
  memset(locked, 0, sizeof(locked));
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (g_voices[i].used && g_voices[i].clip == slot && g_voices[i].stream) {
      SDL_LockAudioStream(g_voices[i].stream);
      locked[i] = true;
    }
  }

  float *old_samples = slot->used ? slot->samples : NULL;
  int old_rate = slot->used ? slot->sample_rate : sample_rate;
  slot->used = true;
  slot->clip_id = clip_id;
  slot->samples = copy;
  slot->sample_count = sample_count;
  slot->sample_rate = sample_rate;
  slot->channels = channels;

  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (locked[i]) {
      if (g_voices[i].frame_cursor > frames) {
        g_voices[i].frame_cursor = frames;
      }
      if (old_rate != sample_rate) {
        SDL_AudioSpec src_spec = { SDL_AUDIO_F32, 2, sample_rate };
        SDL_AudioSpec dst_spec = { SDL_AUDIO_F32, 2, 48000 };
        SDL_SetAudioStreamFormat(g_voices[i].stream, &src_spec, &dst_spec);
      }
      SDL_UnlockAudioStream(g_voices[i].stream);
    }
  }

  if (old_samples) {
    free(old_samples);
  }
  return true;
}

bool parts_and_patterns_audio_decode_wav(
  const uint8_t *bytes,
  size_t byte_len,
  float **out_samples,
  size_t *out_sample_count,
  int *out_sample_rate,
  int *out_channels
) {
  if (!bytes || byte_len == 0 || !out_samples || !out_sample_count || !out_sample_rate || !out_channels) {
    return false;
  }

  SDL_IOStream *io = SDL_IOFromConstMem(bytes, byte_len);
  if (!io) return false;

  SDL_AudioSpec src_spec;
  Uint8 *src_buf = NULL;
  Uint32 src_len = 0;
  if (!SDL_LoadWAV_IO(io, true, &src_spec, &src_buf, &src_len)) {
    return false;
  }

  SDL_AudioSpec dst_spec;
  dst_spec.format = SDL_AUDIO_F32;
  dst_spec.channels = src_spec.channels;
  dst_spec.freq = src_spec.freq;

  Uint8 *dst_buf = NULL;
  int dst_len = 0;
  bool ok = SDL_ConvertAudioSamples(&src_spec, src_buf, (int)src_len, &dst_spec, &dst_buf, &dst_len);
  SDL_free(src_buf);
  if (!ok || !dst_buf || dst_len <= 0) {
    if (dst_buf) SDL_free(dst_buf);
    return false;
  }

  size_t count = (size_t)dst_len / sizeof(float);
  float *copy = (float *)malloc(count * sizeof(float));
  if (!copy) {
    SDL_free(dst_buf);
    return false;
  }
  memcpy(copy, dst_buf, count * sizeof(float));
  SDL_free(dst_buf);

  *out_samples = copy;
  *out_sample_count = count;
  *out_sample_rate = dst_spec.freq;
  *out_channels = dst_spec.channels;
  return true;
}

bool parts_and_patterns_audio_play_voice(
  uint32_t voice_id,
  uint32_t clip_id,
  float volume,
  float pitch,
  float pan,
  bool loop
) {
  if (!g_audio_ready) return false;
  AudioClipSlot *clip = find_clip(clip_id);
  if (!clip || clip_frame_count(clip) == 0) return false;

  // Reclaim any finished one-shot voices before allocating a slot
  parts_and_patterns_audio_tick();
  parts_and_patterns_audio_stop_voice(voice_id);

  AudioVoiceSlot *slot = NULL;
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (!g_voices[i].used) {
      slot = &g_voices[i];
      break;
    }
  }
  if (!slot) return false;

  SDL_AudioSpec src_spec;
  src_spec.format = SDL_AUDIO_F32;
  src_spec.channels = 2;
  src_spec.freq = clip->sample_rate;

  SDL_AudioSpec dst_spec;
  dst_spec.format = SDL_AUDIO_F32;
  dst_spec.channels = 2;
  dst_spec.freq = 48000;

  SDL_AudioStream *stream = SDL_CreateAudioStream(&src_spec, &dst_spec);
  if (!stream) return false;

  float clamped_vol = clamp_volume(volume);
  float clamped_pitch = clamp_pitch(pitch);
  float clamped_pan = clamp_pan(pan);
  SDL_SetAudioStreamGain(stream, clamped_vol);
  SDL_SetAudioStreamFrequencyRatio(stream, clamped_pitch);

  memset(slot, 0, sizeof(*slot));
  slot->used = true;
  slot->voice_id = voice_id;
  slot->clip_id = clip_id;
  slot->clip = clip;
  slot->stream = stream;
  slot->volume = clamped_vol;
  slot->pitch = clamped_pitch;
  slot->pan = clamped_pan;
  slot->loop = loop;
  slot->paused = false;
  slot->source_exhausted = false;
  slot->flushed = false;

  if (!SDL_SetAudioStreamGetCallback(stream, audio_voice_stream_callback, slot)) {
    destroy_voice_slot(slot);
    return false;
  }

  if (!SDL_BindAudioStream(g_audio_device, stream)) {
    destroy_voice_slot(slot);
    return false;
  }

  return true;
}

void parts_and_patterns_audio_update_voice(
  uint32_t voice_id,
  float volume,
  float pitch,
  float pan,
  bool has_loop,
  bool loop
) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->stream) return;

  float clamped_vol = clamp_volume(volume);
  float clamped_pitch = clamp_pitch(pitch);
  float clamped_pan = clamp_pan(pan);

  SDL_LockAudioStream(slot->stream);
  slot->volume = clamped_vol;
  slot->pitch = clamped_pitch;
  slot->pan = clamped_pan;
  if (has_loop) {
    slot->loop = loop;
    if (loop) {
      slot->source_exhausted = false;
      slot->flushed = false;
    }
  }
  SDL_SetAudioStreamGain(slot->stream, clamped_vol);
  SDL_SetAudioStreamFrequencyRatio(slot->stream, clamped_pitch);
  SDL_UnlockAudioStream(slot->stream);
}

void parts_and_patterns_audio_pause_voice(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->stream) return;

  SDL_LockAudioStream(slot->stream);
  if (slot->paused) {
    SDL_UnlockAudioStream(slot->stream);
    return;
  }
  slot->paused = true;
  SDL_UnlockAudioStream(slot->stream);

  SDL_UnbindAudioStream(slot->stream);
}

bool parts_and_patterns_audio_resume_voice(uint32_t voice_id) {
  if (!g_audio_ready || g_audio_device == 0) return false;
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->stream) return false;

  SDL_LockAudioStream(slot->stream);
  if (!slot->paused) {
    SDL_UnlockAudioStream(slot->stream);
    return true;
  }
  slot->paused = false;
  SDL_UnlockAudioStream(slot->stream);

  if (!SDL_BindAudioStream(g_audio_device, slot->stream)) {
    SDL_LockAudioStream(slot->stream);
    slot->paused = true;
    SDL_UnlockAudioStream(slot->stream);
    return false;
  }
  return true;
}

bool parts_and_patterns_audio_is_voice_playing(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->stream) return false;

  SDL_LockAudioStream(slot->stream);
  bool finished = is_slot_finished_locked(slot);
  SDL_UnlockAudioStream(slot->stream);

  if (finished) {
    destroy_voice_slot(slot);
    return false;
  }
  return true;
}

void parts_and_patterns_audio_stop_voice(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot) return;
  destroy_voice_slot(slot);
}

void parts_and_patterns_audio_set_paused(bool paused) {
  if (!g_audio_ready || g_audio_device == 0) return;
  if (paused) {
    SDL_PauseAudioDevice(g_audio_device);
  } else {
    SDL_ResumeAudioDevice(g_audio_device);
  }
}

void parts_and_patterns_audio_tick(void) {
  if (!g_audio_ready) return;
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    AudioVoiceSlot *slot = &g_voices[i];
    if (!slot->used || !slot->stream) continue;

    SDL_LockAudioStream(slot->stream);
    bool finished = is_slot_finished_locked(slot);
    SDL_UnlockAudioStream(slot->stream);

    if (finished) {
      destroy_voice_slot(slot);
    }
  }
}

bool parts_and_patterns_audio_get_voice_diagnostics(
  uint32_t voice_id,
  PartsAndPatternsAudioVoiceDiagnostics *out
) {
  if (!out) return false;
  memset(out, 0, sizeof(*out));

  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->stream) return false;

  SDL_LockAudioStream(slot->stream);
  out->active = slot->used && !is_slot_finished_locked(slot);
  out->paused = slot->paused;
  out->loop = slot->loop;
  out->source_exhausted = slot->source_exhausted;
  out->clip_id = slot->clip_id;
  out->frame_cursor = slot->frame_cursor;
  out->total_frames = clip_frame_count(slot->clip);
  out->total_frames_rendered = slot->total_frames_rendered;
  out->chunk_renders = slot->chunk_renders;
  out->volume = slot->volume;
  out->pitch = slot->pitch;
  out->pan = slot->pan;
  out->last_peak_l = slot->last_peak_l;
  out->last_peak_r = slot->last_peak_r;
  out->last_rms_l = slot->last_rms_l;
  out->last_rms_r = slot->last_rms_r;
  SDL_UnlockAudioStream(slot->stream);
  return true;
}

int parts_and_patterns_audio_get_active_voice_count(void) {
  int count = 0;
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (g_voices[i].used) count++;
  }
  return count;
}
