#include "sdl_ts_host.h"

#include <stdio.h>
#include <string.h>

static void print_usage(void) {
  printf("sdl-ts-host %s (ABI v%d)\n", SDL_TS_HOST_VERSION, SDL_TS_ABI_VERSION);
  printf("Usage: sdl-ts-host [--version | --abi-version | --info]\n");
}

int main(int argc, char **argv) {
  if (argc >= 2) {
    if (strcmp(argv[1], "--version") == 0) {
      printf("%s\n", SDL_TS_HOST_VERSION);
      return 0;
    }
    if (strcmp(argv[1], "--abi-version") == 0) {
      printf("%d\n", SDL_TS_ABI_VERSION);
      return 0;
    }
    if (strcmp(argv[1], "--info") == 0) {
      printf("{\"version\":\"%s\",\"abiVersion\":%d}\n", SDL_TS_HOST_VERSION, SDL_TS_ABI_VERSION);
      return 0;
    }
  }

  print_usage();
  return 0;
}
