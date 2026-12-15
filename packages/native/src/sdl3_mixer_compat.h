#ifndef PP_SDL3_MIXER_COMPAT_H
#define PP_SDL3_MIXER_COMPAT_H

/* Compatibility shims for building SDL3_mixer 3.2.x against pinned SDL3 3.2.30. */
#ifndef SDL_ALIGNED
#  if defined(_MSC_VER)
#    define SDL_ALIGNED(x) __declspec(align(x))
#  elif defined(__GNUC__) || defined(__clang__)
#    define SDL_ALIGNED(x) __attribute__((aligned(x)))
#  else
#    define SDL_ALIGNED(x)
#  endif
#endif

#ifndef SDL_PROP_AUDIOSTREAM_AUTO_CLEANUP_BOOLEAN
#  define SDL_PROP_AUDIOSTREAM_AUTO_CLEANUP_BOOLEAN "SDL.audiostream.auto_cleanup"
#endif

#ifndef SDL_PutAudioStreamDataNoCopy
#  define SDL_PutAudioStreamDataNoCopy(stream, buf, len, callback, userdata) \
     ((void)(callback), (void)(userdata), SDL_PutAudioStreamData((stream), (buf), (len)))
#endif

#ifndef SDL_PutAudioStreamPlanarData
struct SDL_AudioStream;
extern _Bool pp_sdl_put_audio_stream_planar_data(
  struct SDL_AudioStream *stream,
  const void * const *channel_buffers,
  int num_channels,
  int num_samples
);
#  define SDL_PutAudioStreamPlanarData(stream, bufs, ch, samples) \
     pp_sdl_put_audio_stream_planar_data((stream), (bufs), (ch), (samples))
#endif

#endif
