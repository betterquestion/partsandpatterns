cmake_minimum_required(VERSION 3.22)
project(parts_and_patterns_host VERSION 0.2.0 LANGUAGES C CXX)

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

if(CMAKE_C_COMPILER_ID STREQUAL "GNU")
  target_compile_options(qjs PRIVATE -Wno-error=discarded-qualifiers)
elseif(CMAKE_C_COMPILER_ID MATCHES "Clang")
  target_compile_options(qjs PRIVATE -Wno-error=incompatible-pointer-types-discards-qualifiers)
endif()

# --- SDL3 (pinned release-3.4.22) ---
set(SDL_SHARED OFF CACHE BOOL "" FORCE)
set(SDL_STATIC ON CACHE BOOL "" FORCE)
set(SDL_TEST_LIBRARY OFF CACHE BOOL "" FORCE)
set(SDL_TESTS OFF CACHE BOOL "" FORCE)
set(SDL_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SDL_DISABLE_INSTALL ON CACHE BOOL "" FORCE)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  # SDL 3.4 treats missing optional X11 headers as configuration errors.
  find_path(PP_XSS_INCLUDE X11/extensions/scrnsaver.h)
  if(NOT PP_XSS_INCLUDE)
    set(SDL_X11_XSCRNSAVER OFF CACHE BOOL "X11 screensaver support")
  endif()
endif()

FetchContent_Declare(
  SDL3
  URL https://github.com/libsdl-org/SDL/releases/download/release-3.4.22/SDL3-3.4.22.tar.gz
  URL_HASH SHA256=60311d7eb782ba4db8dcf29c01c25e04071973a464a31dd96016dcdbe3ec9427
)
# SDL normally obtains its revision from Git. Keep the version label for the pinned archive.
set(SDL_REVISION "" CACHE STRING "Custom SDL revision")
if(NOT SDL_REVISION AND NOT FETCHCONTENT_SOURCE_DIR_SDL3)
  set(SDL_REVISION "SDL-3.4.22-release-3.4.22")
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

# --- SDL3_ttf (pinned release-3.2.2 with vendored FreeType 2.13.2 + HarfBuzz 8.5.0) ---
set(SDLTTF_SHARED OFF CACHE BOOL "" FORCE)
set(SDLTTF_STATIC ON CACHE BOOL "" FORCE)
set(SDLTTF_SAMPLES OFF CACHE BOOL "" FORCE)
set(SDLTTF_TESTS OFF CACHE BOOL "" FORCE)
set(SDLTTF_INSTALL OFF CACHE BOOL "" FORCE)
set(SDLTTF_VENDORED ON CACHE BOOL "" FORCE)
set(SDLTTF_HARFBUZZ ON CACHE BOOL "" FORCE)
set(SDLTTF_PLUTOSVG OFF CACHE BOOL "" FORCE)

set(PP_SDLTTF_DIR "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_ttf-src")
set(PP_SDLTTF_ARCHIVE "${CMAKE_CURRENT_BINARY_DIR}/_deps/SDL3_ttf-3.2.2.tar.gz")
if(NOT EXISTS "${PP_SDLTTF_DIR}/CMakeLists.txt")
  file(DOWNLOAD
    "https://github.com/libsdl-org/SDL_ttf/releases/download/release-3.2.2/SDL3_ttf-3.2.2.tar.gz"
    "${PP_SDLTTF_ARCHIVE}"
    EXPECTED_HASH SHA256=63547d58d0185c833213885b635a2c0548201cc8f301e6587c0be1a67e1e045d
    SHOW_PROGRESS
  )
  file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_ttf-extract")
  file(ARCHIVE_EXTRACT INPUT "${PP_SDLTTF_ARCHIVE}" DESTINATION "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_ttf-extract")
  file(RENAME "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_ttf-extract/SDL3_ttf-3.2.2" "${PP_SDLTTF_DIR}")
  file(REMOVE_RECURSE "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_ttf-extract")
endif()

set(PP_FREETYPE_ARCHIVE "${CMAKE_CURRENT_BINARY_DIR}/_deps/freetype-VER-2-13-2-SDL.tar.gz")
if(NOT EXISTS "${PP_SDLTTF_DIR}/external/freetype/CMakeLists.txt")
  file(DOWNLOAD
    "https://github.com/libsdl-org/freetype/archive/9973564cfa63763a3e4ac67c09147899539b1e07.tar.gz"
    "${PP_FREETYPE_ARCHIVE}"
    EXPECTED_HASH SHA256=026a05a49d114a1235d2926f4c03a9330e4b1a6efe7c217ec9607904c32907d4
    SHOW_PROGRESS
  )
  file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/_deps/freetype-extract")
  file(ARCHIVE_EXTRACT INPUT "${PP_FREETYPE_ARCHIVE}" DESTINATION "${CMAKE_CURRENT_BINARY_DIR}/_deps/freetype-extract")
  file(REMOVE_RECURSE "${PP_SDLTTF_DIR}/external/freetype")
  file(RENAME "${CMAKE_CURRENT_BINARY_DIR}/_deps/freetype-extract/freetype-9973564cfa63763a3e4ac67c09147899539b1e07" "${PP_SDLTTF_DIR}/external/freetype")
  file(REMOVE_RECURSE "${CMAKE_CURRENT_BINARY_DIR}/_deps/freetype-extract")
endif()

set(PP_HARFBUZZ_ARCHIVE "${CMAKE_CURRENT_BINARY_DIR}/_deps/harfbuzz-8.5.0-SDL.tar.gz")
if(NOT EXISTS "${PP_SDLTTF_DIR}/external/harfbuzz/CMakeLists.txt")
  file(DOWNLOAD
    "https://github.com/libsdl-org/harfbuzz/archive/950d232cdcd29e2e83a2099307e5624a8f1aa937.tar.gz"
    "${PP_HARFBUZZ_ARCHIVE}"
    EXPECTED_HASH SHA256=5f0ede6dbc368f7f2490419b51d7953d341508e06687dff2dc16ed23a1cc6ff2
    SHOW_PROGRESS
  )
  file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/_deps/harfbuzz-extract")
  file(ARCHIVE_EXTRACT INPUT "${PP_HARFBUZZ_ARCHIVE}" DESTINATION "${CMAKE_CURRENT_BINARY_DIR}/_deps/harfbuzz-extract")
  file(REMOVE_RECURSE "${PP_SDLTTF_DIR}/external/harfbuzz")
  file(RENAME "${CMAKE_CURRENT_BINARY_DIR}/_deps/harfbuzz-extract/harfbuzz-950d232cdcd29e2e83a2099307e5624a8f1aa937" "${PP_SDLTTF_DIR}/external/harfbuzz")
  file(REMOVE_RECURSE "${CMAKE_CURRENT_BINARY_DIR}/_deps/harfbuzz-extract")
endif()

add_subdirectory("${PP_SDLTTF_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_ttf-build" EXCLUDE_FROM_ALL)

# --- SDL3_mixer (pinned release-3.2.6, built-in WAV/AIFF/OGG(stb_vorbis)/MP3(dr_mp3)/FLAC(dr_flac)) ---
set(SDLMIXER_SHARED OFF CACHE BOOL "" FORCE)
set(SDLMIXER_STATIC ON CACHE BOOL "" FORCE)
set(SDLMIXER_TESTS OFF CACHE BOOL "" FORCE)
set(SDLMIXER_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SDLMIXER_INSTALL OFF CACHE BOOL "" FORCE)
set(SDLMIXER_VENDORED OFF CACHE BOOL "" FORCE)
set(SDLMIXER_DEPS_SHARED OFF CACHE BOOL "" FORCE)
set(SDLMIXER_WAVE ON CACHE BOOL "" FORCE)
set(SDLMIXER_AIFF ON CACHE BOOL "" FORCE)
set(SDLMIXER_VOC OFF CACHE BOOL "" FORCE)
set(SDLMIXER_AU OFF CACHE BOOL "" FORCE)
set(SDLMIXER_FLAC ON CACHE BOOL "" FORCE)
set(SDLMIXER_FLAC_DRFLAC ON CACHE BOOL "" FORCE)
set(SDLMIXER_FLAC_LIBFLAC OFF CACHE BOOL "" FORCE)
set(SDLMIXER_MP3 ON CACHE BOOL "" FORCE)
set(SDLMIXER_MP3_DRMP3 ON CACHE BOOL "" FORCE)
set(SDLMIXER_MP3_MPG123 OFF CACHE BOOL "" FORCE)
set(SDLMIXER_VORBIS_STB ON CACHE BOOL "" FORCE)
set(SDLMIXER_VORBIS_VORBISFILE OFF CACHE BOOL "" FORCE)
set(SDLMIXER_VORBIS_TREMOR OFF CACHE BOOL "" FORCE)
set(SDLMIXER_GME OFF CACHE BOOL "" FORCE)
set(SDLMIXER_MOD OFF CACHE BOOL "" FORCE)
set(SDLMIXER_MIDI OFF CACHE BOOL "" FORCE)
set(SDLMIXER_OPUS OFF CACHE BOOL "" FORCE)
set(SDLMIXER_WAVPACK OFF CACHE BOOL "" FORCE)

set(PP_SDLMIXER_DIR "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_mixer-src")
set(PP_SDLMIXER_ARCHIVE "${CMAKE_CURRENT_BINARY_DIR}/_deps/SDL3_mixer-3.2.6.tar.gz")
if(NOT EXISTS "${PP_SDLMIXER_DIR}/CMakeLists.txt")
  file(DOWNLOAD
    "https://github.com/libsdl-org/SDL_mixer/releases/download/release-3.2.6/SDL3_mixer-3.2.6.tar.gz"
    "${PP_SDLMIXER_ARCHIVE}"
    EXPECTED_HASH SHA256=21ae2d101350e0aae075383c01a51aa5a66f18bf87181fd83df1707926b50569
    SHOW_PROGRESS
  )
  file(MAKE_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_mixer-extract")
  file(ARCHIVE_EXTRACT INPUT "${PP_SDLMIXER_ARCHIVE}" DESTINATION "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_mixer-extract")
  file(RENAME "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_mixer-extract/SDL3_mixer-3.2.6" "${PP_SDLMIXER_DIR}")
  file(REMOVE_RECURSE "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_mixer-extract")
endif()

add_subdirectory("${PP_SDLMIXER_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/_deps/sdl3_mixer-build" EXCLUDE_FROM_ALL)

# --- cgltf (pinned v1.9, header-only glTF 2.0 / GLB parser) ---
FetchContent_Declare(
  cgltf
  URL https://github.com/jkuhlmann/cgltf/archive/9306d4479d7f975843bd57350a434344c16df28e.tar.gz
  URL_HASH SHA256=2013fc5ac3403879d22cb61525b6f8e4712616b1ab588af761b56995c1a52964
)
FetchContent_MakeAvailable(cgltf)

# --- Optional libcurl for native HTTP ---
find_package(CURL QUIET)

find_program(BUN_EXECUTABLE bun REQUIRED)
set(ABI_HEADER "${CMAKE_CURRENT_SOURCE_DIR}/generated/abi.h")
set(ABI_TYPES "${CMAKE_CURRENT_SOURCE_DIR}/../core/src/platform/generated/abi.ts")
set(SHADER_HEADER "${CMAKE_CURRENT_SOURCE_DIR}/generated/shaders_embed.h")
file(GLOB WGSL_SOURCES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/shaders/*.wgsl")

add_custom_command(OUTPUT "${ABI_HEADER}" "${ABI_TYPES}"
  COMMAND "${BUN_EXECUTABLE}" scripts/codegen-abi.ts
  WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
  DEPENDS abi/schema.ts scripts/codegen-abi.ts scripts/write-if-changed.ts
  VERBATIM)
add_custom_command(OUTPUT "${SHADER_HEADER}"
  COMMAND "${BUN_EXECUTABLE}" scripts/compile-shaders.ts
  WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
  DEPENDS ${WGSL_SOURCES} scripts/compile-shaders.ts scripts/write-if-changed.ts
  VERBATIM)
add_custom_target(host-codegen DEPENDS "${ABI_HEADER}" "${ABI_TYPES}" "${SHADER_HEADER}")

option(PP_SANITIZERS "Enable address and undefined behavior sanitizers for host code" OFF)
if(PP_SANITIZERS)
  if(MSVC OR NOT CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
    message(FATAL_ERROR "PP_SANITIZERS requires GCC or Clang")
  endif()
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer)
  add_link_options(-fsanitize=address,undefined)
endif()

set(PP_HOST_RUNTIME_SOURCES
  src/main.c
  src/game_export.c
  src/js_buffers.c
  src/js_bindings_fs.c
  src/js_bindings_http.c
  src/js_bindings_gpu.c
  src/js_bindings_culling.c
  src/js_bindings_programs.c
  src/js_bindings_image.c
  src/js_bindings_font.c
  src/js_bindings_gltf.c
  src/js_bindings_audio.c
  src/js_bindings_addons.c
  src/js_bindings_c_modules.c
  src/c_builtin_filters.c
  src/js_bindings_window.c
  src/js_host.c
  src/allocation_counter.c
  src/js_bindings_transforms.c
  src/event_loop.c
)

# Filter kernels are hot loops, so optimise them in debug hosts too, as game C modules are.
# Contraction stays off so that results do not depend on whether the target has FMA.
if(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
  set_source_files_properties(src/c_builtin_filters.c PROPERTIES
    COMPILE_OPTIONS "$<$<CONFIG:Debug>:-O2>;-ffp-contract=off")
endif()

add_library(partsandpatterns-host-static STATIC ${PP_HOST_RUNTIME_SOURCES})

add_executable(partsandpatterns-host
  ${PP_HOST_RUNTIME_SOURCES}
  src/c_static_default.c
)

add_library(host-services STATIC
  src/sandbox_fs.c
  src/asset_packs.c
  src/audio_mixer.c
  src/font_service.c
  src/gpu_renderer.c
  src/gpu_capture.c
  src/gpu_programs.c
  src/gpu_uploads.c
  src/gltf_loader.c
  src/plugin_loader.c
  src/worker_io.c
)

add_dependencies(host-services host-codegen)
add_dependencies(partsandpatterns-host-static host-codegen)
add_dependencies(partsandpatterns-host host-codegen)
target_link_libraries(partsandpatterns-host-static PUBLIC host-services qjs SDL3_image::SDL3_image-static)
target_link_libraries(partsandpatterns-host PRIVATE host-services qjs SDL3_image::SDL3_image-static)
target_include_directories(host-services
  PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/generated
  PRIVATE ${cgltf_SOURCE_DIR}
)

find_package(ZLIB REQUIRED)
target_link_libraries(host-services PRIVATE ZLIB::ZLIB SDL3_ttf::SDL3_ttf-static SDL3_mixer::SDL3_mixer-static)
target_link_libraries(host-services PUBLIC SDL3::SDL3-static)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND SDL_VULKAN)
  target_include_directories(host-services PRIVATE "${SDL3_SOURCE_DIR}/src/video/khronos")
  target_compile_definitions(host-services PRIVATE PP_VULKAN_FP16=1)
endif()

if(CURL_FOUND)
  target_compile_definitions(host-services PRIVATE PARTS_AND_PATTERNS_HAS_CURL=1)
  target_link_libraries(host-services PRIVATE CURL::libcurl)
else()
  target_compile_definitions(host-services PRIVATE PARTS_AND_PATTERNS_HAS_CURL=0)
endif()

foreach(target IN ITEMS host-services partsandpatterns-host-static partsandpatterns-host)
  if(MSVC)
    target_compile_options(${target} PRIVATE /W4)
  else()
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic)
  endif()
endforeach()

enable_testing()
add_executable(host-tests EXCLUDE_FROM_ALL test/host_services_test.c)
target_include_directories(host-tests PRIVATE src)
target_link_libraries(host-tests PRIVATE host-services)
foreach(service IN ITEMS sandbox worker gltf audio font plugins)
  add_test(NAME native-${service} COMMAND host-tests ${service})
endforeach()
set_tests_properties(native-audio PROPERTIES ENVIRONMENT "SDL_AUDIODRIVER=dummy")

# SDL 3.4 has no public timestamp queries. Keep the extension local to the
# pinned backend and allow building the stock SDL renderer unchanged.
option(PP_VULKAN_TIMESTAMPS "Enable the SDL Vulkan timestamp adapter" ON)
if(PP_VULKAN_TIMESTAMPS AND SDL_VULKAN)
  set_source_files_properties("${SDL3_SOURCE_DIR}/src/gpu/vulkan/SDL_gpu_vulkan.c"
    TARGET_DIRECTORY SDL3-static PROPERTIES HEADER_FILE_ONLY TRUE)
  configure_file(src/vulkan_timestamps.c.in vulkan_timestamps.c @ONLY)
  target_sources(SDL3-static PRIVATE "${CMAKE_CURRENT_BINARY_DIR}/vulkan_timestamps.c")
  target_include_directories(SDL3-static PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/include"
    "${CMAKE_CURRENT_SOURCE_DIR}/generated"
  )
  target_sources(host-services PRIVATE src/gpu_profile.c)
  target_compile_definitions(host-services PUBLIC PP_VULKAN_TIMESTAMPS=1)
endif()
