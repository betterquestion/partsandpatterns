#include <SDL3/SDL.h>
#include <stdlib.h>

bool pp_sdl_put_audio_stream_planar_data(
  SDL_AudioStream *stream,
  const void * const *channel_buffers,
  int num_channels,
  int num_samples
) {
  if (!stream || !channel_buffers || num_channels <= 0 || num_samples <= 0) {
    return false;
  }
  SDL_AudioSpec src_spec;
  if (!SDL_GetAudioStreamFormat(stream, &src_spec, NULL)) {
    return false;
  }
  int sample_bytes = SDL_AUDIO_BYTESIZE(src_spec.format);
  if (sample_bytes <= 0) return false;

  size_t total_bytes = (size_t)num_samples * (size_t)num_channels * (size_t)sample_bytes;
  uint8_t stack_buf[4096];
  uint8_t *interleaved = total_bytes <= sizeof(stack_buf) ? stack_buf : (uint8_t *)malloc(total_bytes);
  if (!interleaved) return false;

  if (sample_bytes == 4) {
    uint32_t *dst = (uint32_t *)interleaved;
    for (int f = 0; f < num_samples; f++) {
      for (int c = 0; c < num_channels; c++) {
        const uint32_t *src = (const uint32_t *)channel_buffers[c];
        dst[f * num_channels + c] = src ? src[f] : 0u;
      }
    }
  } else {
    for (int f = 0; f < num_samples; f++) {
      for (int c = 0; c < num_channels; c++) {
        const uint8_t *src = (const uint8_t *)channel_buffers[c];
        uint8_t *dst = interleaved + ((size_t)(f * num_channels + c) * (size_t)sample_bytes);
        if (src) {
          SDL_memcpy(dst, src + ((size_t)f * (size_t)sample_bytes), (size_t)sample_bytes);
        } else {
          SDL_memset(dst, 0, (size_t)sample_bytes);
        }
      }
    }
  }

  bool ok = SDL_PutAudioStreamData(stream, interleaved, (int)total_bytes);
  if (interleaved != stack_buf) {
    free(interleaved);
  }
  return ok;
}
