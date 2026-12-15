#include "sandbox_fs.h"
#include "parts_and_patterns_audio.h"
#include "parts_and_patterns_font.h"
#include "parts_and_patterns_gltf.h"
#include "parts_and_patterns_plugin_loader.h"
#include "parts_and_patterns_worker_io.h"
#include <SDL3/SDL.h>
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

static int test_audio(void) {
  const float samples[] = {0.2f, 0.3f};
  CHECK(parts_and_patterns_audio_init());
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
