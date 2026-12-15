#include "sandbox_fs.h"
#include "parts_and_patterns_audio.h"
#include "parts_and_patterns_font.h"
#include "parts_and_patterns_gltf.h"
#include "parts_and_patterns_plugin_loader.h"
#include "parts_and_patterns_worker_io.h"
#include <SDL3/SDL.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// Keep checks active in release builds too.
#define CHECK(expr) do { if (!(expr)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #expr); return 1; } } while (0)

static int test_sandbox(void) {
  char path[128];
  const char *invalid[] = { "", "dir/", "dir/.", "/root", "../file", "a/../b", "a\\..\\b", "C:file", "\\\\server" };
  for (size_t i = 0; i < SDL_arraysize(invalid); i++) {
    CHECK(!sandbox_relative_path(invalid[i], strlen(invalid[i]), path, sizeof(path)));
  }
  CHECK(!sandbox_relative_path("a\0b", 3, path, sizeof(path)));
  CHECK(!sandbox_relative_path("abc", 3, path, 3));
  const char *name = "./a//sprite..2.png";
  CHECK(sandbox_relative_path(name, strlen(name), path, sizeof(path)));
  CHECK(!strcmp(path, "a/sprite..2.png"));
  return 0;
}

static int test_worker(void) {
  CHECK(worker_io_init());
  CHECK(worker_io_enqueue_fs_read(23, ".", "CMakeCache.txt"));
  CHECK(worker_io_enqueue_fs_read(24, ".", "../invalid"));
  for (unsigned id = 23; id <= 24; id++) {
    WorkerCompletion c;
    uint64_t deadline = SDL_GetTicks() + 5000;
    while (!worker_io_pop_fs_completion(&c)) {
      CHECK(SDL_GetTicks() < deadline);
      SDL_Delay(1);
    }
    CHECK(c.kind == WORKER_TASK_FS_READ && c.request_id == id);
    CHECK(id == 23 ? c.ok && c.data_len > 0 : !c.ok && !c.data);
    worker_completion_free(&c);
  }
  worker_io_shutdown();
  CHECK(!worker_io_enqueue_fs_read(25, ".", "CMakeCache.txt"));
  return 0;
}

static int test_gltf(void) {
  PartsAndPatternsParsedMesh mesh = {0};
  char error[256] = {0};
  const uint8_t empty[] = "{\"asset\":{\"version\":\"2.0\"}}";
  CHECK(!parts_and_patterns_gltf_parse_mesh(empty, sizeof(empty) - 1, 0, &mesh, error, sizeof(error)));
  CHECK(error[0] && !mesh.positions);
  parts_and_patterns_parsed_mesh_free(&mesh);
  return 0;
}

static float compute_rms_ch(const float *stereo, size_t frames, int ch) {
  double sum = 0.0;
  for (size_t i = 0; i < frames; i++) {
    float s = stereo[i * 2 + (size_t)ch];
    sum += (double)s * (double)s;
  }
  return (float)sqrt(sum / (double)frames);
}

static int test_audio(void) {
  const float samples[] = {0.2f, 0.3f};
  CHECK(parts_and_patterns_audio_init());
  char decoders[256] = {0};
  CHECK(parts_and_patterns_audio_get_decoders(decoders, sizeof(decoders)) >= 4);
  CHECK(strstr(decoders, "WAV") != NULL);
  CHECK(strstr(decoders, "OGG") != NULL || strstr(decoders, "VORBIS") != NULL);
  CHECK(strstr(decoders, "MP3") != NULL);
  CHECK(strstr(decoders, "FLAC") != NULL);

  CHECK(!parts_and_patterns_audio_upload_clip(8, samples, 2, 0, 1));
  CHECK(parts_and_patterns_audio_upload_clip(8, samples, 2, 48000, 1));
  CHECK(parts_and_patterns_audio_play_voice(7, 8, 1, 1, 0, true));
  CHECK(parts_and_patterns_audio_is_voice_playing(7));
  parts_and_patterns_audio_pause_voice(7);
  CHECK(parts_and_patterns_audio_play_voice(9, 8, 1, 1, 0, true));
  CHECK(parts_and_patterns_audio_free_clip(8));
  CHECK(!parts_and_patterns_audio_free_clip(8));
  CHECK(!parts_and_patterns_audio_is_voice_playing(9));
  CHECK(!parts_and_patterns_audio_play_voice(7, 8, 1, 1, 0, true));
  CHECK(!parts_and_patterns_audio_is_voice_playing(7));
  parts_and_patterns_audio_shutdown();

  // Offline deterministic DSP, hierarchy, and live pan verification
  CHECK(parts_and_patterns_audio_init_offline(48000));

  float tone_6k[4800];
  for (int i = 0; i < 4800; i++) {
    tone_6k[i] = 0.5f * sinf(2.0f * 3.14159265f * 6000.0f * (float)i / 48000.0f);
  }
  CHECK(parts_and_patterns_audio_upload_clip(10, tone_6k, 4800, 48000, 1));

  CHECK(parts_and_patterns_audio_configure_bus("sfx", "master", 1.0f, false));
  CHECK(parts_and_patterns_audio_configure_bus("weapons", "sfx", 0.5f, false));
  CHECK(parts_and_patterns_audio_play_voice_on_bus(1, 10, "weapons", 1.0f, 1.0f, 0.0f, true));

  float out_buf[2048 * 2];
  CHECK(parts_and_patterns_audio_generate_offline(out_buf, 2048) == 2048);
  float rms_dry = compute_rms_ch(out_buf, 2048, 0);
  CHECK(rms_dry > 0.1f);

  // Parent bus mute silences child bus
  CHECK(parts_and_patterns_audio_configure_bus("sfx", "master", 1.0f, true));
  CHECK(parts_and_patterns_audio_generate_offline(out_buf, 2048) == 2048);
  CHECK(compute_rms_ch(out_buf, 2048, 0) < 1e-5f);

  // Unmute parent and enable low-pass filter on parent -> attenuates 6 kHz tone on child bus
  CHECK(parts_and_patterns_audio_configure_bus("sfx", "master", 1.0f, false));
  CHECK(parts_and_patterns_audio_set_bus_lowpass("sfx", true, 500.0f, 0.707f));
  CHECK(parts_and_patterns_audio_generate_offline(out_buf, 2048) == 2048);
  float rms_lp = compute_rms_ch(out_buf, 2048, 0);
  CHECK(rms_lp < rms_dry * 0.25f);
  CHECK(parts_and_patterns_audio_set_bus_lowpass("sfx", false, 20000.0f, 0.707f));

  // Live stereo panning
  parts_and_patterns_audio_update_voice(1, 1.0f, 1.0f, 1.0f, false, true);
  CHECK(parts_and_patterns_audio_generate_offline(out_buf, 2048) == 2048);
  CHECK(compute_rms_ch(out_buf, 2048, 1) > compute_rms_ch(out_buf, 2048, 0) * 10.0f);
  parts_and_patterns_audio_stop_voice(1);

  // Reverb tail continues into the silent portion after a short burst
  float burst[4096];
  memset(burst, 0, sizeof(burst));
  for (int i = 0; i < 512; i++) {
    burst[i] = 0.8f * sinf(2.0f * 3.14159265f * 440.0f * (float)i / 48000.0f);
  }
  CHECK(parts_and_patterns_audio_upload_clip(11, burst, 4096, 48000, 1));
  CHECK(parts_and_patterns_audio_configure_bus("cave", "master", 1.0f, false));
  CHECK(parts_and_patterns_audio_set_bus_reverb("cave", true, 0.85f, 0.25f, 0.7f));
  CHECK(parts_and_patterns_audio_play_voice_on_bus(2, 11, "cave", 1.0f, 1.0f, 0.0f, false));
  CHECK(parts_and_patterns_audio_generate_offline(out_buf, 2048) == 2048);
  // Second half (frames 2048..4095) has zero dry signal; reverb tail must produce audible energy
  CHECK(parts_and_patterns_audio_generate_offline(out_buf, 2048) == 2048);
  CHECK(compute_rms_ch(out_buf, 2048, 0) > 1e-3f);

  PartsAndPatternsAudioBusDiagnostics bus_diag;
  CHECK(parts_and_patterns_audio_get_bus_diagnostics("cave", &bus_diag));
  CHECK(bus_diag.reverb_enabled && bus_diag.reverb_wet > 0.6f);

  parts_and_patterns_audio_shutdown();
  SDL_Quit();
  return 0;
}

static int test_font(void) {
  CHECK(parts_and_patterns_font_init());
  CHECK(parts_and_patterns_font_is_available());
  CHECK(parts_and_patterns_font_has_harfbuzz());

  // Invalid inputs must fail cleanly without leaking.
  PartsAndPatternsFontInfo info;
  char err[256] = {0};
  const uint8_t garbage[] = { 0x00, 0x01, 0x02, 0x03, 0x04 };
  CHECK(!parts_and_patterns_font_load(0, garbage, sizeof(garbage), &info, err, sizeof(err)));
  CHECK(!parts_and_patterns_font_load(1, garbage, sizeof(garbage), &info, err, sizeof(err)));
  CHECK(err[0] != '\0');
  CHECK(!parts_and_patterns_font_free(1));

  PartsAndPatternsFontMetrics metrics;
  CHECK(!parts_and_patterns_font_get_metrics(1, 16.0f, 1.0f, PP_FONT_STYLE_NORMAL, &metrics));

  PartsAndPatternsTextMeasure measure;
  CHECK(!parts_and_patterns_font_measure_text(1, "Hello", 16.0f, 1.0f, PP_FONT_STYLE_NORMAL, 0.0f, &measure));

  // Empty string renders cleanly as empty raster even before font load.
  PartsAndPatternsTextRaster raster;
  CHECK(parts_and_patterns_font_render_text(1, "", 16.0f, 1.0f, PP_FONT_STYLE_NORMAL, PP_TEXT_ALIGN_LEFT, 0.0f, &raster, err, sizeof(err)));
  CHECK(raster.width == 0 && raster.height == 0 && raster.pixels == NULL);
  parts_and_patterns_text_raster_free(&raster);

  parts_and_patterns_font_shutdown();
  return 0;
}

static int test_plugins(void) {
  size_t written = 10;
  CHECK(!parts_and_patterns_plugins_load("./nonexistent-host-test-plugin"));
  CHECK(parts_and_patterns_plugins_loaded_count() == 0);
  CHECK(parts_and_patterns_plugins_invoke_addon("missing", 0, NULL, 0, NULL, 0, &written) == -404);
  CHECK(written == 0);
  parts_and_patterns_plugins_unload_all();
  return 0;
}

int main(int argc, char **argv) {
  CHECK(argc == 2);
  if (!strcmp(argv[1], "sandbox")) return test_sandbox();
  if (!strcmp(argv[1], "worker")) return test_worker();
  if (!strcmp(argv[1], "gltf")) return test_gltf();
  if (!strcmp(argv[1], "audio")) return test_audio();
  if (!strcmp(argv[1], "font")) return test_font();
  if (!strcmp(argv[1], "plugins")) return test_plugins();
  return 1;
}
