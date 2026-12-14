cmake_minimum_required(VERSION 3.22)
project(parts_and_patterns_host VERSION 0.2.0 LANGUAGES C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# SDL_image initializes this cache option. Set its default before creating any targets
# so that a second configure does not change compile flags for SDL and QuickJS.
get_property(PARTS_AND_PATTERNS_SUPPORTS_SHARED_LIBS GLOBAL PROPERTY TARGET_SUPPORTS_SHARED_LIBS)
option(CMAKE_POSITION_INDEPENDENT_CODE "Build static libraries with -fPIC" ${PARTS_AND_PATTERNS_SUPPORTS_SHARED_LIBS})

include(FetchContent)
if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

# --- quickjs-ng (pinned v0.9.0) ---
set(QJS_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(QJS_ENABLE_ASAN OFF CACHE BOOL "" FORCE)
set(QJS_ENABLE_UBSAN OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  quickjs_ng
  URL https://github.com/quickjs-ng/quickjs/archive/670492dd342dace0bb7bd6fbfbde8f0bc5651224.tar.gz
  URL_HASH SHA256=4c875fae3c1df5764d135898c2d4bef4501a34d018cfac466c46bd61fa888def
)
FetchContent_MakeAvailable(quickjs_ng)

if(NOT MSVC)
  target_compile_options(qjs PRIVATE -Wno-error=discarded-qualifiers)
endif()

# --- SDL3 (pinned release-3.2.30) ---
set(SDL_SHARED OFF CACHE BOOL "" FORCE)
set(SDL_STATIC ON CACHE BOOL "" FORCE)
set(SDL_TEST_LIBRARY OFF CACHE BOOL "" FORCE)
set(SDL_TESTS OFF CACHE BOOL "" FORCE)
set(SDL_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SDL_DISABLE_INSTALL ON CACHE BOOL "" FORCE)

FetchContent_Declare(
  SDL3
  URL https://github.com/libsdl-org/SDL/archive/f5e5f6588921eed3d7d048ce43d9eb1ff0da0ffc.tar.gz
  URL_HASH SHA256=7f80bce51b7179bab472e75b90ce8ac06b162b3da8e19feadecee5acea07dbfb
)
# SDL normally obtains its revision from Git. Keep the version label for the pinned archive.
set(SDL_REVISION "" CACHE STRING "Custom SDL revision")
if(NOT SDL_REVISION AND NOT FETCHCONTENT_SOURCE_DIR_SDL3)
  set(SDL_REVISION "SDL-3.2.30-release-3.2.30")
endif()
FetchContent_MakeAvailable(SDL3)

# --- SDL3_image (pinned release-3.2.6, built-in STB PNG/JPG/BMP/TGA decoders) ---
set(SDLIMAGE_SHARED OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_STATIC ON CACHE BOOL "" FORCE)
set(SDLIMAGE_SAMPLES OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_TESTS OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_INSTALL OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_VENDORED OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_AVIF OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_JXL OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_TIF OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_WEBP OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_BACKEND_STB ON CACHE BOOL "" FORCE)
set(SDLIMAGE_BACKEND_IMAGEIO OFF CACHE BOOL "" FORCE)
set(SDLIMAGE_BACKEND_WIC OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  SDL3_image
  # The archive omits external codec submodules, which this configuration does not build.
  URL https://github.com/libsdl-org/SDL_image/archive/d78dd65454f442bfdbc373201165f1ef579484ab.tar.gz
  URL_HASH SHA256=53b6d5875b5b54e663ce61eece2804ec98e15e298e42813fa1e345c6d8abdbf7
)
FetchContent_MakeAvailable(SDL3_image)

# --- cgltf (pinned v1.9, header-only glTF 2.0 / GLB parser) ---
FetchContent_Declare(
  cgltf
  URL https://github.com/jkuhlmann/cgltf/archive/9306d4479d7f975843bd57350a434344c16df28e.tar.gz
  URL_HASH SHA256=2013fc5ac3403879d22cb61525b6f8e4712616b1ab588af761b56995c1a52964
)
FetchContent_MakeAvailable(cgltf)

# --- Optional libcurl for native HTTP ---
find_package(CURL QUIET)

add_executable(partsandpatterns-host
  src/main.c
  src/sandbox_fs.c
  src/js_buffers.c
  src/js_bindings_fs.c
  src/js_bindings_http.c
  src/js_bindings_gpu.c
  src/js_bindings_image.c
  src/js_bindings_gltf.c
  src/js_bindings_audio.c
  src/js_bindings_addons.c
  src/js_bindings_window.c
  src/js_host.c
  src/event_loop.c
  src/audio_mixer.c
  src/gpu_renderer.c
  src/gltf_loader.c
  src/plugin_loader.c
  src/worker_io.c
)

target_include_directories(partsandpatterns-host
  PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/generated
    ${cgltf_SOURCE_DIR}
)

target_link_libraries(partsandpatterns-host
  PRIVATE
    qjs
    SDL3::SDL3-static
    SDL3_image::SDL3_image-static
)

if(CURL_FOUND)
  target_compile_definitions(partsandpatterns-host PRIVATE PARTS_AND_PATTERNS_HAS_CURL=1)
  target_link_libraries(partsandpatterns-host PRIVATE CURL::libcurl)
else()
  target_compile_definitions(partsandpatterns-host PRIVATE PARTS_AND_PATTERNS_HAS_CURL=0)
endif()

if(MSVC)
  target_compile_options(partsandpatterns-host PRIVATE /W4)
else()
  target_compile_options(partsandpatterns-host PRIVATE -Wall -Wextra -Wpedantic)
endif()
