#ifndef PARTS_AND_PATTERNS_GLTF_H
#define PARTS_AND_PATTERNS_GLTF_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct PartsAndPatternsParsedMesh {
  float *positions;
  float *normals;
  float *uvs;
  uint32_t *indices;
  size_t vertex_count;
  size_t index_count;
} PartsAndPatternsParsedMesh;

bool parts_and_patterns_gltf_parse_mesh(
  const uint8_t *bytes,
  size_t byte_len,
  uint32_t mesh_index,
  PartsAndPatternsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
);

void parts_and_patterns_parsed_mesh_free(PartsAndPatternsParsedMesh *mesh);

#endif /* PARTS_AND_PATTERNS_GLTF_H */
