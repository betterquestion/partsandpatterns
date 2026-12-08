#ifndef SDL_TS_GLTF_H
#define SDL_TS_GLTF_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct SdlTsParsedMesh {
  float *positions;
  float *normals;
  float *uvs;
  uint32_t *indices;
  size_t vertex_count;
  size_t index_count;
} SdlTsParsedMesh;

bool sdlts_gltf_parse_mesh(
  const uint8_t *bytes,
  size_t byte_len,
  uint32_t mesh_index,
  SdlTsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
);

void sdlts_parsed_mesh_free(SdlTsParsedMesh *mesh);

#endif /* SDL_TS_GLTF_H */
