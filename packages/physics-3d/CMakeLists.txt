cmake_minimum_required(VERSION 3.22)
project(parts_and_patterns_physics3d C)

set(CMAKE_C_STANDARD 17)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

include(FetchContent)
if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

set(BOX3D_SAMPLES OFF CACHE BOOL "" FORCE)
set(BOX3D_BENCHMARKS OFF CACHE BOOL "" FORCE)
set(BOX3D_DOCS OFF CACHE BOOL "" FORCE)
set(BOX3D_PROFILE OFF CACHE BOOL "" FORCE)
set(BOX3D_VALIDATE OFF CACHE BOOL "" FORCE)
set(BOX3D_UNIT_TESTS OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

FetchContent_Declare(
  box3d
  # v0.1.0
  URL https://github.com/erincatto/box3d/archive/8441b4a06d6d09dcfb0b0f704df4d847d1437b92.tar.gz
  URL_HASH SHA256=7c88abd80e3106d70221a3873128e5e4b5afdf637ec2a1f7a23091ad0993d2a0
)
FetchContent_MakeAvailable(box3d)

add_library(parts_and_patterns_physics3d SHARED
  native/physics3d_plugin.c
)

target_include_directories(parts_and_patterns_physics3d PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/include
  ${CMAKE_CURRENT_SOURCE_DIR}/../native/generated
  ${CMAKE_CURRENT_SOURCE_DIR}/../physics-shared/native
)

target_link_libraries(parts_and_patterns_physics3d PRIVATE box3d)

if(UNIX AND NOT APPLE)
  target_link_libraries(parts_and_patterns_physics3d PRIVATE m)
endif()
