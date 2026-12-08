cmake_minimum_required(VERSION 3.22)
project(sdl_ts_host VERSION 0.2.0 LANGUAGES C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

include(FetchContent)

set(QJS_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(QJS_ENABLE_ASAN OFF CACHE BOOL "" FORCE)
set(QJS_ENABLE_UBSAN OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  quickjs_ng
  GIT_REPOSITORY https://github.com/quickjs-ng/quickjs.git
  GIT_TAG 670492dd342dace0bb7bd6fbfbde8f0bc5651224 # v0.9.0
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(quickjs_ng)

if(NOT MSVC)
  target_compile_options(qjs PRIVATE -Wno-error=discarded-qualifiers)
endif()

add_executable(sdl-ts-host
  src/main.c
)

target_include_directories(sdl-ts-host
  PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/generated
)

target_link_libraries(sdl-ts-host
  PRIVATE
    qjs
)

if(MSVC)
  target_compile_options(sdl-ts-host PRIVATE /W4)
else()
  target_compile_options(sdl-ts-host PRIVATE -Wall -Wextra -Wpedantic)
endif()
