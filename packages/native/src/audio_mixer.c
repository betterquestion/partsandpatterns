#include "parts_and_patterns_audio.h"

#include <SDL3/SDL.h>
#include <SDL3_mixer/SDL_mixer.h>

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_AUDIO_CLIPS 256
#define MAX_AUDIO_VOICES 128
#define MAX_AUDIO_BUSES 64
#define MAX_AUDIO_CHANNELS 32
#define AUDIO_PI 3.14159265358979323846f
#define AUDIO_DEFAULT_SAMPLE_RATE 48000

#define REVERB_NUM_COMBS 4
#define REVERB_NUM_ALLPASS 2
#define REVERB_MAX_DELAY 4096

typedef struct AudioBiquadChannel {
  float z1;
  float z2;
} AudioBiquadChannel;

typedef struct AudioLowPassState {
  bool enabled;
  float cutoff_hz;
  float resonance;
  AudioBiquadChannel ch[2];
} AudioLowPassState;

typedef struct AudioCombFilter {
  float buffer[REVERB_MAX_DELAY];
  int size;
  int index;
  float filter_store;
} AudioCombFilter;

typedef struct AudioAllpassFilter {
  float buffer[REVERB_MAX_DELAY];
  int size;
  int index;
} AudioAllpassFilter;

typedef struct AudioReverbDsp {
  int sample_rate;
  AudioCombFilter combs[2][REVERB_NUM_COMBS];
  AudioAllpassFilter allpass[2][REVERB_NUM_ALLPASS];
} AudioReverbDsp;

typedef struct AudioReverbState {
  bool enabled;
  float room_size;
  float damping;
  float wet;
  AudioReverbDsp *dsp;
} AudioReverbState;

typedef struct AudioBusSlot {
  bool used;
  char name[64];
  int parent_index;
  float volume;
  bool muted;
  MIX_Group *group;
  AudioLowPassState lowpass;
  AudioReverbState reverb;
  float last_peak_l;
  float last_peak_r;
  float last_rms_l;
  float last_rms_r;
} AudioBusSlot;

typedef struct AudioClipSlot {
  bool used;
  uint32_t clip_id;
  MIX_Audio *audio;
  uint8_t *owned_bytes;
  int sample_rate;
  int channels;
  size_t total_frames;
  bool is_stream;
} AudioClipSlot;

typedef struct AudioVoiceSlot {
  bool used;
  uint32_t voice_id;
  uint32_t clip_id;
  int bus_index;
  MIX_Track *track;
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
  bool loop;
  bool paused;
} AudioVoiceSlot;

static MIX_Mixer *g_mixer = NULL;
static SDL_Mutex *g_dsp_mutex = NULL;
static bool g_audio_ready = false;
static bool g_offline_mode = false;
static bool g_app_paused = false;
static int g_mixer_sample_rate = AUDIO_DEFAULT_SAMPLE_RATE;

static AudioClipSlot g_clips[MAX_AUDIO_CLIPS];
static AudioVoiceSlot g_voices[MAX_AUDIO_VOICES];
static AudioBusSlot g_buses[MAX_AUDIO_BUSES];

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

static float clamp_unit(float v) {
  if (!isfinite(v) || v < 0.0f) return 0.0f;
  if (v > 1.0f) return 1.0f;
  return v;
}

static float flush_denormal(float x) {
  return (fabsf(x) < 1e-20f) ? 0.0f : x;
}

static MIX_StereoGains pan_to_stereo_gains(float pan) {
  float p = clamp_pan(pan);
  MIX_StereoGains g;
  g.left = p > 0.0f ? (1.0f - p) : 1.0f;
  g.right = p < 0.0f ? (1.0f + p) : 1.0f;
  return g;
}

static void init_reverb_dsp(AudioReverbDsp *dsp, int sample_rate) {
  static const int base_combs[REVERB_NUM_COMBS] = { 1116, 1188, 1277, 1356 };
  static const int base_allpass[REVERB_NUM_ALLPASS] = { 556, 441 };
  const int stereo_spread = 23;

  memset(dsp, 0, sizeof(*dsp));
  if (sample_rate < 8000) sample_rate = AUDIO_DEFAULT_SAMPLE_RATE;
  dsp->sample_rate = sample_rate;
  float scale = (float)sample_rate / 44100.0f;

  for (int ch = 0; ch < 2; ch++) {
    int spread = ch == 1 ? stereo_spread : 0;
    for (int i = 0; i < REVERB_NUM_COMBS; i++) {
      int sz = (int)((float)(base_combs[i] + spread) * scale);
      if (sz < 16) sz = 16;
      if (sz > REVERB_MAX_DELAY) sz = REVERB_MAX_DELAY;
      dsp->combs[ch][i].size = sz;
    }
    for (int i = 0; i < REVERB_NUM_ALLPASS; i++) {
      int sz = (int)((float)(base_allpass[i] + spread) * scale);
      if (sz < 16) sz = 16;
      if (sz > REVERB_MAX_DELAY) sz = REVERB_MAX_DELAY;
      dsp->allpass[ch][i].size = sz;
    }
  }
}

static void process_lowpass_stereo(
  AudioBiquadChannel ch_state[2],
  float *pcm,
  int frames,
  int channels,
  int sample_rate,
  float cutoff_hz,
  float resonance
) {
  if (frames <= 0 || channels <= 0 || sample_rate <= 0) return;

  float nyquist = (float)sample_rate * 0.45f;
  float fc = cutoff_hz;
  if (!isfinite(fc) || fc < 20.0f) fc = 20.0f;
  if (fc > nyquist) fc = nyquist;

  float q = resonance;
  if (!isfinite(q) || q < 0.1f) q = 0.70710678f;
  if (q > 12.0f) q = 12.0f;

  float w0 = 2.0f * AUDIO_PI * fc / (float)sample_rate;
  float cos_w0 = cosf(w0);
  float sin_w0 = sinf(w0);
  float alpha = sin_w0 / (2.0f * q);

  float a0 = 1.0f + alpha;
  float inv_a0 = 1.0f / a0;
  float b0 = ((1.0f - cos_w0) * 0.5f) * inv_a0;
  float b1 = (1.0f - cos_w0) * inv_a0;
  float b2 = b0;
  float a1 = (-2.0f * cos_w0) * inv_a0;
  float a2 = (1.0f - alpha) * inv_a0;

  int active_ch = channels < 2 ? channels : 2;
  for (int f = 0; f < frames; f++) {
    for (int c = 0; c < active_ch; c++) {
      float x = pcm[f * channels + c];
      AudioBiquadChannel *st = &ch_state[c];
      float y = b0 * x + st->z1;
      st->z1 = flush_denormal(b1 * x - a1 * y + st->z2);
      st->z2 = flush_denormal(b2 * x - a2 * y);
      pcm[f * channels + c] = y;
    }
  }
}

static void process_reverb_stereo(
  AudioReverbDsp *dsp,
  float *pcm,
  int frames,
  int channels,
  int sample_rate,
  float room_size,
  float damping,
  float wet
) {
  if (!dsp || frames <= 0 || channels <= 0 || wet <= 0.0f) return;
  if (dsp->sample_rate != sample_rate) {
    init_reverb_dsp(dsp, sample_rate);
  }

  float feedback = 0.28f + clamp_unit(room_size) * 0.68f;
  float damp1 = clamp_unit(damping) * 0.45f;
  float damp2 = 1.0f - damp1;
  float wet_mix = clamp_unit(wet);
  float dry_mix = 1.0f - wet_mix * 0.5f;
  const float input_gain = 0.015f;
  const float allpass_fb = 0.5f;

  for (int f = 0; f < frames; f++) {
    float in_l = pcm[f * channels];
    float in_r = channels > 1 ? pcm[f * channels + 1] : in_l;
    float mono_in = (in_l + in_r) * input_gain;

    float out_ch[2] = { 0.0f, 0.0f };
    for (int c = 0; c < 2; c++) {
      float acc = 0.0f;
      for (int i = 0; i < REVERB_NUM_COMBS; i++) {
        AudioCombFilter *comb = &dsp->combs[c][i];
        float delayed = comb->buffer[comb->index];
        comb->filter_store = flush_denormal(delayed * damp2 + comb->filter_store * damp1);
        comb->buffer[comb->index] = flush_denormal(mono_in + comb->filter_store * feedback);
        comb->index++;
        if (comb->index >= comb->size) comb->index = 0;
        acc += delayed;
      }

      for (int i = 0; i < REVERB_NUM_ALLPASS; i++) {
        AudioAllpassFilter *ap = &dsp->allpass[c][i];
        float delayed = ap->buffer[ap->index];
        float y = -acc + delayed;
        ap->buffer[ap->index] = flush_denormal(acc + delayed * allpass_fb);
        ap->index++;
        if (ap->index >= ap->size) ap->index = 0;
        acc = y;
      }

      out_ch[c] = acc;
    }

    pcm[f * channels] = in_l * dry_mix + out_ch[0] * wet_mix;
    if (channels > 1) {
      pcm[f * channels + 1] = in_r * dry_mix + out_ch[1] * wet_mix;
    }
  }
}

static void compute_metering(
  const float *pcm,
  int frames,
  int channels,
  float *out_peak_l,
  float *out_peak_r,
  float *out_rms_l,
  float *out_rms_r
) {
  if (frames <= 0 || channels <= 0) return;
  float peak_l = 0.0f;
  float peak_r = 0.0f;
  double sum_l = 0.0;
  double sum_r = 0.0;
  for (int i = 0; i < frames; i++) {
    float l = pcm[i * channels];
    float r = channels > 1 ? pcm[i * channels + 1] : l;
    float al = fabsf(l);
    float ar = fabsf(r);
    if (al > peak_l) peak_l = al;
    if (ar > peak_r) peak_r = ar;
    sum_l += (double)l * (double)l;
    sum_r += (double)r * (double)r;
  }
  *out_peak_l = peak_l;
  *out_peak_r = peak_r;
  *out_rms_l = (float)sqrt(sum_l / (double)frames);
  *out_rms_r = (float)sqrt(sum_r / (double)frames);
}

static float compute_bus_chain_gain_locked(int bus_index, bool include_master) {
  if (bus_index < 0 || bus_index >= MAX_AUDIO_BUSES || !g_buses[bus_index].used) {
    return 1.0f;
  }
  float gain = 1.0f;
  int cur = bus_index;
  int steps = 0;
  while (cur >= 0 && cur < MAX_AUDIO_BUSES && steps < MAX_AUDIO_BUSES) {
    if (cur == 0 && !include_master) break;
    const AudioBusSlot *b = &g_buses[cur];
    if (!b->used) break;
    if (b->muted || b->volume <= 0.0f) return 0.0f;
    gain *= b->volume;
    cur = b->parent_index;
    steps++;
  }
  return gain;
}

static void collect_inherited_dsp_locked(
  int bus_index,
  bool include_master,
  bool *out_lp_enabled,
  float *out_lp_cutoff,
  float *out_lp_res,
  bool *out_rev_enabled,
  float *out_rev_room,
  float *out_rev_damp,
  float *out_rev_wet
) {
  *out_lp_enabled = false;
  *out_lp_cutoff = 20000.0f;
  *out_lp_res = 0.70710678f;
  *out_rev_enabled = false;
  *out_rev_room = 0.5f;
  *out_rev_damp = 0.5f;
  *out_rev_wet = 0.0f;

  int cur = bus_index;
  int steps = 0;
  while (cur >= 0 && cur < MAX_AUDIO_BUSES && steps < MAX_AUDIO_BUSES) {
    if (cur == 0 && !include_master) break;
    const AudioBusSlot *b = &g_buses[cur];
    if (!b->used) break;

    if (b->lowpass.enabled) {
      if (!*out_lp_enabled || b->lowpass.cutoff_hz < *out_lp_cutoff) {
        *out_lp_enabled = true;
        *out_lp_cutoff = b->lowpass.cutoff_hz;
        *out_lp_res = b->lowpass.resonance;
      }
    }
    if (b->reverb.enabled && b->reverb.wet > 0.0f) {
      if (!*out_rev_enabled || b->reverb.wet > *out_rev_wet) {
        *out_rev_enabled = true;
        *out_rev_room = b->reverb.room_size;
        *out_rev_damp = b->reverb.damping;
        *out_rev_wet = b->reverb.wet;
      }
    }
    cur = b->parent_index;
    steps++;
  }
}

static void SDLCALL audio_group_postmix_cb(
  void *userdata,
  MIX_Group *group,
  const SDL_AudioSpec *spec,
  float *pcm,
  int samples
) {
  (void)group;
  AudioBusSlot *bus = (AudioBusSlot *)userdata;
  if (!bus || !bus->used || !spec || !pcm || samples <= 0 || spec->channels <= 0) return;
  int bus_index = (int)(bus - g_buses);
  int frames = samples / spec->channels;

  if (g_dsp_mutex) SDL_LockMutex(g_dsp_mutex);

  float rel_gain = compute_bus_chain_gain_locked(bus_index, false);
  if (rel_gain <= 0.0f) {
    memset(pcm, 0, (size_t)samples * sizeof(float));
    bus->last_peak_l = 0.0f;
    bus->last_peak_r = 0.0f;
    bus->last_rms_l = 0.0f;
    bus->last_rms_r = 0.0f;
    if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
    return;
  }

  if (rel_gain != 1.0f) {
    for (int i = 0; i < samples; i++) {
      pcm[i] *= rel_gain;
    }
  }

  bool lp_en = false;
  float lp_cutoff = 20000.0f;
  float lp_res = 0.70710678f;
  bool rev_en = false;
  float rev_room = 0.5f;
  float rev_damp = 0.5f;
  float rev_wet = 0.0f;

  collect_inherited_dsp_locked(
    bus_index,
    false,
    &lp_en, &lp_cutoff, &lp_res,
    &rev_en, &rev_room, &rev_damp, &rev_wet
  );

  if (lp_en) {
    process_lowpass_stereo(bus->lowpass.ch, pcm, frames, spec->channels, spec->freq, lp_cutoff, lp_res);
  }
  if (rev_en && bus->reverb.dsp) {
    process_reverb_stereo(bus->reverb.dsp, pcm, frames, spec->channels, spec->freq, rev_room, rev_damp, rev_wet);
  }

  compute_metering(pcm, frames, spec->channels, &bus->last_peak_l, &bus->last_peak_r, &bus->last_rms_l, &bus->last_rms_r);

  if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
}

static void SDLCALL audio_master_postmix_cb(
  void *userdata,
  MIX_Mixer *mixer,
  const SDL_AudioSpec *spec,
  float *pcm,
  int samples
) {
  (void)mixer;
  AudioBusSlot *master = (AudioBusSlot *)userdata;
  if (!master || !master->used || !spec || !pcm || samples <= 0 || spec->channels <= 0) return;
  int frames = samples / spec->channels;

  if (g_dsp_mutex) SDL_LockMutex(g_dsp_mutex);

  float master_gain = master->muted ? 0.0f : master->volume;
  if (master_gain <= 0.0f) {
    memset(pcm, 0, (size_t)samples * sizeof(float));
    master->last_peak_l = 0.0f;
    master->last_peak_r = 0.0f;
    master->last_rms_l = 0.0f;
    master->last_rms_r = 0.0f;
    if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
    return;
  }

  if (master_gain != 1.0f) {
    for (int i = 0; i < samples; i++) {
      pcm[i] *= master_gain;
    }
  }

  if (master->lowpass.enabled) {
    process_lowpass_stereo(
      master->lowpass.ch,
      pcm,
      frames,
      spec->channels,
      spec->freq,
      master->lowpass.cutoff_hz,
      master->lowpass.resonance
    );
  }
  if (master->reverb.enabled && master->reverb.dsp) {
    process_reverb_stereo(
      master->reverb.dsp,
      pcm,
      frames,
      spec->channels,
      spec->freq,
      master->reverb.room_size,
      master->reverb.damping,
      master->reverb.wet
    );
  }

  compute_metering(pcm, frames, spec->channels, &master->last_peak_l, &master->last_peak_r, &master->last_rms_l, &master->last_rms_r);

  if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
}

static void SDLCALL audio_track_cooked_cb(
  void *userdata,
  MIX_Track *track,
  const SDL_AudioSpec *spec,
  float *pcm,
  int samples
) {
  (void)track;
  AudioVoiceSlot *slot = (AudioVoiceSlot *)userdata;
  if (!slot || !slot->used || !spec || !pcm || samples <= 0 || spec->channels <= 0) return;
  int frames = samples / spec->channels;
  slot->total_frames_rendered += (size_t)frames;
  slot->chunk_renders++;
  MIX_StereoGains stereo = pan_to_stereo_gains(slot->pan);
  float peak_l = 0.0f;
  float peak_r = 0.0f;
  float rms_l = 0.0f;
  float rms_r = 0.0f;
  compute_metering(pcm, frames, spec->channels, &peak_l, &peak_r, &rms_l, &rms_r);
  slot->last_peak_l = peak_l * stereo.left;
  slot->last_peak_r = peak_r * stereo.right;
  slot->last_rms_l = rms_l * stereo.left;
  slot->last_rms_r = rms_r * stereo.right;
}

static int find_bus_index(const char *name) {
  if (!name || !name[0]) return 0;
  for (int i = 0; i < MAX_AUDIO_BUSES; i++) {
    if (g_buses[i].used && strcmp(g_buses[i].name, name) == 0) {
      return i;
    }
  }
  return -1;
}

static int ensure_bus_index(const char *name) {
  if (!name || !name[0]) return 0;
  int idx = find_bus_index(name);
  if (idx >= 0) return idx;
  if (!g_mixer) return -1;

  for (int i = 1; i < MAX_AUDIO_BUSES; i++) {
    if (!g_buses[i].used) {
      MIX_Group *group = MIX_CreateGroup(g_mixer);
      if (!group) return -1;
      memset(&g_buses[i], 0, sizeof(g_buses[i]));
      g_buses[i].used = true;
      snprintf(g_buses[i].name, sizeof(g_buses[i].name), "%s", name);
      g_buses[i].parent_index = 0;
      g_buses[i].volume = 1.0f;
      g_buses[i].muted = false;
      g_buses[i].group = group;
      g_buses[i].lowpass.cutoff_hz = 20000.0f;
      g_buses[i].lowpass.resonance = 0.70710678f;
      g_buses[i].reverb.room_size = 0.5f;
      g_buses[i].reverb.damping = 0.5f;
      g_buses[i].reverb.wet = 0.0f;
      MIX_SetGroupPostMixCallback(group, audio_group_postmix_cb, &g_buses[i]);
      return i;
    }
  }
  return -1;
}

static bool bus_has_ancestor(int start_idx, int candidate_ancestor) {
  int cur = start_idx;
  int steps = 0;
  while (cur >= 0 && cur < MAX_AUDIO_BUSES && steps < MAX_AUDIO_BUSES) {
    if (cur == candidate_ancestor) return true;
    cur = g_buses[cur].parent_index;
    steps++;
  }
  return false;
}

static void ensure_reverb_dsp_for_subtree(int root_bus_index) {
  for (int i = 0; i < MAX_AUDIO_BUSES; i++) {
    if (!g_buses[i].used) continue;
    if (i == root_bus_index || (root_bus_index != 0 && bus_has_ancestor(i, root_bus_index))) {
      if (!g_buses[i].reverb.dsp) {
        AudioReverbDsp *dsp = (AudioReverbDsp *)calloc(1, sizeof(AudioReverbDsp));
        if (dsp) {
          init_reverb_dsp(dsp, g_mixer_sample_rate);
          if (g_dsp_mutex) SDL_LockMutex(g_dsp_mutex);
          g_buses[i].reverb.dsp = dsp;
          if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
        }
      }
    }
  }
}

static AudioClipSlot *find_clip(uint32_t clip_id) {
  for (int i = 0; i < MAX_AUDIO_CLIPS; i++) {
    if (g_clips[i].used && g_clips[i].clip_id == clip_id) {
      return &g_clips[i];
    }
  }
  return NULL;
}

static AudioClipSlot *alloc_or_replace_clip_slot(uint32_t clip_id) {
  AudioClipSlot *existing = find_clip(clip_id);
  if (existing) {
    parts_and_patterns_audio_free_clip(clip_id);
  }
  for (int i = 0; i < MAX_AUDIO_CLIPS; i++) {
    if (!g_clips[i].used) {
      memset(&g_clips[i], 0, sizeof(g_clips[i]));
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

static void release_voice_slot(AudioVoiceSlot *slot) {
  if (!slot || !slot->used) return;
  if (slot->track) {
    MIX_SetTrackCookedCallback(slot->track, NULL, NULL);
    MIX_StopTrack(slot->track, 0);
    MIX_DestroyTrack(slot->track);
    slot->track = NULL;
  }
  memset(slot, 0, sizeof(*slot));
}

static bool init_common(bool offline, int sample_rate) {
  if (g_audio_ready) return true;

  memset(g_clips, 0, sizeof(g_clips));
  memset(g_voices, 0, sizeof(g_voices));
  memset(g_buses, 0, sizeof(g_buses));
  g_app_paused = false;
  g_offline_mode = offline;

  if (!MIX_Init()) {
    return false;
  }

  SDL_AudioSpec spec;
  spec.format = SDL_AUDIO_F32;
  spec.channels = 2;
  spec.freq = sample_rate > 0 ? sample_rate : AUDIO_DEFAULT_SAMPLE_RATE;

  if (offline) {
    g_mixer = MIX_CreateMixer(&spec);
  } else {
    g_mixer = MIX_CreateMixerDevice(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK, &spec);
  }
  if (!g_mixer) {
    MIX_Quit();
    return false;
  }

  SDL_AudioSpec actual = spec;
  if (MIX_GetMixerFormat(g_mixer, &actual) && actual.freq > 0) {
    g_mixer_sample_rate = actual.freq;
  } else {
    g_mixer_sample_rate = spec.freq;
  }

  g_dsp_mutex = SDL_CreateMutex();

  g_buses[0].used = true;
  snprintf(g_buses[0].name, sizeof(g_buses[0].name), "master");
  g_buses[0].parent_index = -1;
  g_buses[0].volume = 1.0f;
  g_buses[0].muted = false;
  g_buses[0].group = NULL;
  g_buses[0].lowpass.cutoff_hz = 20000.0f;
  g_buses[0].lowpass.resonance = 0.70710678f;
  g_buses[0].reverb.room_size = 0.5f;
  g_buses[0].reverb.damping = 0.5f;
  g_buses[0].reverb.wet = 0.0f;

  MIX_SetPostMixCallback(g_mixer, audio_master_postmix_cb, &g_buses[0]);

  g_audio_ready = true;
  return true;
}

bool parts_and_patterns_audio_init(void) {
  return init_common(false, AUDIO_DEFAULT_SAMPLE_RATE);
}

bool parts_and_patterns_audio_init_offline(int sample_rate) {
  return init_common(true, sample_rate > 0 ? sample_rate : AUDIO_DEFAULT_SAMPLE_RATE);
}

void parts_and_patterns_audio_shutdown(void) {
  if (!g_audio_ready && !g_mixer) return;

  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    release_voice_slot(&g_voices[i]);
  }
  for (int i = 0; i < MAX_AUDIO_CLIPS; i++) {
    if (g_clips[i].used) {
      if (g_clips[i].audio) {
        MIX_DestroyAudio(g_clips[i].audio);
      }
      free(g_clips[i].owned_bytes);
      memset(&g_clips[i], 0, sizeof(g_clips[i]));
    }
  }

  if (g_mixer) {
    MIX_SetPostMixCallback(g_mixer, NULL, NULL);
    for (int i = 1; i < MAX_AUDIO_BUSES; i++) {
      if (g_buses[i].used && g_buses[i].group) {
        MIX_SetGroupPostMixCallback(g_buses[i].group, NULL, NULL);
      }
    }
    MIX_DestroyMixer(g_mixer);
    g_mixer = NULL;
  }

  for (int i = 0; i < MAX_AUDIO_BUSES; i++) {
    free(g_buses[i].reverb.dsp);
    memset(&g_buses[i], 0, sizeof(g_buses[i]));
  }

  if (g_dsp_mutex) {
    SDL_DestroyMutex(g_dsp_mutex);
    g_dsp_mutex = NULL;
  }

  MIX_Quit();
  g_audio_ready = false;
  g_offline_mode = false;
  g_app_paused = false;
}

bool parts_and_patterns_audio_is_available(void) {
  return g_audio_ready && g_mixer != NULL;
}

int parts_and_patterns_audio_get_decoders(char *out_buf, size_t out_cap) {
  int count = MIX_GetNumAudioDecoders();
  if (!out_buf || out_cap == 0) return count;
  out_buf[0] = '\0';
  size_t pos = 0;
  for (int i = 0; i < count; i++) {
    const char *name = MIX_GetAudioDecoder(i);
    if (!name) continue;
    int written = snprintf(out_buf + pos, out_cap - pos, "%s%s", pos > 0 ? "," : "", name);
    if (written < 0 || (size_t)written >= out_cap - pos) break;
    pos += (size_t)written;
  }
  return count;
}

int parts_and_patterns_audio_generate_offline(float *out_stereo, size_t frame_count) {
  if (!g_audio_ready || !g_offline_mode || !g_mixer || !out_stereo || frame_count == 0) {
    return -1;
  }
  int bytes = (int)(frame_count * 2 * sizeof(float));
  int got = MIX_Generate(g_mixer, out_stereo, bytes);
  if (got < 0) return -1;
  return got / (int)(2 * sizeof(float));
}

bool parts_and_patterns_audio_free_clip(uint32_t clip_id) {
  AudioClipSlot *slot = find_clip(clip_id);
  if (!slot) return false;

  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (g_voices[i].used && g_voices[i].clip_id == clip_id) {
      release_voice_slot(&g_voices[i]);
    }
  }
  if (slot->audio) {
    MIX_DestroyAudio(slot->audio);
  }
  free(slot->owned_bytes);
  memset(slot, 0, sizeof(*slot));
  return true;
}

static void populate_clip_metadata(
  AudioClipSlot *slot,
  int *out_sample_rate,
  int *out_channels,
  double *out_duration
) {
  SDL_AudioSpec spec;
  memset(&spec, 0, sizeof(spec));
  if (slot->audio && MIX_GetAudioFormat(slot->audio, &spec)) {
    slot->sample_rate = spec.freq > 0 ? spec.freq : g_mixer_sample_rate;
    slot->channels = spec.channels > 0 ? spec.channels : 2;
  } else {
    slot->sample_rate = g_mixer_sample_rate;
    slot->channels = 2;
  }

  Sint64 dur_frames = slot->audio ? MIX_GetAudioDuration(slot->audio) : -1;
  if (dur_frames > 0) {
    slot->total_frames = (size_t)dur_frames;
  } else {
    slot->total_frames = 0;
  }

  if (out_sample_rate) *out_sample_rate = slot->sample_rate;
  if (out_channels) *out_channels = slot->channels;
  if (out_duration) {
    *out_duration = (slot->sample_rate > 0 && slot->total_frames > 0)
      ? ((double)slot->total_frames / (double)slot->sample_rate)
      : 0.0;
  }
}

bool parts_and_patterns_audio_upload_clip(
  uint32_t clip_id,
  const float *samples,
  size_t sample_count,
  int sample_rate,
  int channels
) {
  if (!g_audio_ready || !g_mixer) return false;
  if (!samples || sample_count == 0 || sample_rate <= 0 || channels <= 0 || channels > MAX_AUDIO_CHANNELS) {
    return false;
  }
  if ((sample_count % (size_t)channels) != 0) return false;

  AudioClipSlot *slot = alloc_or_replace_clip_slot(clip_id);
  if (!slot) return false;

  SDL_AudioSpec spec;
  spec.format = SDL_AUDIO_F32;
  spec.channels = channels;
  spec.freq = sample_rate;

  MIX_Audio *audio = MIX_LoadRawAudio(g_mixer, samples, sample_count * sizeof(float), &spec);
  if (!audio) return false;

  slot->used = true;
  slot->clip_id = clip_id;
  slot->audio = audio;
  slot->owned_bytes = NULL;
  slot->sample_rate = sample_rate;
  slot->channels = channels;
  slot->total_frames = sample_count / (size_t)channels;
  slot->is_stream = false;
  return true;
}

bool parts_and_patterns_audio_load_clip_file(
  uint32_t clip_id,
  const char *path,
  bool stream,
  int *out_sample_rate,
  int *out_channels,
  double *out_duration
) {
  if (!g_audio_ready || !g_mixer || !path || !path[0]) return false;

  AudioClipSlot *slot = alloc_or_replace_clip_slot(clip_id);
  if (!slot) return false;

  MIX_Audio *audio = MIX_LoadAudio(g_mixer, path, !stream);
  if (!audio) return false;

  slot->used = true;
  slot->clip_id = clip_id;
  slot->audio = audio;
  slot->owned_bytes = NULL;
  slot->is_stream = stream;
  populate_clip_metadata(slot, out_sample_rate, out_channels, out_duration);
  return true;
}

bool parts_and_patterns_audio_load_clip_bytes(
  uint32_t clip_id,
  const uint8_t *bytes,
  size_t byte_len,
  bool stream,
  int *out_sample_rate,
  int *out_channels,
  double *out_duration
) {
  if (!g_audio_ready || !g_mixer || !bytes || byte_len == 0) return false;

  AudioClipSlot *slot = alloc_or_replace_clip_slot(clip_id);
  if (!slot) return false;

  MIX_Audio *audio = NULL;
  uint8_t *owned = NULL;

  if (stream) {
    owned = (uint8_t *)malloc(byte_len);
    if (!owned) return false;
    memcpy(owned, bytes, byte_len);
    audio = MIX_LoadAudioNoCopy(g_mixer, owned, byte_len, false);
    if (!audio) {
      free(owned);
      return false;
    }
  } else {
    SDL_IOStream *io = SDL_IOFromConstMem(bytes, byte_len);
    if (!io) return false;
    audio = MIX_LoadAudio_IO(g_mixer, io, true, true);
    if (!audio) return false;
  }

  slot->used = true;
  slot->clip_id = clip_id;
  slot->audio = audio;
  slot->owned_bytes = owned;
  slot->is_stream = stream;
  populate_clip_metadata(slot, out_sample_rate, out_channels, out_duration);
  return true;
}

bool parts_and_patterns_audio_decode(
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

  bool temp_init = false;
  if (!g_audio_ready) {
    if (!MIX_Init()) return false;
    temp_init = true;
  }

  SDL_IOStream *io = SDL_IOFromConstMem(bytes, byte_len);
  if (!io) {
    if (temp_init) MIX_Quit();
    return false;
  }

  MIX_AudioDecoder *dec = MIX_CreateAudioDecoder_IO(io, true, 0);
  if (!dec) {
    if (temp_init) MIX_Quit();
    return false;
  }

  SDL_AudioSpec src_spec;
  memset(&src_spec, 0, sizeof(src_spec));
  if (!MIX_GetAudioDecoderFormat(dec, &src_spec) || src_spec.freq <= 0 || src_spec.channels <= 0) {
    src_spec.freq = AUDIO_DEFAULT_SAMPLE_RATE;
    src_spec.channels = 2;
  }

  SDL_AudioSpec out_spec;
  out_spec.format = SDL_AUDIO_F32;
  out_spec.channels = src_spec.channels;
  out_spec.freq = src_spec.freq;

  size_t capacity = (size_t)out_spec.freq * (size_t)out_spec.channels;
  if (capacity < 4096) capacity = 4096;
  float *buf = (float *)malloc(capacity * sizeof(float));
  if (!buf) {
    MIX_DestroyAudioDecoder(dec);
    if (temp_init) MIX_Quit();
    return false;
  }

  size_t total_samples = 0;
  float chunk[4096];
  for (;;) {
    int got_bytes = MIX_DecodeAudio(dec, chunk, (int)sizeof(chunk), &out_spec);
    if (got_bytes < 0) {
      free(buf);
      MIX_DestroyAudioDecoder(dec);
      if (temp_init) MIX_Quit();
      return false;
    }
    if (got_bytes == 0) break;

    size_t got_samples = (size_t)got_bytes / sizeof(float);
    if (total_samples + got_samples > capacity) {
      size_t new_cap = capacity * 2;
      while (new_cap < total_samples + got_samples) new_cap *= 2;
      float *grown = (float *)realloc(buf, new_cap * sizeof(float));
      if (!grown) {
        free(buf);
        MIX_DestroyAudioDecoder(dec);
        if (temp_init) MIX_Quit();
        return false;
      }
      buf = grown;
      capacity = new_cap;
    }

    memcpy(buf + total_samples, chunk, got_samples * sizeof(float));
    total_samples += got_samples;
  }

  MIX_DestroyAudioDecoder(dec);
  if (temp_init) MIX_Quit();

  if (total_samples == 0) {
    free(buf);
    return false;
  }

  *out_samples = buf;
  *out_sample_count = total_samples;
  *out_sample_rate = out_spec.freq;
  *out_channels = out_spec.channels;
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
  return parts_and_patterns_audio_decode(bytes, byte_len, out_samples, out_sample_count, out_sample_rate, out_channels);
}

bool parts_and_patterns_audio_configure_bus(
  const char *name,
  const char *parent_name,
  float volume,
  bool muted
) {
  if (!g_audio_ready || !g_mixer) return false;
  int idx = ensure_bus_index(name);
  if (idx < 0) return false;

  int parent_idx = -1;
  if (idx != 0) {
    if (!parent_name || !parent_name[0] || strcmp(parent_name, "master") == 0) {
      parent_idx = 0;
    } else {
      parent_idx = ensure_bus_index(parent_name);
      if (parent_idx < 0) parent_idx = 0;
    }
    if (parent_idx == idx || bus_has_ancestor(parent_idx, idx)) {
      parent_idx = 0;
    }
  }

  bool needs_reverb_dsp = false;
  if (g_dsp_mutex) SDL_LockMutex(g_dsp_mutex);
  g_buses[idx].parent_index = parent_idx;
  g_buses[idx].volume = clamp_volume(volume);
  g_buses[idx].muted = muted;
  int cur = parent_idx;
  int steps = 0;
  while (cur > 0 && cur < MAX_AUDIO_BUSES && steps < MAX_AUDIO_BUSES) {
    if (g_buses[cur].reverb.enabled) {
      needs_reverb_dsp = true;
      break;
    }
    cur = g_buses[cur].parent_index;
    steps++;
  }
  if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);

  if (needs_reverb_dsp) {
    ensure_reverb_dsp_for_subtree(idx);
  }
  return true;
}

bool parts_and_patterns_audio_set_bus_lowpass(
  const char *name,
  bool enabled,
  float cutoff_hz,
  float resonance
) {
  if (!g_audio_ready || !g_mixer) return false;
  int idx = ensure_bus_index(name);
  if (idx < 0) return false;

  if (g_dsp_mutex) SDL_LockMutex(g_dsp_mutex);
  g_buses[idx].lowpass.enabled = enabled;
  g_buses[idx].lowpass.cutoff_hz = isfinite(cutoff_hz) ? cutoff_hz : 20000.0f;
  g_buses[idx].lowpass.resonance = isfinite(resonance) && resonance > 0.0f ? resonance : 0.70710678f;
  if (!enabled) {
    memset(g_buses[idx].lowpass.ch, 0, sizeof(g_buses[idx].lowpass.ch));
  }
  if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
  return true;
}

bool parts_and_patterns_audio_set_bus_reverb(
  const char *name,
  bool enabled,
  float room_size,
  float damping,
  float wet
) {
  if (!g_audio_ready || !g_mixer) return false;
  int idx = ensure_bus_index(name);
  if (idx < 0) return false;

  if (enabled) {
    ensure_reverb_dsp_for_subtree(idx);
  }

  if (g_dsp_mutex) SDL_LockMutex(g_dsp_mutex);
  g_buses[idx].reverb.enabled = enabled;
  g_buses[idx].reverb.room_size = clamp_unit(room_size);
  g_buses[idx].reverb.damping = clamp_unit(damping);
  g_buses[idx].reverb.wet = clamp_unit(wet);
  if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
  return true;
}

bool parts_and_patterns_audio_play_voice_on_bus(
  uint32_t voice_id,
  uint32_t clip_id,
  const char *bus_name,
  float volume,
  float pitch,
  float pan,
  bool loop
) {
  if (!g_audio_ready || !g_mixer) return false;
  AudioClipSlot *clip = find_clip(clip_id);
  if (!clip || !clip->audio) return false;

  int bus_index = ensure_bus_index(bus_name);
  if (bus_index < 0) bus_index = 0;

  parts_and_patterns_audio_stop_voice(voice_id);
  parts_and_patterns_audio_tick();

  AudioVoiceSlot *slot = NULL;
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (!g_voices[i].used) {
      slot = &g_voices[i];
      break;
    }
  }
  if (!slot) return false;

  MIX_Track *track = MIX_CreateTrack(g_mixer);
  if (!track) return false;

  if (!MIX_SetTrackAudio(track, clip->audio)) {
    MIX_DestroyTrack(track);
    return false;
  }

  if (bus_index > 0 && g_buses[bus_index].group) {
    MIX_SetTrackGroup(track, g_buses[bus_index].group);
  }

  float vol = clamp_volume(volume);
  float pt = clamp_pitch(pitch);
  float pn = clamp_pan(pan);
  MIX_StereoGains stereo = pan_to_stereo_gains(pn);

  MIX_SetTrackGain(track, vol);
  MIX_SetTrackFrequencyRatio(track, pt);
  MIX_SetTrackStereo(track, &stereo);

  memset(slot, 0, sizeof(*slot));
  slot->used = true;
  slot->voice_id = voice_id;
  slot->clip_id = clip_id;
  slot->bus_index = bus_index;
  slot->track = track;
  slot->total_frames = clip->total_frames;
  slot->volume = vol;
  slot->pitch = pt;
  slot->pan = pn;
  slot->loop = loop;
  slot->paused = false;

  MIX_SetTrackCookedCallback(track, audio_track_cooked_cb, slot);

  SDL_PropertiesID props = SDL_CreateProperties();
  if (props) {
    SDL_SetNumberProperty(props, MIX_PROP_PLAY_LOOPS_NUMBER, loop ? -1 : 0);
  }
  bool ok = MIX_PlayTrack(track, props);
  if (props) SDL_DestroyProperties(props);

  if (!ok) {
    release_voice_slot(slot);
    return false;
  }

  if (g_app_paused) {
    MIX_PauseTrack(track);
  }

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
  return parts_and_patterns_audio_play_voice_on_bus(voice_id, clip_id, "master", volume, pitch, pan, loop);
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
  if (!slot || !slot->track) return;

  float vol = clamp_volume(volume);
  float pt = clamp_pitch(pitch);
  float pn = clamp_pan(pan);
  MIX_StereoGains stereo = pan_to_stereo_gains(pn);

  slot->volume = vol;
  slot->pitch = pt;
  slot->pan = pn;

  MIX_SetTrackGain(slot->track, vol);
  MIX_SetTrackFrequencyRatio(slot->track, pt);
  MIX_SetTrackStereo(slot->track, &stereo);
  if (has_loop && slot->loop != loop) {
    slot->loop = loop;
    MIX_SetTrackLoops(slot->track, loop ? -1 : 0);
  }
}

bool parts_and_patterns_audio_set_voice_bus(
  uint32_t voice_id,
  const char *bus_name
) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->track) return false;
  int bus_index = ensure_bus_index(bus_name);
  if (bus_index < 0) bus_index = 0;
  if (slot->bus_index == bus_index) return true;
  slot->bus_index = bus_index;
  return MIX_SetTrackGroup(slot->track, bus_index > 0 ? g_buses[bus_index].group : NULL);
}

void parts_and_patterns_audio_pause_voice(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->track || slot->paused) return;
  slot->paused = true;
  MIX_PauseTrack(slot->track);
}

bool parts_and_patterns_audio_resume_voice(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->track) return false;
  slot->paused = false;
  if (!g_app_paused) {
    return MIX_ResumeTrack(slot->track);
  }
  return true;
}

bool parts_and_patterns_audio_is_voice_playing(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (!slot || !slot->track) return false;
  if (slot->paused || g_app_paused) {
    return MIX_TrackPlaying(slot->track) || MIX_TrackPaused(slot->track);
  }
  if (!MIX_TrackPlaying(slot->track) && !MIX_TrackPaused(slot->track)) {
    release_voice_slot(slot);
    return false;
  }
  return true;
}

void parts_and_patterns_audio_stop_voice(uint32_t voice_id) {
  AudioVoiceSlot *slot = find_voice(voice_id);
  if (slot) {
    release_voice_slot(slot);
  }
}

void parts_and_patterns_audio_set_paused(bool paused) {
  if (!g_audio_ready || !g_mixer) return;
  if (g_app_paused == paused) return;
  g_app_paused = paused;
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    AudioVoiceSlot *slot = &g_voices[i];
    if (!slot->used || !slot->track) continue;
    if (paused) {
      if (!slot->paused) {
        MIX_PauseTrack(slot->track);
      }
    } else {
      if (!slot->paused) {
        MIX_ResumeTrack(slot->track);
      }
    }
  }
}

void parts_and_patterns_audio_tick(void) {
  if (!g_audio_ready || !g_mixer) return;
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    AudioVoiceSlot *slot = &g_voices[i];
    if (!slot->used || !slot->track) continue;
    if (!slot->paused && !g_app_paused && !MIX_TrackPlaying(slot->track) && !MIX_TrackPaused(slot->track)) {
      release_voice_slot(slot);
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
  if (!slot || !slot->track) return false;

  Sint64 pos = MIX_GetTrackPlaybackPosition(slot->track);
  out->active = true;
  out->paused = slot->paused;
  out->loop = slot->loop;
  out->source_exhausted = !MIX_TrackPlaying(slot->track) && !MIX_TrackPaused(slot->track);
  out->clip_id = slot->clip_id;
  out->frame_cursor = pos > 0 ? (size_t)pos : 0;
  out->total_frames = slot->total_frames;
  out->total_frames_rendered = slot->total_frames_rendered;
  out->chunk_renders = slot->chunk_renders;
  out->volume = slot->volume;
  out->pitch = slot->pitch;
  out->pan = slot->pan;
  out->last_peak_l = slot->last_peak_l;
  out->last_peak_r = slot->last_peak_r;
  out->last_rms_l = slot->last_rms_l;
  out->last_rms_r = slot->last_rms_r;
  if (slot->bus_index >= 0 && slot->bus_index < MAX_AUDIO_BUSES && g_buses[slot->bus_index].used) {
    snprintf(out->bus_name, sizeof(out->bus_name), "%s", g_buses[slot->bus_index].name);
  }
  return true;
}

bool parts_and_patterns_audio_get_bus_diagnostics(
  const char *name,
  PartsAndPatternsAudioBusDiagnostics *out
) {
  if (!out) return false;
  memset(out, 0, sizeof(*out));
  int idx = find_bus_index(name);
  if (idx < 0) return false;

  if (g_dsp_mutex) SDL_LockMutex(g_dsp_mutex);
  const AudioBusSlot *b = &g_buses[idx];
  out->exists = true;
  out->muted = b->muted;
  out->lowpass_enabled = b->lowpass.enabled;
  out->reverb_enabled = b->reverb.enabled;
  out->volume = b->volume;
  out->effective_gain = compute_bus_chain_gain_locked(idx, true);
  out->lowpass_cutoff_hz = b->lowpass.cutoff_hz;
  out->lowpass_resonance = b->lowpass.resonance;
  out->reverb_room_size = b->reverb.room_size;
  out->reverb_damping = b->reverb.damping;
  out->reverb_wet = b->reverb.wet;
  out->last_peak_l = b->last_peak_l;
  out->last_peak_r = b->last_peak_r;
  out->last_rms_l = b->last_rms_l;
  out->last_rms_r = b->last_rms_r;
  snprintf(out->name, sizeof(out->name), "%s", b->name);
  if (b->parent_index >= 0 && b->parent_index < MAX_AUDIO_BUSES && g_buses[b->parent_index].used) {
    snprintf(out->parent_name, sizeof(out->parent_name), "%s", g_buses[b->parent_index].name);
  }
  if (g_dsp_mutex) SDL_UnlockMutex(g_dsp_mutex);
  return true;
}

int parts_and_patterns_audio_get_active_voice_count(void) {
  int count = 0;
  for (int i = 0; i < MAX_AUDIO_VOICES; i++) {
    if (g_voices[i].used) count++;
  }
  return count;
}
