#ifndef PARTS_AND_PATTERNS_GLTF_H
#define PARTS_AND_PATTERNS_GLTF_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct PartsAndPatternsGltfExternalBuffer {
  const char *uri;
  const uint8_t *bytes;
  size_t byte_len;
} PartsAndPatternsGltfExternalBuffer;

enum { PP_MORPH_POSITION, PP_MORPH_NORMAL, PP_MORPH_TANGENT, PP_MORPH_CHANNELS };

typedef struct PartsAndPatternsMorphTarget {
  float *deltas[PP_MORPH_CHANNELS];
} PartsAndPatternsMorphTarget;

typedef struct PartsAndPatternsParsedMesh {
  PartsAndPatternsMorphTarget *targets;
  size_t target_count;
  float *positions;
  float *normals;
  float *uvs;
  float *tangents;
  uint32_t *indices;
  size_t vertex_count;
  size_t index_count;
  int32_t material_index;
} PartsAndPatternsParsedMesh;

typedef struct PartsAndPatternsGltfMesh {
  char *name;
  PartsAndPatternsParsedMesh *primitives;
  size_t primitive_count;
} PartsAndPatternsGltfMesh;

typedef struct PartsAndPatternsGltfImage {
  char *name;
  char *uri;
  char *mime_type;
  uint8_t *bytes;
  size_t byte_len;
} PartsAndPatternsGltfImage;

typedef enum PartsAndPatternsGltfAlphaMode {
  PARTS_AND_PATTERNS_GLTF_ALPHA_OPAQUE = 0,
  PARTS_AND_PATTERNS_GLTF_ALPHA_MASK = 1,
  PARTS_AND_PATTERNS_GLTF_ALPHA_BLEND = 2
} PartsAndPatternsGltfAlphaMode;

typedef struct PartsAndPatternsGltfMaterial {
  char *name;
  float base_color_factor[4];
  float emissive_factor[3];
  float metallic_factor;
  float roughness_factor;
  float alpha_cutoff;
  float normal_scale;
  float occlusion_strength;
  PartsAndPatternsGltfAlphaMode alpha_mode;
  bool double_sided;
  bool unlit;
  int32_t base_color_image_index;
  int32_t metallic_roughness_image_index;
  int32_t normal_image_index;
  int32_t occlusion_image_index;
  int32_t emissive_image_index;
} PartsAndPatternsGltfMaterial;

typedef struct PartsAndPatternsGltfNode {
  char *name;
  int32_t parent_index;
  int32_t mesh_index;
  float translation[3];
  float rotation[4];
  float scale[3];
  uint32_t *children;
  size_t child_count;
} PartsAndPatternsGltfNode;

typedef struct PartsAndPatternsGltfSceneDef {
  char *name;
  uint32_t *root_nodes;
  size_t root_node_count;
} PartsAndPatternsGltfSceneDef;

typedef struct PartsAndPatternsParsedGltf {
  PartsAndPatternsGltfMesh *meshes;
  size_t mesh_count;
  PartsAndPatternsGltfMaterial *materials;
  size_t material_count;
  PartsAndPatternsGltfImage *images;
  size_t image_count;
  PartsAndPatternsGltfNode *nodes;
  size_t node_count;
  PartsAndPatternsGltfSceneDef *scenes;
  size_t scene_count;
  int32_t default_scene_index;
} PartsAndPatternsParsedGltf;

bool parts_and_patterns_gltf_parse_mesh(
  const uint8_t *bytes,
  size_t byte_len,
  uint32_t mesh_index,
  PartsAndPatternsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
);

bool parts_and_patterns_gltf_parse_mesh_ex(
  const uint8_t *bytes,
  size_t byte_len,
  uint32_t mesh_index,
  int32_t primitive_index,
  const PartsAndPatternsGltfExternalBuffer *external_buffers,
  size_t external_buffer_count,
  PartsAndPatternsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
);

bool parts_and_patterns_gltf_parse_scene(
  const uint8_t *bytes,
  size_t byte_len,
  const PartsAndPatternsGltfExternalBuffer *external_buffers,
  size_t external_buffer_count,
  PartsAndPatternsParsedGltf *out,
  char *err_buf,
  size_t err_buf_size
);

void parts_and_patterns_parsed_mesh_free(PartsAndPatternsParsedMesh *mesh);
void parts_and_patterns_parsed_gltf_free(PartsAndPatternsParsedGltf *gltf);

#endif /* PARTS_AND_PATTERNS_GLTF_H */
