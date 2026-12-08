cmake_minimum_required(VERSION 3.22)
project(sdl_ts_host VERSION 0.1.0 LANGUAGES C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

add_executable(sdl-ts-host
  src/main.c
)

target_include_directories(sdl-ts-host
  PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
)

if(MSVC)
  target_compile_options(sdl-ts-host PRIVATE /W4)
else()
  target_compile_options(sdl-ts-host PRIVATE -Wall -Wextra -Wpedantic)
endif()
