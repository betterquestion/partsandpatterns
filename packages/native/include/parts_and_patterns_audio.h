#ifndef PARTS_AND_PATTERNS_AUDIO_H
#define PARTS_AND_PATTERNS_AUDIO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct PartsAndPatternsAudioVoiceDiagnostics {
  bool active;
  bool paused;
  bool loop;
  bool source_exhausted;
  uint32_t clip_id;
  size_t frame_cursor;
  size_t total_frames;
  size_t total_frames_rendered;
  uint64_t chunk_renders;
  float volume;
  float pitch;
  float pan;
  float last_peak_l;
  float last_peak_r;
  float last_rms_l;
  float last_rms_r;
} PartsAndPatternsAudioVoiceDiagnostics;

bool parts_and_patterns_audio_init(void);
void parts_and_patterns_audio_shutdown(void);
bool parts_and_patterns_audio_is_available(void);

bool parts_and_patterns_audio_free_clip(uint32_t clip_id);

bool parts_and_patterns_audio_upload_clip(
  uint32_t clip_id,
  const float *samples,
  size_t sample_count,
  int sample_rate,
  int channels
);

bool parts_and_patterns_audio_decode_wav(
  const uint8_t *bytes,
  size_t byte_len,
  float **out_samples,
  size_t *out_sample_count,
  int *out_sample_rate,
  int *out_channels
);

bool parts_and_patterns_audio_play_voice(
  uint32_t voice_id,
  uint32_t clip_id,
  float volume,
  float pitch,
  float pan,
  bool loop
);

void parts_and_patterns_audio_update_voice(
  uint32_t voice_id,
  float volume,
  float pitch,
  float pan,
  bool has_loop,
  bool loop
);

void parts_and_patterns_audio_pause_voice(uint32_t voice_id);
bool parts_and_patterns_audio_resume_voice(uint32_t voice_id);
bool parts_and_patterns_audio_is_voice_playing(uint32_t voice_id);
void parts_and_patterns_audio_stop_voice(uint32_t voice_id);
void parts_and_patterns_audio_set_paused(bool paused);
void parts_and_patterns_audio_tick(void);

bool parts_and_patterns_audio_get_voice_diagnostics(
  uint32_t voice_id,
  PartsAndPatternsAudioVoiceDiagnostics *out
);
int parts_and_patterns_audio_get_active_voice_count(void);

#endif
