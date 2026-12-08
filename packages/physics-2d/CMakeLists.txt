cmake_minimum_required(VERSION 3.22)
project(sdl_ts_physics2d C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

include(FetchContent)

set(BOX2D_SAMPLES OFF CACHE BOOL "" FORCE)
set(BOX2D_BENCHMARKS OFF CACHE BOOL "" FORCE)
set(BOX2D_DOCS OFF CACHE BOOL "" FORCE)
set(BOX2D_PROFILE OFF CACHE BOOL "" FORCE)
set(BOX2D_VALIDATE OFF CACHE BOOL "" FORCE)
set(BOX2D_UNIT_TESTS OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  box2d
  GIT_REPOSITORY https://github.com/erincatto/box2d.git
  GIT_TAG v3.1.1
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(box2d)

add_library(sdl_ts_physics2d SHARED
  native/physics2d_plugin.c
)

target_include_directories(sdl_ts_physics2d PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/include
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/generated
)

target_link_libraries(sdl_ts_physics2d PRIVATE box2d)

if(UNIX AND NOT APPLE)
  target_link_libraries(sdl_ts_physics2d PRIVATE m)
endif()
