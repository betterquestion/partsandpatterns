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
  char bus_name[64];
} PartsAndPatternsAudioVoiceDiagnostics;

typedef struct PartsAndPatternsAudioBusDiagnostics {
  bool exists;
  bool muted;
  bool lowpass_enabled;
  bool reverb_enabled;
  float volume;
  float effective_gain;
  float lowpass_cutoff_hz;
  float lowpass_resonance;
  float reverb_room_size;
  float reverb_damping;
  float reverb_wet;
  float last_peak_l;
  float last_peak_r;
  float last_rms_l;
  float last_rms_r;
  char name[64];
  char parent_name[64];
} PartsAndPatternsAudioBusDiagnostics;

bool parts_and_patterns_audio_init(void);
bool parts_and_patterns_audio_init_offline(int sample_rate);
void parts_and_patterns_audio_shutdown(void);
bool parts_and_patterns_audio_is_available(void);
int parts_and_patterns_audio_get_decoders(char *out_buf, size_t out_cap);
int parts_and_patterns_audio_generate_offline(float *out_stereo, size_t frame_count);

bool parts_and_patterns_audio_free_clip(uint32_t clip_id);

bool parts_and_patterns_audio_upload_clip(
  uint32_t clip_id,
  const float *samples,
  size_t sample_count,
  int sample_rate,
  int channels
);

bool parts_and_patterns_audio_load_clip_file(
  uint32_t clip_id,
  const char *path,
  bool stream,
  int *out_sample_rate,
  int *out_channels,
  double *out_duration
);

bool parts_and_patterns_audio_load_clip_bytes(
  uint32_t clip_id,
  const uint8_t *bytes,
  size_t byte_len,
  bool stream,
  int *out_sample_rate,
  int *out_channels,
  double *out_duration
);

bool parts_and_patterns_audio_decode(
  const uint8_t *bytes,
  size_t byte_len,
  float **out_samples,
  size_t *out_sample_count,
  int *out_sample_rate,
  int *out_channels
);

bool parts_and_patterns_audio_decode_wav(
  const uint8_t *bytes,
  size_t byte_len,
  float **out_samples,
  size_t *out_sample_count,
  int *out_sample_rate,
  int *out_channels
);

bool parts_and_patterns_audio_configure_bus(
  const char *name,
  const char *parent_name,
  float volume,
  bool muted
);

bool parts_and_patterns_audio_set_bus_lowpass(
  const char *name,
  bool enabled,
  float cutoff_hz,
  float resonance
);

bool parts_and_patterns_audio_set_bus_reverb(
  const char *name,
  bool enabled,
  float room_size,
  float damping,
  float wet
);

bool parts_and_patterns_audio_play_voice(
  uint32_t voice_id,
  uint32_t clip_id,
  float volume,
  float pitch,
  float pan,
  bool loop
);

bool parts_and_patterns_audio_play_voice_on_bus(
  uint32_t voice_id,
  uint32_t clip_id,
  const char *bus_name,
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

bool parts_and_patterns_audio_set_voice_bus(
  uint32_t voice_id,
  const char *bus_name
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

bool parts_and_patterns_audio_get_bus_diagnostics(
  const char *name,
  PartsAndPatternsAudioBusDiagnostics *out
);

int parts_and_patterns_audio_get_active_voice_count(void);

#endif
