cmake_minimum_required(VERSION 3.22)
project(parts_and_patterns_physics2d C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

include(FetchContent)
if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

set(BOX2D_SAMPLES OFF CACHE BOOL "" FORCE)
set(BOX2D_BENCHMARKS OFF CACHE BOOL "" FORCE)
set(BOX2D_DOCS OFF CACHE BOOL "" FORCE)
set(BOX2D_PROFILE OFF CACHE BOOL "" FORCE)
set(BOX2D_VALIDATE OFF CACHE BOOL "" FORCE)
set(BOX2D_UNIT_TESTS OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  box2d
  # v3.1.1
  URL https://github.com/erincatto/box2d/archive/8c661469c9507d3ad6fbd2fea3f1aa71669c2fe3.tar.gz
  URL_HASH SHA256=dee7bcf0f50b3dcccf67678ce14ffe3ce02583b51b8b03e447ab30a84c3436ef
)
FetchContent_MakeAvailable(box2d)

add_library(parts_and_patterns_physics2d SHARED
  native/physics2d_plugin.c
)

target_include_directories(parts_and_patterns_physics2d PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/include
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/generated
  ${CMAKE_CURRENT_SOURCE_DIR}/../physics-shared/native
)

target_link_libraries(parts_and_patterns_physics2d PRIVATE box2d)

if(UNIX AND NOT APPLE)
  target_link_libraries(parts_and_patterns_physics2d PRIVATE m)
endif()
