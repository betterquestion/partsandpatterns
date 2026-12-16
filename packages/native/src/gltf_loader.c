#define CGLTF_IMPLEMENTATION
#include "cgltf.h"
#include "parts_and_patterns_gltf.h"

#include <limits.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_GLTF_VERTICES (16u * 1024u * 1024u)
#define MAX_GLTF_INDICES (64u * 1024u * 1024u)

static bool checked_mul_size(size_t a, size_t b, size_t *out) {
  if (a != 0 && b > SIZE_MAX / a) {
    return false;
  }
  *out = a * b;
  return true;
}

static bool checked_add_size(size_t a, size_t b, size_t *out) {
  if (a > SIZE_MAX - b) {
    return false;
  }
  *out = a + b;
  return true;
}

static void *checked_calloc(size_t count, size_t elem_size) {
  size_t total = 0;
  if (!checked_mul_size(count, elem_size, &total)) {
    return NULL;
  }
  if (total == 0) {
    return NULL;
  }
  return calloc(count, elem_size);
}

static char *dup_cstr(const char *s) {
  if (!s) return NULL;
  size_t len = strlen(s);
  char *copy = (char *)malloc(len + 1);
  if (!copy) return NULL;
  memcpy(copy, s, len + 1);
  return copy;
}

typedef struct ExternalBufferTable {
  const PartsAndPatternsGltfExternalBuffer *buffers;
  size_t count;
} ExternalBufferTable;

static cgltf_result gltf_ext_file_read(
  const struct cgltf_memory_options *memory_options,
  const struct cgltf_file_options *file_options,
  const char *path,
  cgltf_size *size,
  void **data
) {
  (void)memory_options;
  if (!file_options || !file_options->user_data || !path || !size || !data) {
    return cgltf_result_file_not_found;
  }
  const ExternalBufferTable *table = (const ExternalBufferTable *)file_options->user_data;
  for (size_t i = 0; i < table->count; i++) {
    const PartsAndPatternsGltfExternalBuffer *entry = &table->buffers[i];
    if (!entry->uri || !entry->bytes) continue;
    if (strcmp(entry->uri, path) == 0) {
      if (*size > entry->byte_len) {
        return cgltf_result_data_too_short;
      }
      size_t copy_len = (*size > 0) ? *size : entry->byte_len;
      if (copy_len == 0) {
        *data = NULL;
        *size = 0;
        return cgltf_result_success;
      }
      void *buf = malloc(copy_len);
      if (!buf) {
        return cgltf_result_out_of_memory;
      }
      memcpy(buf, entry->bytes, copy_len);
      *data = buf;
      *size = copy_len;
      return cgltf_result_success;
    }
  }
  return cgltf_result_file_not_found;
}

static void gltf_ext_file_release(
  const struct cgltf_memory_options *memory_options,
  const struct cgltf_file_options *file_options,
  void *data
) {
  (void)memory_options;
  (void)file_options;
  free(data);
}

static bool prevalidate_cgltf_data(const cgltf_data *data, char *err_buf, size_t err_buf_size) {
  for (size_t i = 0; i < data->buffers_count; i++) {
    if (data->buffers[i].size > 0 && data->buffers[i].data == NULL) {
      snprintf(err_buf, err_buf_size, "glTF buffer %zu has no loaded backing data", i);
      return false;
    }
  }

  for (size_t i = 0; i < data->buffer_views_count; i++) {
    const cgltf_buffer_view *bv = &data->buffer_views[i];
    if (!bv->buffer) {
      snprintf(err_buf, err_buf_size, "glTF bufferView %zu missing buffer reference", i);
      return false;
    }
    size_t end = 0;
    if (!checked_add_size(bv->offset, bv->size, &end) || end > bv->buffer->size) {
      snprintf(err_buf, err_buf_size, "glTF bufferView %zu exceeds buffer bounds", i);
      return false;
    }
  }

  for (size_t i = 0; i < data->accessors_count; i++) {
    const cgltf_accessor *acc = &data->accessors[i];
    if (acc->count == 0) {
      snprintf(err_buf, err_buf_size, "glTF accessor %zu has zero count", i);
      return false;
    }
    size_t elem_size = cgltf_calc_size(acc->type, acc->component_type);
    if (elem_size == 0) {
      snprintf(err_buf, err_buf_size, "glTF accessor %zu has invalid type or componentType", i);
      return false;
    }
    if (acc->buffer_view) {
      size_t stride = acc->stride ? acc->stride : elem_size;
      if (stride < elem_size) {
        snprintf(err_buf, err_buf_size, "glTF accessor %zu stride smaller than element size", i);
        return false;
      }
      size_t span = 0;
      size_t off_span = 0;
      size_t req_size = 0;
      if (!checked_mul_size(stride, acc->count - 1, &span) ||
          !checked_add_size(acc->offset, span, &off_span) ||
          !checked_add_size(off_span, elem_size, &req_size) ||
          req_size > acc->buffer_view->size) {
        snprintf(err_buf, err_buf_size, "glTF accessor %zu exceeds bufferView bounds", i);
        return false;
      }
    }
    if (acc->is_sparse) {
      const cgltf_accessor_sparse *sp = &acc->sparse;
      if (!sp->indices_buffer_view || !sp->values_buffer_view) {
        snprintf(err_buf, err_buf_size, "glTF sparse accessor %zu missing bufferView", i);
        return false;
      }
      if (sp->count > acc->count) {
        snprintf(err_buf, err_buf_size, "glTF sparse accessor %zu count exceeds base count", i);
        return false;
      }
      size_t idx_comp_size = cgltf_calc_size(cgltf_type_scalar, sp->indices_component_type);
      size_t idx_bytes = 0, idx_end = 0, val_bytes = 0, val_end = 0;
      if (idx_comp_size == 0 ||
          !checked_mul_size(idx_comp_size, sp->count, &idx_bytes) ||
          !checked_add_size(sp->indices_byte_offset, idx_bytes, &idx_end) ||
          idx_end > sp->indices_buffer_view->size ||
          !checked_mul_size(elem_size, sp->count, &val_bytes) ||
          !checked_add_size(sp->values_byte_offset, val_bytes, &val_end) ||
          val_end > sp->values_buffer_view->size) {
        snprintf(err_buf, err_buf_size, "glTF sparse accessor %zu exceeds bufferView bounds", i);
        return false;
      }
    }
  }

  return true;
}

static bool parse_and_validate_gltf(
  const uint8_t *bytes,
  size_t byte_len,
  const PartsAndPatternsGltfExternalBuffer *external_buffers,
  size_t external_buffer_count,
  cgltf_data **out_data,
  char *err_buf,
  size_t err_buf_size
) {
  *out_data = NULL;
  if (!bytes || byte_len == 0) {
    snprintf(err_buf, err_buf_size, "Empty glTF/GLB buffer");
    return false;
  }

  ExternalBufferTable ext_table;
  ext_table.buffers = external_buffers;
  ext_table.count = external_buffer_count;

  cgltf_options options;
  memset(&options, 0, sizeof(options));
  options.file.read = gltf_ext_file_read;
  options.file.release = gltf_ext_file_release;
  options.file.user_data = &ext_table;

  cgltf_data *data = NULL;
  cgltf_result res = cgltf_parse(&options, bytes, byte_len, &data);
  if (res != cgltf_result_success || !data) {
    snprintf(err_buf, err_buf_size, "cgltf_parse failed (code %d)", (int)res);
    return false;
  }

  res = cgltf_load_buffers(&options, data, "");
  if (res != cgltf_result_success) {
    cgltf_free(data);
    snprintf(err_buf, err_buf_size, "cgltf_load_buffers failed (code %d)", (int)res);
    return false;
  }

  if (!prevalidate_cgltf_data(data, err_buf, err_buf_size)) {
    cgltf_free(data);
    return false;
  }

  res = cgltf_validate(data);
  if (res != cgltf_result_success) {
    cgltf_free(data);
    snprintf(err_buf, err_buf_size, "cgltf_validate failed (code %d)", (int)res);
    return false;
  }

  *out_data = data;
  return true;
}

static void generate_normals(
  const float *positions,
  size_t vcount,
  const uint32_t *indices,
  size_t icount,
  float *normals
) {
  memset(normals, 0, vcount * 3 * sizeof(float));

  for (size_t t = 0; t + 2 < icount; t += 3) {
    uint32_t i0 = indices[t];
    uint32_t i1 = indices[t + 1];
    uint32_t i2 = indices[t + 2];

    const float *p0 = &positions[(size_t)i0 * 3];
    const float *p1 = &positions[(size_t)i1 * 3];
    const float *p2 = &positions[(size_t)i2 * 3];

    float e1x = p1[0] - p0[0];
    float e1y = p1[1] - p0[1];
    float e1z = p1[2] - p0[2];

    float e2x = p2[0] - p0[0];
    float e2y = p2[1] - p0[1];
    float e2z = p2[2] - p0[2];

    float nx = e1y * e2z - e1z * e2y;
    float ny = e1z * e2x - e1x * e2z;
    float nz = e1x * e2y - e1y * e2x;

    normals[(size_t)i0 * 3 + 0] += nx;
    normals[(size_t)i0 * 3 + 1] += ny;
    normals[(size_t)i0 * 3 + 2] += nz;

    normals[(size_t)i1 * 3 + 0] += nx;
    normals[(size_t)i1 * 3 + 1] += ny;
    normals[(size_t)i1 * 3 + 2] += nz;

    normals[(size_t)i2 * 3 + 0] += nx;
    normals[(size_t)i2 * 3 + 1] += ny;
    normals[(size_t)i2 * 3 + 2] += nz;
  }

  for (size_t i = 0; i < vcount; i++) {
    float *n = &normals[i * 3];
    float len_sq = n[0] * n[0] + n[1] * n[1] + n[2] * n[2];
    if (len_sq > 1e-20f && isfinite(len_sq)) {
      float inv_len = 1.0f / sqrtf(len_sq);
      n[0] *= inv_len;
      n[1] *= inv_len;
      n[2] *= inv_len;
    } else {
      n[0] = 0.0f;
      n[1] = 1.0f;
      n[2] = 0.0f;
    }
  }
}

static bool generate_tangents(
  const float *positions,
  const float *normals,
  const float *uvs,
  size_t vcount,
  const uint32_t *indices,
  size_t icount,
  float *tangents
) {
  size_t vec3_floats = 0;
  if (!checked_mul_size(vcount, 3, &vec3_floats)) {
    return false;
  }
  float *tan1 = (float *)checked_calloc(vec3_floats, sizeof(float));
  float *tan2 = (float *)checked_calloc(vec3_floats, sizeof(float));
  if (!tan1 || !tan2) {
    free(tan1);
    free(tan2);
    return false;
  }

  for (size_t t = 0; t + 2 < icount; t += 3) {
    uint32_t i0 = indices[t];
    uint32_t i1 = indices[t + 1];
    uint32_t i2 = indices[t + 2];

    const float *p0 = &positions[(size_t)i0 * 3];
    const float *p1 = &positions[(size_t)i1 * 3];
    const float *p2 = &positions[(size_t)i2 * 3];

    const float *w0 = &uvs[(size_t)i0 * 2];
    const float *w1 = &uvs[(size_t)i1 * 2];
    const float *w2 = &uvs[(size_t)i2 * 2];

    float x1 = p1[0] - p0[0];
    float y1 = p1[1] - p0[1];
    float z1 = p1[2] - p0[2];

    float x2 = p2[0] - p0[0];
    float y2 = p2[1] - p0[1];
    float z2 = p2[2] - p0[2];

    float s1 = w1[0] - w0[0];
    float t1 = w1[1] - w0[1];
    float s2 = w2[0] - w0[0];
    float t2 = w2[1] - w0[1];

    float det = s1 * t2 - s2 * t1;
    if (fabsf(det) > 1e-12f && isfinite(det)) {
      float r = 1.0f / det;
      float sdirx = (t2 * x1 - t1 * x2) * r;
      float sdiry = (t2 * y1 - t1 * y2) * r;
      float sdirz = (t2 * z1 - t1 * z2) * r;

      float tdirx = (s1 * x2 - s2 * x1) * r;
      float tdiry = (s1 * y2 - s2 * y1) * r;
      float tdirz = (s1 * z2 - s2 * z1) * r;

      tan1[(size_t)i0 * 3 + 0] += sdirx;
      tan1[(size_t)i0 * 3 + 1] += sdiry;
      tan1[(size_t)i0 * 3 + 2] += sdirz;
      tan1[(size_t)i1 * 3 + 0] += sdirx;
      tan1[(size_t)i1 * 3 + 1] += sdiry;
      tan1[(size_t)i1 * 3 + 2] += sdirz;
      tan1[(size_t)i2 * 3 + 0] += sdirx;
      tan1[(size_t)i2 * 3 + 1] += sdiry;
      tan1[(size_t)i2 * 3 + 2] += sdirz;

      tan2[(size_t)i0 * 3 + 0] += tdirx;
      tan2[(size_t)i0 * 3 + 1] += tdiry;
      tan2[(size_t)i0 * 3 + 2] += tdirz;
      tan2[(size_t)i1 * 3 + 0] += tdirx;
      tan2[(size_t)i1 * 3 + 1] += tdiry;
      tan2[(size_t)i1 * 3 + 2] += tdirz;
      tan2[(size_t)i2 * 3 + 0] += tdirx;
      tan2[(size_t)i2 * 3 + 1] += tdiry;
      tan2[(size_t)i2 * 3 + 2] += tdirz;
    }
  }

  for (size_t i = 0; i < vcount; i++) {
    const float *n = &normals[i * 3];
    const float *t = &tan1[i * 3];
    const float *b = &tan2[i * 3];
    float *out_t = &tangents[i * 4];

    float ndott = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
    float tx = t[0] - n[0] * ndott;
    float ty = t[1] - n[1] * ndott;
    float tz = t[2] - n[2] * ndott;
    float len_sq = tx * tx + ty * ty + tz * tz;

    if (len_sq > 1e-12f && isfinite(len_sq)) {
      float inv_len = 1.0f / sqrtf(len_sq);
      tx *= inv_len;
      ty *= inv_len;
      tz *= inv_len;

      float cx = n[1] * tz - n[2] * ty;
      float cy = n[2] * tx - n[0] * tz;
      float cz = n[0] * ty - n[1] * tx;
      float handedness = (cx * b[0] + cy * b[1] + cz * b[2]) < 0.0f ? -1.0f : 1.0f;

      out_t[0] = tx;
      out_t[1] = ty;
      out_t[2] = tz;
      out_t[3] = handedness;
    } else {
      /* Deterministic orthonormal fallback perpendicular to normal */
      float upx = (fabsf(n[1]) < 0.99f) ? 0.0f : 1.0f;
      float upy = (fabsf(n[1]) < 0.99f) ? 1.0f : 0.0f;
      float upz = 0.0f;

      float fx = upy * n[2] - upz * n[1];
      float fy = upz * n[0] - upx * n[2];
      float fz = upx * n[1] - upy * n[0];
      float flen_sq = fx * fx + fy * fy + fz * fz;
      if (flen_sq > 1e-12f) {
        float inv_len = 1.0f / sqrtf(flen_sq);
        out_t[0] = fx * inv_len;
        out_t[1] = fy * inv_len;
        out_t[2] = fz * inv_len;
      } else {
        out_t[0] = 1.0f;
        out_t[1] = 0.0f;
        out_t[2] = 0.0f;
      }
      out_t[3] = 1.0f;
    }
  }

  free(tan1);
  free(tan2);
  return true;
}

static bool allocate_targets(PartsAndPatternsParsedMesh *mesh, size_t count, size_t vertices) {
  if (!count) return true;
  // Bound the expanded size even for sparse targets with few stored values.
  if (!vertices || count > MAX_GLTF_VERTICES / vertices) return false;
  mesh->targets = checked_calloc(count, sizeof(*mesh->targets));
  if (!mesh->targets) return false;
  mesh->target_count = count;
  return true;
}

static bool extract_targets(const cgltf_primitive *prim, PartsAndPatternsParsedMesh *mesh) {
  if (!allocate_targets(mesh, prim->targets_count, mesh->vertex_count)) return false;
  size_t floats = mesh->vertex_count * 3;
  for (size_t i = 0; i < prim->targets_count; i++) {
    const cgltf_morph_target *target = &prim->targets[i];
    for (size_t j = 0; j < target->attributes_count; j++) {
      const cgltf_attribute *attr = &target->attributes[j];
      int channel;
      switch (attr->type) {
        case cgltf_attribute_type_position: channel = PP_MORPH_POSITION; break;
        case cgltf_attribute_type_normal: channel = PP_MORPH_NORMAL; break;
        case cgltf_attribute_type_tangent: channel = PP_MORPH_TANGENT; break;
        default: continue;
      }
      const cgltf_accessor *acc = attr->data;
      float **dst = &mesh->targets[i].deltas[channel];
      if (*dst || !acc || acc->count != mesh->vertex_count || acc->type != cgltf_type_vec3) return false;
      // The bundled cgltf walks sparse overrides with the base stride.
      if (acc->is_sparse && acc->stride != cgltf_calc_size(acc->type, acc->component_type)) return false;
      *dst = checked_calloc(floats, sizeof(float));
      if (!*dst || cgltf_accessor_unpack_floats(acc, *dst, floats) != floats) return false;
    }
  }
  return true;
}

static bool extract_primitive(
  const cgltf_data *data,
  const cgltf_primitive *prim,
  PartsAndPatternsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
) {
  memset(out, 0, sizeof(*out));
  out->material_index = -1;

  if (prim->has_draco_mesh_compression) {
    snprintf(err_buf, err_buf_size, "KHR_draco_mesh_compression is not supported");
    return false;
  }

  if (prim->type != cgltf_primitive_type_triangles) {
    snprintf(
      err_buf,
      err_buf_size,
      "Unsupported glTF primitive topology %d (only TRIANGLES is supported)",
      (int)prim->type
    );
    return false;
  }

  const cgltf_accessor *pos_acc = NULL;
  const cgltf_accessor *norm_acc = NULL;
  const cgltf_accessor *uv_acc = NULL;
  const cgltf_accessor *tan_acc = NULL;

  for (size_t i = 0; i < prim->attributes_count; i++) {
    const cgltf_attribute *attr = &prim->attributes[i];
    if (attr->type == cgltf_attribute_type_position) pos_acc = attr->data;
    else if (attr->type == cgltf_attribute_type_normal) norm_acc = attr->data;
    else if (attr->type == cgltf_attribute_type_texcoord && attr->index == 0) uv_acc = attr->data;
    else if (attr->type == cgltf_attribute_type_tangent) tan_acc = attr->data;
  }

  if (!pos_acc || pos_acc->count == 0) {
    snprintf(err_buf, err_buf_size, "glTF mesh primitive missing POSITION attribute");
    return false;
  }
  if (pos_acc->type != cgltf_type_vec3) {
    snprintf(err_buf, err_buf_size, "glTF POSITION attribute must be VEC3");
    return false;
  }

  size_t vcount = pos_acc->count;
  if (vcount > MAX_GLTF_VERTICES || vcount > (size_t)UINT32_MAX) {
    snprintf(err_buf, err_buf_size, "glTF vertex count %zu exceeds safe limit", vcount);
    return false;
  }

  if (norm_acc) {
    if (norm_acc->type != cgltf_type_vec3 || norm_acc->count != vcount) {
      snprintf(err_buf, err_buf_size, "glTF NORMAL attribute type or count mismatch");
      return false;
    }
  }
  if (uv_acc) {
    if (uv_acc->type != cgltf_type_vec2 || uv_acc->count != vcount) {
      snprintf(err_buf, err_buf_size, "glTF TEXCOORD_0 attribute type or count mismatch");
      return false;
    }
  }
  if (tan_acc) {
    if (tan_acc->type != cgltf_type_vec4 || tan_acc->count != vcount) {
      snprintf(err_buf, err_buf_size, "glTF TANGENT attribute type or count mismatch");
      return false;
    }
  }

  size_t icount = prim->indices ? prim->indices->count : vcount;
  if (icount == 0 || (icount % 3) != 0) {
    snprintf(err_buf, err_buf_size, "glTF triangle primitive has invalid index count %zu", icount);
    return false;
  }
  if (icount > MAX_GLTF_INDICES) {
    snprintf(err_buf, err_buf_size, "glTF index count %zu exceeds safe limit", icount);
    return false;
  }

  if (prim->indices) {
    if (prim->indices->type != cgltf_type_scalar) {
      snprintf(err_buf, err_buf_size, "glTF indices accessor must be SCALAR");
      return false;
    }
    if (prim->indices->component_type != cgltf_component_type_r_8u &&
        prim->indices->component_type != cgltf_component_type_r_16u &&
        prim->indices->component_type != cgltf_component_type_r_32u) {
      snprintf(err_buf, err_buf_size, "glTF indices accessor must use unsigned integer component type");
      return false;
    }
  }

  size_t pos_floats = 0, uv_floats = 0, tan_floats = 0;
  if (!checked_mul_size(vcount, 3, &pos_floats) ||
      !checked_mul_size(vcount, 2, &uv_floats) ||
      !checked_mul_size(vcount, 4, &tan_floats)) {
    snprintf(err_buf, err_buf_size, "Integer overflow computing glTF mesh buffer sizes");
    return false;
  }

  out->positions = (float *)checked_calloc(pos_floats, sizeof(float));
  out->normals = (float *)checked_calloc(pos_floats, sizeof(float));
  out->uvs = (float *)checked_calloc(uv_floats, sizeof(float));
  out->tangents = (float *)checked_calloc(tan_floats, sizeof(float));
  out->indices = (uint32_t *)checked_calloc(icount, sizeof(uint32_t));
  if (!out->positions || !out->normals || !out->uvs || !out->tangents || !out->indices) {
    parts_and_patterns_parsed_mesh_free(out);
    snprintf(err_buf, err_buf_size, "Out of memory allocating glTF mesh buffers");
    return false;
  }

  for (size_t i = 0; i < vcount; i++) {
    if (!cgltf_accessor_read_float(pos_acc, i, &out->positions[i * 3], 3)) {
      parts_and_patterns_parsed_mesh_free(out);
      snprintf(err_buf, err_buf_size, "Failed reading glTF POSITION vertex %zu", i);
      return false;
    }
    if (norm_acc) {
      if (!cgltf_accessor_read_float(norm_acc, i, &out->normals[i * 3], 3)) {
        parts_and_patterns_parsed_mesh_free(out);
        snprintf(err_buf, err_buf_size, "Failed reading glTF NORMAL vertex %zu", i);
        return false;
      }
      float *n = &out->normals[i * 3];
      float len_sq = n[0] * n[0] + n[1] * n[1] + n[2] * n[2];
      if (len_sq > 1e-20f && isfinite(len_sq)) {
        float inv_len = 1.0f / sqrtf(len_sq);
        n[0] *= inv_len;
        n[1] *= inv_len;
        n[2] *= inv_len;
      } else {
        n[0] = 0.0f;
        n[1] = 1.0f;
        n[2] = 0.0f;
      }
    }
    if (uv_acc) {
      if (!cgltf_accessor_read_float(uv_acc, i, &out->uvs[i * 2], 2)) {
        parts_and_patterns_parsed_mesh_free(out);
        snprintf(err_buf, err_buf_size, "Failed reading glTF TEXCOORD_0 vertex %zu", i);
        return false;
      }
    }
    if (tan_acc) {
      if (!cgltf_accessor_read_float(tan_acc, i, &out->tangents[i * 4], 4)) {
        parts_and_patterns_parsed_mesh_free(out);
        snprintf(err_buf, err_buf_size, "Failed reading glTF TANGENT vertex %zu", i);
        return false;
      }
      float *t = &out->tangents[i * 4];
      float len_sq = t[0] * t[0] + t[1] * t[1] + t[2] * t[2];
      if (len_sq > 1e-20f && isfinite(len_sq)) {
        float inv_len = 1.0f / sqrtf(len_sq);
        t[0] *= inv_len;
        t[1] *= inv_len;
        t[2] *= inv_len;
      } else {
        t[0] = 1.0f;
        t[1] = 0.0f;
        t[2] = 0.0f;
      }
      t[3] = (t[3] < 0.0f) ? -1.0f : 1.0f;
    }
  }

  if (prim->indices) {
    for (size_t i = 0; i < icount; i++) {
      cgltf_size raw_idx = cgltf_accessor_read_index(prim->indices, i);
      if (raw_idx >= vcount) {
        parts_and_patterns_parsed_mesh_free(out);
        snprintf(
          err_buf,
          err_buf_size,
          "glTF index %zu out of range (%zu >= vertex_count %zu)",
          i,
          (size_t)raw_idx,
          vcount
        );
        return false;
      }
      out->indices[i] = (uint32_t)raw_idx;
    }
  } else {
    for (size_t i = 0; i < icount; i++) {
      out->indices[i] = (uint32_t)i;
    }
  }

  if (!norm_acc) {
    generate_normals(out->positions, vcount, out->indices, icount, out->normals);
  }
  if (!tan_acc) {
    if (!generate_tangents(out->positions, out->normals, out->uvs, vcount, out->indices, icount, out->tangents)) {
      parts_and_patterns_parsed_mesh_free(out);
      snprintf(err_buf, err_buf_size, "Out of memory generating glTF tangents");
      return false;
    }
  }

  out->vertex_count = vcount;
  out->index_count = icount;
  if (!extract_targets(prim, out)) {
    parts_and_patterns_parsed_mesh_free(out);
    snprintf(err_buf, err_buf_size, "Invalid or oversized glTF morph target");
    return false;
  }
  if (prim->material && data->materials && prim->material >= data->materials &&
      (size_t)(prim->material - data->materials) < data->materials_count) {
    out->material_index = (int32_t)(prim->material - data->materials);
  } else {
    out->material_index = -1;
  }

  return true;
}

static bool merge_primitives(
  const PartsAndPatternsParsedMesh *prims,
  size_t prim_count,
  PartsAndPatternsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
) {
  memset(out, 0, sizeof(*out));
  out->material_index = -1;

  size_t total_v = 0;
  size_t total_i = 0;
  for (size_t p = 0; p < prim_count; p++) {
    if (prims[p].target_count != prims[0].target_count) {
      snprintf(err_buf, err_buf_size, "Inconsistent glTF morph target counts");
      return false;
    }
    if (!checked_add_size(total_v, prims[p].vertex_count, &total_v) ||
        !checked_add_size(total_i, prims[p].index_count, &total_i)) {
      snprintf(err_buf, err_buf_size, "Integer overflow merging glTF mesh primitives");
      return false;
    }
  }

  if (total_v == 0 || total_i == 0 || total_v > MAX_GLTF_VERTICES || total_v > (size_t)UINT32_MAX ||
      total_i > MAX_GLTF_INDICES) {
    snprintf(err_buf, err_buf_size, "Merged glTF mesh exceeds safe vertex/index limits");
    return false;
  }

  size_t pos_floats = 0, uv_floats = 0, tan_floats = 0;
  if (!checked_mul_size(total_v, 3, &pos_floats) ||
      !checked_mul_size(total_v, 2, &uv_floats) ||
      !checked_mul_size(total_v, 4, &tan_floats)) {
    snprintf(err_buf, err_buf_size, "Integer overflow allocating merged glTF mesh buffers");
    return false;
  }

  out->positions = (float *)checked_calloc(pos_floats, sizeof(float));
  out->normals = (float *)checked_calloc(pos_floats, sizeof(float));
  out->uvs = (float *)checked_calloc(uv_floats, sizeof(float));
  out->tangents = (float *)checked_calloc(tan_floats, sizeof(float));
  out->indices = (uint32_t *)checked_calloc(total_i, sizeof(uint32_t));
  if (!out->positions || !out->normals || !out->uvs || !out->tangents || !out->indices) {
    parts_and_patterns_parsed_mesh_free(out);
    snprintf(err_buf, err_buf_size, "Out of memory allocating merged glTF mesh buffers");
    return false;
  }

  if (!allocate_targets(out, prims[0].target_count, total_v)) {
    parts_and_patterns_parsed_mesh_free(out);
    snprintf(err_buf, err_buf_size, "Cannot allocate merged glTF morph targets");
    return false;
  }
  size_t v_off = 0;
  size_t i_off = 0;
  for (size_t p = 0; p < prim_count; p++) {
    const PartsAndPatternsParsedMesh *src = &prims[p];
    for (size_t i = 0; i < src->target_count; i++) {
      for (int c = 0; c < PP_MORPH_CHANNELS; c++) {
        const float *delta = src->targets[i].deltas[c];
        if (!delta) continue;
        float **dst = &out->targets[i].deltas[c];
        if (!*dst) *dst = checked_calloc(pos_floats, sizeof(float));
        if (!*dst) {
          parts_and_patterns_parsed_mesh_free(out);
          snprintf(err_buf, err_buf_size, "Cannot allocate merged glTF morph deltas");
          return false;
        }
        memcpy(*dst + v_off * 3, delta, src->vertex_count * 3 * sizeof(float));
      }
    }
    memcpy(&out->positions[v_off * 3], src->positions, src->vertex_count * 3 * sizeof(float));
    memcpy(&out->normals[v_off * 3], src->normals, src->vertex_count * 3 * sizeof(float));
    memcpy(&out->uvs[v_off * 2], src->uvs, src->vertex_count * 2 * sizeof(float));
    memcpy(&out->tangents[v_off * 4], src->tangents, src->vertex_count * 4 * sizeof(float));
    for (size_t k = 0; k < src->index_count; k++) {
      out->indices[i_off + k] = (uint32_t)v_off + src->indices[k];
    }
    v_off += src->vertex_count;
    i_off += src->index_count;
  }

  out->vertex_count = total_v;
  out->index_count = total_i;
  out->material_index = (prim_count == 1) ? prims[0].material_index : -1;
  return true;
}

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
) {
  memset(out, 0, sizeof(*out));
  out->material_index = -1;

  cgltf_data *data = NULL;
  if (!parse_and_validate_gltf(bytes, byte_len, external_buffers, external_buffer_count, &data, err_buf, err_buf_size)) {
    return false;
  }

  if (mesh_index >= data->meshes_count || data->meshes[mesh_index].primitives_count == 0) {
    snprintf(err_buf, err_buf_size, "Mesh index %u out of range (mesh count: %zu)", mesh_index, data->meshes_count);
    cgltf_free(data);
    return false;
  }

  const cgltf_mesh *mesh = &data->meshes[mesh_index];
  if (primitive_index >= 0) {
    if ((size_t)primitive_index >= mesh->primitives_count) {
      snprintf(
        err_buf,
        err_buf_size,
        "Primitive index %d out of range for mesh %u (primitive count: %zu)",
        primitive_index,
        mesh_index,
        mesh->primitives_count
      );
      cgltf_free(data);
      return false;
    }
    bool ok = extract_primitive(data, &mesh->primitives[primitive_index], out, err_buf, err_buf_size);
    cgltf_free(data);
    return ok;
  }

  if (mesh->primitives_count == 1) {
    bool ok = extract_primitive(data, &mesh->primitives[0], out, err_buf, err_buf_size);
    cgltf_free(data);
    return ok;
  }

  PartsAndPatternsParsedMesh *prims =
    (PartsAndPatternsParsedMesh *)checked_calloc(mesh->primitives_count, sizeof(PartsAndPatternsParsedMesh));
  if (!prims) {
    cgltf_free(data);
    snprintf(err_buf, err_buf_size, "Out of memory allocating primitive array");
    return false;
  }

  bool ok = true;
  for (size_t p = 0; p < mesh->primitives_count; p++) {
    if (!extract_primitive(data, &mesh->primitives[p], &prims[p], err_buf, err_buf_size)) {
      ok = false;
      break;
    }
  }

  if (ok) {
    ok = merge_primitives(prims, mesh->primitives_count, out, err_buf, err_buf_size);
  }

  for (size_t p = 0; p < mesh->primitives_count; p++) {
    parts_and_patterns_parsed_mesh_free(&prims[p]);
  }
  free(prims);
  cgltf_free(data);
  return ok;
}

bool parts_and_patterns_gltf_parse_mesh(
  const uint8_t *bytes,
  size_t byte_len,
  uint32_t mesh_index,
  PartsAndPatternsParsedMesh *out,
  char *err_buf,
  size_t err_buf_size
) {
  return parts_and_patterns_gltf_parse_mesh_ex(bytes, byte_len, mesh_index, -1, NULL, 0, out, err_buf, err_buf_size);
}

static int base64_val(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
  if (c >= 'a' && c <= 'z') return (int)(c - 'a') + 26;
  if (c >= '0' && c <= '9') return (int)(c - '0') + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static bool decode_base64(const char *src, uint8_t **out_bytes, size_t *out_len) {
  *out_bytes = NULL;
  *out_len = 0;
  if (!src) return false;

  size_t valid_chars = 0;
  size_t pad = 0;
  bool seen_pad = false;
  for (const char *p = src; *p; p++) {
    unsigned char c = (unsigned char)*p;
    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') continue;
    if (c == '=') {
      seen_pad = true;
      pad++;
      valid_chars++;
      continue;
    }
    if (seen_pad || base64_val(c) < 0) return false;
    valid_chars++;
  }

  if (valid_chars == 0 || (valid_chars % 4) != 0 || pad > 2) {
    return false;
  }

  size_t decoded_len = (valid_chars / 4) * 3 - pad;
  if (decoded_len == 0) {
    return true;
  }

  uint8_t *buf = (uint8_t *)malloc(decoded_len);
  if (!buf) return false;

  size_t out_pos = 0;
  uint32_t accum = 0;
  int bits = 0;
  for (const char *p = src; *p; p++) {
    unsigned char c = (unsigned char)*p;
    if (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '=') continue;
    int v = base64_val(c);
    if (v < 0) {
      free(buf);
      return false;
    }
    accum = (accum << 6) | (uint32_t)v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (out_pos < decoded_len) {
        buf[out_pos++] = (uint8_t)((accum >> bits) & 0xffu);
      }
    }
  }

  *out_bytes = buf;
  *out_len = out_pos;
  return true;
}

static int32_t texture_view_image_index(const cgltf_data *data, const cgltf_texture_view *view) {
  if (!view || !view->texture || !view->texture->image || !data->images) {
    return -1;
  }
  const cgltf_image *img = view->texture->image;
  if (img < data->images || (size_t)(img - data->images) >= data->images_count) {
    return -1;
  }
  return (int32_t)(img - data->images);
}

static void decompose_column_major_mat4(
  const float m[16],
  float out_t[3],
  float out_r[4],
  float out_s[3]
) {
  out_t[0] = m[12];
  out_t[1] = m[13];
  out_t[2] = m[14];

  float sx = sqrtf(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
  float sy = sqrtf(m[4] * m[4] + m[5] * m[5] + m[6] * m[6]);
  float sz = sqrtf(m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);

  float det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]);
  if (det < 0.0f) {
    sx = -sx;
  }

  out_s[0] = sx;
  out_s[1] = sy;
  out_s[2] = sz;

  if (fabsf(sx) < 1e-8f || fabsf(sy) < 1e-8f || fabsf(sz) < 1e-8f) {
    out_r[0] = 0.0f;
    out_r[1] = 0.0f;
    out_r[2] = 0.0f;
    out_r[3] = 1.0f;
    return;
  }

  float r00 = m[0] / sx, r10 = m[1] / sx, r20 = m[2] / sx;
  float r01 = m[4] / sy, r11 = m[5] / sy, r21 = m[6] / sy;
  float r02 = m[8] / sz, r12 = m[9] / sz, r22 = m[10] / sz;

  float trace = r00 + r11 + r22;
  float qx, qy, qz, qw;
  if (trace > 0.0f) {
    float s = sqrtf(trace + 1.0f) * 2.0f;
    qw = 0.25f * s;
    qx = (r21 - r12) / s;
    qy = (r02 - r20) / s;
    qz = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    float s = sqrtf(1.0f + r00 - r11 - r22) * 2.0f;
    qw = (r21 - r12) / s;
    qx = 0.25f * s;
    qy = (r01 + r10) / s;
    qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    float s = sqrtf(1.0f + r11 - r00 - r22) * 2.0f;
    qw = (r02 - r20) / s;
    qx = (r01 + r10) / s;
    qy = 0.25f * s;
    qz = (r12 + r21) / s;
  } else {
    float s = sqrtf(1.0f + r22 - r00 - r11) * 2.0f;
    qw = (r10 - r01) / s;
    qx = (r02 + r20) / s;
    qy = (r12 + r21) / s;
    qz = 0.25f * s;
  }

  float qlen = sqrtf(qx * qx + qy * qy + qz * qz + qw * qw);
  if (qlen > 1e-8f) {
    out_r[0] = qx / qlen;
    out_r[1] = qy / qlen;
    out_r[2] = qz / qlen;
    out_r[3] = qw / qlen;
  } else {
    out_r[0] = 0.0f;
    out_r[1] = 0.0f;
    out_r[2] = 0.0f;
    out_r[3] = 1.0f;
  }
}

static bool validate_node_acyclic_dfs(
  const PartsAndPatternsGltfNode *nodes,
  size_t node_count,
  uint32_t idx,
  uint8_t *state
) {
  if (idx >= node_count) return false;
  if (state[idx] == 1) return false; /* cycle */
  if (state[idx] == 2) return true;
  state[idx] = 1;
  for (size_t c = 0; c < nodes[idx].child_count; c++) {
    if (!validate_node_acyclic_dfs(nodes, node_count, nodes[idx].children[c], state)) {
      return false;
    }
  }
  state[idx] = 2;
  return true;
}

bool parts_and_patterns_gltf_parse_scene(
  const uint8_t *bytes,
  size_t byte_len,
  const PartsAndPatternsGltfExternalBuffer *external_buffers,
  size_t external_buffer_count,
  PartsAndPatternsParsedGltf *out,
  char *err_buf,
  size_t err_buf_size
) {
  memset(out, 0, sizeof(*out));
  out->default_scene_index = -1;

  cgltf_data *data = NULL;
  if (!parse_and_validate_gltf(bytes, byte_len, external_buffers, external_buffer_count, &data, err_buf, err_buf_size)) {
    return false;
  }

  /* 1. Extract images (embedded bufferView, data: URI, or external relative URI) */
  if (data->images_count > 0) {
    out->images = (PartsAndPatternsGltfImage *)checked_calloc(data->images_count, sizeof(PartsAndPatternsGltfImage));
    if (!out->images) {
      snprintf(err_buf, err_buf_size, "Out of memory allocating glTF images");
      goto fail;
    }
    out->image_count = data->images_count;

    for (size_t i = 0; i < data->images_count; i++) {
      const cgltf_image *src = &data->images[i];
      PartsAndPatternsGltfImage *dst = &out->images[i];
      dst->name = dup_cstr(src->name ? src->name : "");
      dst->mime_type = src->mime_type ? dup_cstr(src->mime_type) : NULL;

      if (src->buffer_view) {
        const cgltf_buffer_view *bv = src->buffer_view;
        size_t end = 0;
        if (!bv->buffer || !bv->buffer->data || !checked_add_size(bv->offset, bv->size, &end) || end > bv->buffer->size) {
          snprintf(err_buf, err_buf_size, "glTF image %zu bufferView out of bounds", i);
          goto fail;
        }
        if (bv->size > 0) {
          dst->bytes = (uint8_t *)malloc(bv->size);
          if (!dst->bytes) {
            snprintf(err_buf, err_buf_size, "Out of memory copying glTF embedded image %zu", i);
            goto fail;
          }
          memcpy(dst->bytes, (const uint8_t *)bv->buffer->data + bv->offset, bv->size);
          dst->byte_len = bv->size;
        }
      } else if (src->uri) {
        if (strncmp(src->uri, "data:", 5) == 0) {
          const char *comma = strchr(src->uri, ',');
          if (!comma || comma - src->uri < 7 || strncmp(comma - 7, ";base64", 7) != 0) {
            snprintf(err_buf, err_buf_size, "Unsupported glTF image %zu data URI encoding", i);
            goto fail;
          }
          if (!dst->mime_type && comma - src->uri > 12) {
            size_t mime_len = (size_t)((comma - 7) - (src->uri + 5));
            dst->mime_type = (char *)malloc(mime_len + 1);
            if (dst->mime_type) {
              memcpy(dst->mime_type, src->uri + 5, mime_len);
              dst->mime_type[mime_len] = '\0';
            }
          }
          if (!decode_base64(comma + 1, &dst->bytes, &dst->byte_len)) {
            snprintf(err_buf, err_buf_size, "Failed decoding base64 glTF image %zu", i);
            goto fail;
          }
        } else {
          dst->uri = dup_cstr(src->uri);
          if (!dst->uri) {
            snprintf(err_buf, err_buf_size, "Out of memory duplicating glTF image URI");
            goto fail;
          }
        }
      }
    }
  }

  /* 2. Extract PBR materials */
  if (data->materials_count > 0) {
    out->materials =
      (PartsAndPatternsGltfMaterial *)checked_calloc(data->materials_count, sizeof(PartsAndPatternsGltfMaterial));
    if (!out->materials) {
      snprintf(err_buf, err_buf_size, "Out of memory allocating glTF materials");
      goto fail;
    }
    out->material_count = data->materials_count;

    for (size_t i = 0; i < data->materials_count; i++) {
      const cgltf_material *src = &data->materials[i];
      PartsAndPatternsGltfMaterial *dst = &out->materials[i];
      dst->name = dup_cstr(src->name ? src->name : "");
      dst->base_color_image_index = -1;
      dst->metallic_roughness_image_index = -1;
      dst->normal_image_index = -1;
      dst->occlusion_image_index = -1;
      dst->emissive_image_index = -1;

      if (src->has_pbr_metallic_roughness) {
        const cgltf_pbr_metallic_roughness *pbr = &src->pbr_metallic_roughness;
        memcpy(dst->base_color_factor, pbr->base_color_factor, sizeof(dst->base_color_factor));
        dst->metallic_factor = pbr->metallic_factor;
        dst->roughness_factor = pbr->roughness_factor;
        dst->base_color_image_index = texture_view_image_index(data, &pbr->base_color_texture);
        dst->metallic_roughness_image_index = texture_view_image_index(data, &pbr->metallic_roughness_texture);
      } else {
        dst->base_color_factor[0] = 1.0f;
        dst->base_color_factor[1] = 1.0f;
        dst->base_color_factor[2] = 1.0f;
        dst->base_color_factor[3] = 1.0f;
        dst->metallic_factor = 1.0f;
        dst->roughness_factor = 1.0f;
      }

      memcpy(dst->emissive_factor, src->emissive_factor, sizeof(dst->emissive_factor));
      dst->normal_image_index = texture_view_image_index(data, &src->normal_texture);
      dst->normal_scale = src->normal_texture.texture ? src->normal_texture.scale : 1.0f;
      dst->occlusion_image_index = texture_view_image_index(data, &src->occlusion_texture);
      dst->occlusion_strength = src->occlusion_texture.texture ? src->occlusion_texture.scale : 1.0f;
      dst->emissive_image_index = texture_view_image_index(data, &src->emissive_texture);

      switch (src->alpha_mode) {
        case cgltf_alpha_mode_mask:
          dst->alpha_mode = PARTS_AND_PATTERNS_GLTF_ALPHA_MASK;
          break;
        case cgltf_alpha_mode_blend:
          dst->alpha_mode = PARTS_AND_PATTERNS_GLTF_ALPHA_BLEND;
          break;
        case cgltf_alpha_mode_opaque:
        default:
          dst->alpha_mode = PARTS_AND_PATTERNS_GLTF_ALPHA_OPAQUE;
          break;
      }
      dst->alpha_cutoff = src->alpha_cutoff;
      dst->double_sided = src->double_sided ? true : false;
      dst->unlit = src->unlit ? true : false;
    }
  }

  /* 3. Extract meshes and all primitives */
  if (data->meshes_count > 0) {
    out->meshes = (PartsAndPatternsGltfMesh *)checked_calloc(data->meshes_count, sizeof(PartsAndPatternsGltfMesh));
    if (!out->meshes) {
      snprintf(err_buf, err_buf_size, "Out of memory allocating glTF meshes");
      goto fail;
    }
    out->mesh_count = data->meshes_count;

    for (size_t m = 0; m < data->meshes_count; m++) {
      const cgltf_mesh *src_mesh = &data->meshes[m];
      PartsAndPatternsGltfMesh *dst_mesh = &out->meshes[m];
      dst_mesh->name = dup_cstr(src_mesh->name ? src_mesh->name : "");
      if (src_mesh->primitives_count > 0) {
        dst_mesh->primitives = (PartsAndPatternsParsedMesh *)checked_calloc(
          src_mesh->primitives_count,
          sizeof(PartsAndPatternsParsedMesh)
        );
        if (!dst_mesh->primitives) {
          snprintf(err_buf, err_buf_size, "Out of memory allocating primitives for mesh %zu", m);
          goto fail;
        }
        dst_mesh->primitive_count = src_mesh->primitives_count;
        for (size_t p = 0; p < src_mesh->primitives_count; p++) {
          if (!extract_primitive(data, &src_mesh->primitives[p], &dst_mesh->primitives[p], err_buf, err_buf_size)) {
            goto fail;
          }
        }
      }
    }
  }

  /* 4. Extract nodes with authored transforms and parent/child indices */
  if (data->nodes_count > 0) {
    out->nodes = (PartsAndPatternsGltfNode *)checked_calloc(data->nodes_count, sizeof(PartsAndPatternsGltfNode));
    if (!out->nodes) {
      snprintf(err_buf, err_buf_size, "Out of memory allocating glTF nodes");
      goto fail;
    }
    out->node_count = data->nodes_count;

    for (size_t n = 0; n < data->nodes_count; n++) {
      const cgltf_node *src = &data->nodes[n];
      PartsAndPatternsGltfNode *dst = &out->nodes[n];
      dst->name = dup_cstr(src->name ? src->name : "");

      if (src->parent && src->parent >= data->nodes && (size_t)(src->parent - data->nodes) < data->nodes_count) {
        dst->parent_index = (int32_t)(src->parent - data->nodes);
      } else {
        dst->parent_index = -1;
      }

      if (src->mesh && data->meshes && src->mesh >= data->meshes &&
          (size_t)(src->mesh - data->meshes) < data->meshes_count) {
        dst->mesh_index = (int32_t)(src->mesh - data->meshes);
      } else {
        dst->mesh_index = -1;
      }

      if (src->has_matrix) {
        decompose_column_major_mat4(src->matrix, dst->translation, dst->rotation, dst->scale);
      } else {
        if (src->has_translation) {
          memcpy(dst->translation, src->translation, sizeof(dst->translation));
        } else {
          dst->translation[0] = 0.0f;
          dst->translation[1] = 0.0f;
          dst->translation[2] = 0.0f;
        }
        if (src->has_rotation) {
          float qx = src->rotation[0], qy = src->rotation[1], qz = src->rotation[2], qw = src->rotation[3];
          float qlen = sqrtf(qx * qx + qy * qy + qz * qz + qw * qw);
          if (qlen > 1e-8f) {
            dst->rotation[0] = qx / qlen;
            dst->rotation[1] = qy / qlen;
            dst->rotation[2] = qz / qlen;
            dst->rotation[3] = qw / qlen;
          } else {
            dst->rotation[0] = 0.0f;
            dst->rotation[1] = 0.0f;
            dst->rotation[2] = 0.0f;
            dst->rotation[3] = 1.0f;
          }
        } else {
          dst->rotation[0] = 0.0f;
          dst->rotation[1] = 0.0f;
          dst->rotation[2] = 0.0f;
          dst->rotation[3] = 1.0f;
        }
        if (src->has_scale) {
          memcpy(dst->scale, src->scale, sizeof(dst->scale));
        } else {
          dst->scale[0] = 1.0f;
          dst->scale[1] = 1.0f;
          dst->scale[2] = 1.0f;
        }
      }

      if (src->children_count > 0) {
        dst->children = (uint32_t *)checked_calloc(src->children_count, sizeof(uint32_t));
        if (!dst->children) {
          snprintf(err_buf, err_buf_size, "Out of memory allocating children for glTF node %zu", n);
          goto fail;
        }
        dst->child_count = src->children_count;
        for (size_t c = 0; c < src->children_count; c++) {
          const cgltf_node *child = src->children[c];
          if (!child || child < data->nodes || (size_t)(child - data->nodes) >= data->nodes_count) {
            snprintf(err_buf, err_buf_size, "glTF node %zu references invalid child", n);
            goto fail;
          }
          dst->children[c] = (uint32_t)(child - data->nodes);
        }
      }
    }

    uint8_t *visit_state = (uint8_t *)checked_calloc(data->nodes_count, sizeof(uint8_t));
    if (!visit_state) {
      snprintf(err_buf, err_buf_size, "Out of memory validating glTF node hierarchy");
      goto fail;
    }
    for (size_t n = 0; n < data->nodes_count; n++) {
      if (visit_state[n] == 0 && !validate_node_acyclic_dfs(out->nodes, out->node_count, (uint32_t)n, visit_state)) {
        free(visit_state);
        snprintf(err_buf, err_buf_size, "glTF node hierarchy contains a cycle");
        goto fail;
      }
    }
    free(visit_state);
  }

  /* 5. Extract scenes */
  if (data->scenes_count > 0) {
    out->scenes = (PartsAndPatternsGltfSceneDef *)checked_calloc(data->scenes_count, sizeof(PartsAndPatternsGltfSceneDef));
    if (!out->scenes) {
      snprintf(err_buf, err_buf_size, "Out of memory allocating glTF scenes");
      goto fail;
    }
    out->scene_count = data->scenes_count;

    for (size_t s = 0; s < data->scenes_count; s++) {
      const cgltf_scene *src = &data->scenes[s];
      PartsAndPatternsGltfSceneDef *dst = &out->scenes[s];
      dst->name = dup_cstr(src->name ? src->name : "");
      if (src->nodes_count > 0) {
        dst->root_nodes = (uint32_t *)checked_calloc(src->nodes_count, sizeof(uint32_t));
        if (!dst->root_nodes) {
          snprintf(err_buf, err_buf_size, "Out of memory allocating root nodes for glTF scene %zu", s);
          goto fail;
        }
        dst->root_node_count = src->nodes_count;
        for (size_t r = 0; r < src->nodes_count; r++) {
          const cgltf_node *rn = src->nodes[r];
          if (!rn || !data->nodes || rn < data->nodes || (size_t)(rn - data->nodes) >= data->nodes_count) {
            snprintf(err_buf, err_buf_size, "glTF scene %zu references invalid root node", s);
            goto fail;
          }
          dst->root_nodes[r] = (uint32_t)(rn - data->nodes);
        }
      }
    }

    if (data->scene && data->scene >= data->scenes && (size_t)(data->scene - data->scenes) < data->scenes_count) {
      out->default_scene_index = (int32_t)(data->scene - data->scenes);
    } else {
      out->default_scene_index = 0;
    }
  } else {
    out->default_scene_index = -1;
  }

  cgltf_free(data);
  return true;

fail:
  parts_and_patterns_parsed_gltf_free(out);
  cgltf_free(data);
  return false;
}

void parts_and_patterns_parsed_mesh_free(PartsAndPatternsParsedMesh *mesh) {
  if (!mesh) return;
  for (size_t i = 0; i < mesh->target_count; i++) {
    for (int c = 0; c < PP_MORPH_CHANNELS; c++) free(mesh->targets[i].deltas[c]);
  }
  free(mesh->targets);
  free(mesh->positions);
  free(mesh->normals);
  free(mesh->uvs);
  free(mesh->tangents);
  free(mesh->indices);
  memset(mesh, 0, sizeof(*mesh));
  mesh->material_index = -1;
}

void parts_and_patterns_parsed_gltf_free(PartsAndPatternsParsedGltf *gltf) {
  if (!gltf) return;

  if (gltf->meshes) {
    for (size_t m = 0; m < gltf->mesh_count; m++) {
      free(gltf->meshes[m].name);
      if (gltf->meshes[m].primitives) {
        for (size_t p = 0; p < gltf->meshes[m].primitive_count; p++) {
          parts_and_patterns_parsed_mesh_free(&gltf->meshes[m].primitives[p]);
        }
        free(gltf->meshes[m].primitives);
      }
    }
    free(gltf->meshes);
  }

  if (gltf->materials) {
    for (size_t i = 0; i < gltf->material_count; i++) {
      free(gltf->materials[i].name);
    }
    free(gltf->materials);
  }

  if (gltf->images) {
    for (size_t i = 0; i < gltf->image_count; i++) {
      free(gltf->images[i].name);
      free(gltf->images[i].uri);
      free(gltf->images[i].mime_type);
      free(gltf->images[i].bytes);
    }
    free(gltf->images);
  }

  if (gltf->nodes) {
    for (size_t i = 0; i < gltf->node_count; i++) {
      free(gltf->nodes[i].name);
      free(gltf->nodes[i].children);
    }
    free(gltf->nodes);
  }

  if (gltf->scenes) {
    for (size_t i = 0; i < gltf->scene_count; i++) {
      free(gltf->scenes[i].name);
      free(gltf->scenes[i].root_nodes);
    }
    free(gltf->scenes);
  }

  memset(gltf, 0, sizeof(*gltf));
  gltf->default_scene_index = -1;
}
