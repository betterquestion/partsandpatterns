#ifndef SDL_TS_AUDIO_H
#define SDL_TS_AUDIO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

bool sdlts_audio_init(void);
void sdlts_audio_shutdown(void);
bool sdlts_audio_is_available(void);

bool sdlts_audio_upload_clip(
  uint32_t clip_id,
  const float *samples,
  size_t sample_count,
  int sample_rate,
  int channels
);

bool sdlts_audio_decode_wav(
  const uint8_t *bytes,
  size_t byte_len,
  float **out_samples,
  size_t *out_sample_count,
  int *out_sample_rate,
  int *out_channels
);

bool sdlts_audio_play_voice(
  uint32_t voice_id,
  uint32_t clip_id,
  float volume,
  float pitch,
  float pan,
  bool loop
);

void sdlts_audio_update_voice(
  uint32_t voice_id,
  float volume,
  float pitch,
  float pan
);

bool sdlts_audio_is_voice_playing(uint32_t voice_id);
void sdlts_audio_stop_voice(uint32_t voice_id);
void sdlts_audio_set_paused(bool paused);
void sdlts_audio_tick(void);

#endif
