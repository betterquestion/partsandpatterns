#include "host_internal.h"

HostState g_host = {
  .asset_root = ".",
  .save_root = ".partsandpatterns-save",
  .reload_bundle = "",
  .asset_signal = "",
  .window = NULL,
  .cursor_mode = PARTS_AND_PATTERNS_CURSOR_VISIBLE,
  .quit_requested = false,
  .next_req_id = 1
};

static void print_usage(void) {
  char sdl_ver[32];
  format_sdl_version(sdl_ver, sizeof(sdl_ver));
  printf("partsandpatterns-host %s (ABI v%d, quickjs-ng, SDL %s)\n", PARTS_AND_PATTERNS_HOST_VERSION, PARTS_AND_PATTERNS_ABI_VERSION, sdl_ver);
  printf("Usage: partsandpatterns-host [--version | --abi-version | --info | --eval <code> | --run <file> | --app <file>]\n");
  printf("Options: [--assets <dir>] [--save-dir <dir>] [--plugin <lib>] [--c-module <lib>] [--frames <n>] [--screenshot <path>] [--width <w>] [--height <h>] [--title <t>] [--no-vsync] [--max-fps <n>] [--count-allocations]\n");
}

int main(int argc, char **argv) {
  int result = run_exported_game(argc, argv);
  if (result >= 0) return result;
  const char *eval_code = NULL;
  const char *run_path = NULL;
  const char *app_path = NULL;
  const char *title = "partsandpatterns";
  int width = 1280;
  int height = 720;
  int max_frames = 0;
  bool vsync = true;
  int max_fps = 0;

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--version") == 0) {
      printf("%s\n", PARTS_AND_PATTERNS_HOST_VERSION);
      return 0;
    }
    if (strcmp(argv[i], "--abi-version") == 0) {
      printf("%d\n", PARTS_AND_PATTERNS_ABI_VERSION);
      return 0;
    }
    if (strcmp(argv[i], "--info") == 0) {
      char sdl_ver[32];
      format_sdl_version(sdl_ver, sizeof(sdl_ver));
      printf(
        "{\"version\":\"%s\",\"abiVersion\":%d,\"jsRuntime\":\"quickjs-ng\",\"sdlVersion\":\"%s\",\"hasCurl\":%s}\n",
        PARTS_AND_PATTERNS_HOST_VERSION,
        PARTS_AND_PATTERNS_ABI_VERSION,
        sdl_ver,
        worker_io_has_http() ? "true" : "false"
      );
      return 0;
    }
    if (strcmp(argv[i], "--assets") == 0 && i + 1 < argc) {
      if (!argv[i + 1][0] || strlen(argv[i + 1]) >= sizeof(g_host.asset_root)) {
        fprintf(stderr, "Invalid sandbox root length\n");
        return 1;
      }
      snprintf(g_host.asset_root, sizeof(g_host.asset_root), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--save-dir") == 0 && i + 1 < argc) {
      if (!argv[i + 1][0] || strlen(argv[i + 1]) >= sizeof(g_host.save_root)) {
        fprintf(stderr, "Invalid sandbox root length\n");
        return 1;
      }
      snprintf(g_host.save_root, sizeof(g_host.save_root), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--reload-bundle") == 0 && i + 1 < argc) {
      snprintf(g_host.reload_bundle, sizeof(g_host.reload_bundle), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--asset-signal") == 0 && i + 1 < argc) {
      snprintf(g_host.asset_signal, sizeof(g_host.asset_signal), "%s", argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--plugin") == 0 && i + 1 < argc) {
      if (!parts_and_patterns_plugins_load_ex(argv[++i], false)) {
        parts_and_patterns_c_modules_unload_all();
        parts_and_patterns_plugins_unload_all();
        return 1;
      }
      continue;
    }
    if (strcmp(argv[i], "--optional-plugin") == 0 && i + 1 < argc) {
      if (!parts_and_patterns_plugins_load_ex(argv[++i], true)) {
        parts_and_patterns_c_modules_unload_all();
        parts_and_patterns_plugins_unload_all();
        return 1;
      }
      continue;
    }
    if (strcmp(argv[i], "--c-module") == 0 && i + 1 < argc) {
      if (!parts_and_patterns_c_modules_load(argv[++i])) {
        parts_and_patterns_c_modules_unload_all();
        parts_and_patterns_plugins_unload_all();
        return 1;
      }
      continue;
    }
    if (strcmp(argv[i], "--screenshot") == 0 && i + 1 < argc) {
      g_host.screenshot_path = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--frames") == 0 && i + 1 < argc) {
      max_frames = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--no-vsync") == 0) {
      vsync = false;
      continue;
    }
    if (strcmp(argv[i], "--count-allocations") == 0) {
      g_host.count_allocations = true;
      continue;
    }
    if (strcmp(argv[i], "--max-fps") == 0 && i + 1 < argc) {
      max_fps = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--width") == 0 && i + 1 < argc) {
      width = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--height") == 0 && i + 1 < argc) {
      height = atoi(argv[++i]);
      continue;
    }
    if (strcmp(argv[i], "--title") == 0 && i + 1 < argc) {
      title = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--eval") == 0 && i + 1 < argc) {
      eval_code = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--run") == 0 && i + 1 < argc) {
      run_path = argv[++i];
      continue;
    }
    if (strcmp(argv[i], "--app") == 0 && i + 1 < argc) {
      app_path = argv[++i];
      continue;
    }
  }

  int rc = 0;
  if (eval_code) {
    rc = run_script_mode(eval_code, strlen(eval_code), "<eval>");
  } else if (run_path) {
    size_t len = 0;
    uint8_t *code = read_file_all(run_path, &len);
    if (!code) {
      fprintf(stderr, "Failed to read script: %s\n", run_path);
      rc = 1;
    } else {
      rc = run_script_mode((const char *)code, len, run_path);
      free(code);
    }
  } else if (app_path) {
    size_t len = 0;
    uint8_t *code = read_file_all(app_path, &len);
    if (!code) {
      fprintf(stderr, "Failed to read app script: %s\n", app_path);
      rc = 1;
    } else {
      rc = run_sdl_app_mode((const char *)code, len, app_path, width, height, title, max_frames, vsync, max_fps);
      free(code);
    }
  } else {
    print_usage();
  }

  parts_and_patterns_c_modules_unload_all();
  parts_and_patterns_plugins_unload_all();
  return rc;
}
