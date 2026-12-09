#define CGLTF_IMPLEMENTATION
#include "cgltf.h"
#include "parts_and_patterns_gltf.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

bool parts_and_patterns_gltf_parse_mesh(
  const uint8_t *bytes,
  size_t byte_len,
  uint32_t mesh_index,
  PartsAndPatternsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
) {
  memset(out, 0, sizeof(*out));
  if (!bytes || byte_len == 0) {
    snprintf(err_buf, err_buf_size, "Empty glTF/GLB buffer");
    return false;
  }

  cgltf_options options;
  memset(&options, 0, sizeof(options));
  cgltf_data *data = NULL;
  cgltf_result res = cgltf_parse(&options, bytes, byte_len, &data);
  if (res != cgltf_result_success || !data) {
    snprintf(err_buf, err_buf_size, "cgltf_parse failed (code %d)", (int)res);
    return false;
  }

  res = cgltf_load_buffers(&options, data, NULL);
  if (res != cgltf_result_success) {
    cgltf_free(data);
    snprintf(err_buf, err_buf_size, "cgltf_load_buffers failed (code %d)", (int)res);
    return false;
  }

  if (mesh_index >= data->meshes_count || data->meshes[mesh_index].primitives_count == 0) {
    cgltf_free(data);
    snprintf(err_buf, err_buf_size, "Mesh index %u out of range (mesh count: %zu)", mesh_index, data->meshes_count);
    return false;
  }

  const cgltf_primitive *prim = &data->meshes[mesh_index].primitives[0];
  const cgltf_accessor *pos_acc = NULL;
  const cgltf_accessor *norm_acc = NULL;
  const cgltf_accessor *uv_acc = NULL;

  for (size_t i = 0; i < prim->attributes_count; i++) {
    const cgltf_attribute *attr = &prim->attributes[i];
    if (attr->type == cgltf_attribute_type_position) pos_acc = attr->data;
    else if (attr->type == cgltf_attribute_type_normal) norm_acc = attr->data;
    else if (attr->type == cgltf_attribute_type_texcoord && attr->index == 0) uv_acc = attr->data;
  }

  if (!pos_acc || pos_acc->count == 0) {
    cgltf_free(data);
    snprintf(err_buf, err_buf_size, "glTF mesh primitive missing POSITION attribute");
    return false;
  }

  size_t vcount = pos_acc->count;
  size_t icount = prim->indices ? prim->indices->count : vcount;

  out->positions = (float *)calloc(vcount * 3, sizeof(float));
  out->normals = (float *)calloc(vcount * 3, sizeof(float));
  out->uvs = (float *)calloc(vcount * 2, sizeof(float));
  out->indices = (uint32_t *)calloc(icount, sizeof(uint32_t));
  if (!out->positions || !out->normals || !out->uvs || !out->indices) {
    parts_and_patterns_parsed_mesh_free(out);
    cgltf_free(data);
    snprintf(err_buf, err_buf_size, "Out of memory allocating glTF mesh buffers");
    return false;
  }

  for (size_t i = 0; i < vcount; i++) {
    cgltf_accessor_read_float(pos_acc, i, &out->positions[i * 3], 3);
    if (norm_acc && i < norm_acc->count) {
      cgltf_accessor_read_float(norm_acc, i, &out->normals[i * 3], 3);
    } else {
      out->normals[i * 3 + 1] = 1.0f;
    }
    if (uv_acc && i < uv_acc->count) {
      cgltf_accessor_read_float(uv_acc, i, &out->uvs[i * 2], 2);
    }
  }

  if (prim->indices) {
    for (size_t i = 0; i < icount; i++) {
      out->indices[i] = (uint32_t)cgltf_accessor_read_index(prim->indices, i);
    }
  } else {
    for (size_t i = 0; i < icount; i++) {
      out->indices[i] = (uint32_t)i;
    }
  }

  out->vertex_count = vcount;
  out->index_count = icount;
  cgltf_free(data);
  return true;
}

void parts_and_patterns_parsed_mesh_free(PartsAndPatternsParsedMesh *mesh) {
  free(mesh->positions);
  free(mesh->normals);
  free(mesh->uvs);
  free(mesh->indices);
  memset(mesh, 0, sizeof(*mesh));
}
