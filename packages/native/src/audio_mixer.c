#include "parts_and_patterns_audio.h"

#include <SDL3/SDL.h>

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define MAX_AUDIO_CLIPS 128
#define MAX_AUDIO_VOICES 64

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
  SDL_AudioStream *stream;
  float volume;
  float pitch;
  float pan;
  bool loop;
} AudioVoiceSlot;

static SDL_AudioDeviceID g_audio_device = 0;
static bool g_audio_ready = false;
static AudioClipSlot g_clips[MAX_AUDIO_CLIPS];
static AudioVoiceSlot g_voices[MAX_AUDIO_VOICES];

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

static void feed_clip_to_stream(SDL_AudioStream *stream, const AudioClipSlot *clip, float pan) {
  if (!stream || !clip || !clip->samples || clip->sample_count == 0) return;

  float clamped_pan = pan < -1.0f ? -1.0f : (pan > 1.0f ? 1.0f : pan);
  float angle = (clamped_pan + 1.0f) * 0.25f * 3.14159265f;
  float gain_l = cosf(angle);
  float gain_r = sinf(angle);

  size_t frames = clip->channels > 0 ? clip->sample_count / (size_t)clip->channels : 0;
  if (frames == 0) return;

  float *stereo = (float *)malloc(frames * 2 * sizeof(float));
  if (!stereo) return;

  if (clip->channels == 1) {
    for (size_t i = 0; i < frames; i++) {
      float s = clip->samples[i];
      stereo[i * 2] = s * gain_l;
      stereo[i * 2 + 1] = s * gain_r;
    }
  } else {
    for (size_t i = 0; i < frames; i++) {
      float l = clip->samples[i * (size_t)clip->channels];
      float r = clip->samples[i * (size_t)clip->channels + 1];
      stereo[i * 2] = l * gain_l * 1.41421356f;
      stereo[i * 2 + 1] = r * gain_r * 1.41421356f;
    }
  }

  SDL_PutAudioStreamData(stream, stereo, (int)(frames * 2 * sizeof(float)));
  free(stereo);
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
    if (g_voices[i].used && g_voices[i].stream) {
      SDL_DestroyAudioStream(g_voices[i].stream);
    }
    g_voices[i].used = false;
    g_voices[i].stream = NULL;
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
  if (!samples || sample_count == 0 || sample_rate <= 0 || channels <= 0) return false;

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

  if (slot->used && slot->samples) {
    free(slot->samples);
  }
  slot->used = true;
  slot->clip_id = clip_id;
  slot->samples = copy;
  slot->sample_count = sample_count;
  slot->sample_rate = sample_rate;
  slot->channels = channels;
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
  const AudioClipSlot *clip = find_clip(clip_id);
  if (!clip) return false;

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

  float clamped_vol = volume < 0.0f ? 0.0f : volume;
  float clamped_pitch = pitch < 0.1f ? 0.1f : (pitch > 4.0f ? 4.0f : pitch);
  SDL_SetAudioStreamGain(stream, clamped_vol);
  SDL_SetAudioStreamFrequencyRatio(stream, clamped_pitch);

  feed_clip_to_stream(stream, clip, pan);
  if (!loop) {
    SDL_FlushAudioStream(stream);
  }

  if (!SDL_BindAudioStream(g_audio_device, stream)) {
    SDL_DestroyAudioStream(stream);
    return false;
  }

  slot->used = true;
  slot->voice_id = voice_id;
  slot->clip_id = clip_id;
  slot->stream = stream;
  slot->volume = clamped_vol;
  slot->pitch = clamped_pitch;
  slot->pan = pan;
  slot->loop = loop;
  return true;
}

void parts_and_patterns_audio_update_voice(uint32_t voice_id, float volume, float pitch, float pan) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->stream) return;

  float clamped_vol = volume < 0.0f ? 0.0f : volume;
  float clamped_pitch = pitch < 0.1f ? 0.1f : (pitch > 4.0f ? 4.0f : pitch);
  slot->volume = clamped_vol;
  slot->pitch = clamped_pitch;
  slot->pan = pan;
  SDL_SetAudioStreamGain(slot->stream, clamped_vol);
  SDL_SetAudioStreamFrequencyRatio(slot->stream, clamped_pitch);
}

bool parts_and_patterns_audio_is_voice_playing(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->stream) return false;
  if (slot->loop) return true;
  return SDL_GetAudioStreamQueued(slot->stream) > 0;
}

void parts_and_patterns_audio_stop_voice(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot) return;
  if (slot->stream) {
    SDL_DestroyAudioStream(slot->stream);
    slot->stream = NULL;
  }
  slot->used = false;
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
    if (slot->loop) {
      const AudioClipSlot *clip = find_clip(slot->clip_id);
      if (clip) {
        int queued = SDL_GetAudioStreamQueued(slot->stream);
        int clip_bytes = (int)((clip->sample_count / (size_t)(clip->channels > 0 ? clip->channels : 1)) * 2 * sizeof(float));
        if (queued < clip_bytes) {
          feed_clip_to_stream(slot->stream, clip, slot->pan);
        }
      }
    }
  }
}
