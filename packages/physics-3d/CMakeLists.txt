cmake_minimum_required(VERSION 3.22)
project(sdl_ts_physics3d C)

set(CMAKE_C_STANDARD 17)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

include(FetchContent)

set(BOX3D_SAMPLES OFF CACHE BOOL "" FORCE)
set(BOX3D_BENCHMARKS OFF CACHE BOOL "" FORCE)
set(BOX3D_DOCS OFF CACHE BOOL "" FORCE)
set(BOX3D_PROFILE OFF CACHE BOOL "" FORCE)
set(BOX3D_VALIDATE OFF CACHE BOOL "" FORCE)
set(BOX3D_UNIT_TESTS OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  box3d
  GIT_REPOSITORY https://github.com/erincatto/box3d.git
  GIT_TAG v0.1.0
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(box3d)

add_library(sdl_ts_physics3d SHARED
  native/physics3d_plugin.c
)

target_include_directories(sdl_ts_physics3d PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/include
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/generated
)

target_link_libraries(sdl_ts_physics3d PRIVATE box3d)

if(UNIX AND NOT APPLE)
  target_link_libraries(sdl_ts_physics3d PRIVATE m)
endif()
