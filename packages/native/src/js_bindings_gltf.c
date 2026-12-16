#include "host_internal.h"

typedef struct JsGltfExternalBuffers {
  PartsAndPatternsGltfExternalBuffer *entries;
  JSValue *ab_refs;
  const char **uris;
  size_t count;
} JsGltfExternalBuffers;

static void free_js_gltf_external_buffers(JSContext *ctx, JsGltfExternalBuffers *bufs) {
  if (!bufs) return;
  for (size_t i = 0; i < bufs->count; i++) {
    if (bufs->uris && bufs->uris[i]) {
      JS_FreeCString(ctx, bufs->uris[i]);
    }
    if (bufs->ab_refs && !JS_IsUndefined(bufs->ab_refs[i])) {
      JS_FreeValue(ctx, bufs->ab_refs[i]);
    }
  }
  free(bufs->entries);
  free(bufs->ab_refs);
  free(bufs->uris);
  memset(bufs, 0, sizeof(*bufs));
}

static bool extract_js_gltf_external_buffers(
  JSContext *ctx,
  JSValueConst val,
  JsGltfExternalBuffers *out
) {
  memset(out, 0, sizeof(*out));
  if (JS_IsUndefined(val) || JS_IsNull(val)) {
    return true;
  }
  if (!JS_IsObject(val)) {
    JS_ThrowTypeError(ctx, "externalBuffers must be an object mapping URI to Uint8Array");
    return false;
  }

  JSPropertyEnum *props = NULL;
  uint32_t prop_count = 0;
  if (JS_GetOwnPropertyNames(ctx, &props, &prop_count, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    return false;
  }
  if (prop_count == 0) {
    JS_FreePropertyEnum(ctx, props, prop_count);
    return true;
  }

  out->entries = (PartsAndPatternsGltfExternalBuffer *)calloc(prop_count, sizeof(PartsAndPatternsGltfExternalBuffer));
  out->ab_refs = (JSValue *)calloc(prop_count, sizeof(JSValue));
  out->uris = (const char **)calloc(prop_count, sizeof(const char *));
  if (!out->entries || !out->ab_refs || !out->uris) {
    JS_FreePropertyEnum(ctx, props, prop_count);
    free_js_gltf_external_buffers(ctx, out);
    JS_ThrowOutOfMemory(ctx);
    return false;
  }
  for (uint32_t i = 0; i < prop_count; i++) {
    out->ab_refs[i] = JS_UNDEFINED;
  }
  out->count = prop_count;

  for (uint32_t i = 0; i < prop_count; i++) {
    const char *uri = JS_AtomToCString(ctx, props[i].atom);
    if (!uri) {
      JS_FreePropertyEnum(ctx, props, prop_count);
      free_js_gltf_external_buffers(ctx, out);
      return false;
    }
    out->uris[i] = uri;

    JSValue prop_val = JS_GetProperty(ctx, val, props[i].atom);
    if (JS_IsException(prop_val)) {
      JS_FreePropertyEnum(ctx, props, prop_count);
      free_js_gltf_external_buffers(ctx, out);
      return false;
    }

    size_t blen = 0;
    const uint8_t *bptr = get_u8_view(ctx, prop_val, &out->ab_refs[i], &blen);
    JS_FreeValue(ctx, prop_val);
    if (!bptr) {
      JS_FreePropertyEnum(ctx, props, prop_count);
      free_js_gltf_external_buffers(ctx, out);
      return false;
    }

    out->entries[i].uri = uri;
    out->entries[i].bytes = bptr;
    out->entries[i].byte_len = blen;
  }

  JS_FreePropertyEnum(ctx, props, prop_count);
  return true;
}

static JSValue make_js_parsed_mesh(JSContext *ctx, const PartsAndPatternsParsedMesh *parsed) {
  JSValue pos = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->positions, parsed->vertex_count * 3 * sizeof(float));
  if (JS_IsException(pos)) return pos;
  JSValue norm = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->normals, parsed->vertex_count * 3 * sizeof(float));
  if (JS_IsException(norm)) { JS_FreeValue(ctx, pos); return norm; }
  JSValue uv = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->uvs, parsed->vertex_count * 2 * sizeof(float));
  if (JS_IsException(uv)) { JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); return uv; }
  JSValue tan = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, parsed->tangents, parsed->vertex_count * 4 * sizeof(float));
  if (JS_IsException(tan)) { JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); JS_FreeValue(ctx, uv); return tan; }
  JSValue idx = make_typed_array_enum(ctx, JS_TYPED_ARRAY_UINT32, parsed->indices, parsed->index_count * sizeof(uint32_t));
  if (JS_IsException(idx)) {
    JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); JS_FreeValue(ctx, uv); JS_FreeValue(ctx, tan);
    return idx;
  }

  JSValue obj = JS_NewObject(ctx);
  if (JS_IsException(obj)) {
    JS_FreeValue(ctx, pos); JS_FreeValue(ctx, norm); JS_FreeValue(ctx, uv); JS_FreeValue(ctx, tan); JS_FreeValue(ctx, idx);
    return obj;
  }
  JS_SetPropertyStr(ctx, obj, "positions", pos);
  JS_SetPropertyStr(ctx, obj, "normals", norm);
  JS_SetPropertyStr(ctx, obj, "uvs", uv);
  JS_SetPropertyStr(ctx, obj, "tangents", tan);
  JS_SetPropertyStr(ctx, obj, "indices", idx);
  if (parsed->target_count) {
    static const char *names[PP_MORPH_CHANNELS] = { "positions", "normals", "tangents" };
    JSValue targets = JS_NewArray(ctx);
    if (JS_IsException(targets) || JS_SetPropertyStr(ctx, obj, "morphTargets", targets) < 0) goto fail;
    for (size_t i = 0; i < parsed->target_count; i++) {
      JSValue target = JS_NewObject(ctx);
      if (JS_IsException(target) || JS_SetPropertyUint32(ctx, targets, (uint32_t)i, target) < 0) goto fail;
      for (int c = 0; c < PP_MORPH_CHANNELS; c++) {
        const float *delta = parsed->targets[i].deltas[c];
        if (!delta) continue;
        JSValue values = make_typed_array_enum(ctx, JS_TYPED_ARRAY_FLOAT32, delta, parsed->vertex_count * 3 * sizeof(float));
        if (JS_IsException(values) || JS_SetPropertyStr(ctx, target, names[c], values) < 0) goto fail;
      }
    }
  }
  JS_SetPropertyStr(ctx, obj, "materialIndex", JS_NewInt32(ctx, parsed->material_index));
  return obj;
fail:
  JS_FreeValue(ctx, obj);
  return JS_EXCEPTION;
}

static JSValue make_js_float_array(JSContext *ctx, const float *vals, size_t count) {
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  for (size_t i = 0; i < count; i++) {
    JS_SetPropertyUint32(ctx, arr, (uint32_t)i, JS_NewFloat64(ctx, (double)vals[i]));
  }
  return arr;
}

static JSValue make_js_u32_array(JSContext *ctx, const uint32_t *vals, size_t count) {
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return arr;
  for (size_t i = 0; i < count; i++) {
    JS_SetPropertyUint32(ctx, arr, (uint32_t)i, JS_NewUint32(ctx, vals[i]));
  }
  return arr;
}

static JSValue js_gltf_parse_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "gltf.parseMesh requires (bytes, meshIndex?, primitiveIndex?, externalBuffers?)");
  uint32_t mesh_index = 0;
  if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
    if (JS_ToUint32(ctx, &mesh_index, argv[1]) != 0) return JS_EXCEPTION;
  }
  int32_t primitive_index = -1;
  if (argc >= 3 && !JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
    if (JS_ToInt32(ctx, &primitive_index, argv[2]) != 0) return JS_EXCEPTION;
  }
  JsGltfExternalBuffers ext_bufs;
  memset(&ext_bufs, 0, sizeof(ext_bufs));
  if (argc >= 4 && !extract_js_gltf_external_buffers(ctx, argv[3], &ext_bufs)) {
    return JS_EXCEPTION;
  }

  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[0], &ab, &len);
  if (!bytes || len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    free_js_gltf_external_buffers(ctx, &ext_bufs);
    if (!bytes) return JS_EXCEPTION;
    return JS_ThrowTypeError(ctx, "Expected non-empty Uint8Array");
  }

  PartsAndPatternsParsedMesh parsed;
  char err[256] = { 0 };
  bool ok = parts_and_patterns_gltf_parse_mesh_ex(
    bytes,
    len,
    mesh_index,
    primitive_index,
    ext_bufs.entries,
    ext_bufs.count,
    &parsed,
    err,
    sizeof(err)
  );
  JS_FreeValue(ctx, ab);
  free_js_gltf_external_buffers(ctx, &ext_bufs);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "glTF parse error: %s", err);
  }

  JSValue obj = make_js_parsed_mesh(ctx, &parsed);
  parts_and_patterns_parsed_mesh_free(&parsed);
  return obj;
}

static JSValue js_gltf_parse_scene(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_ThrowTypeError(ctx, "gltf.parseScene requires (bytes, externalBuffers?)");

  JsGltfExternalBuffers ext_bufs;
  memset(&ext_bufs, 0, sizeof(ext_bufs));
  if (argc >= 2 && !extract_js_gltf_external_buffers(ctx, argv[1], &ext_bufs)) {
    return JS_EXCEPTION;
  }

  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *bytes = get_u8_view(ctx, argv[0], &ab, &len);
  if (!bytes || len == 0) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    free_js_gltf_external_buffers(ctx, &ext_bufs);
    if (!bytes) return JS_EXCEPTION;
    return JS_ThrowTypeError(ctx, "Expected non-empty Uint8Array");
  }

  PartsAndPatternsParsedGltf parsed;
  char err[256] = { 0 };
  bool ok = parts_and_patterns_gltf_parse_scene(
    bytes,
    len,
    ext_bufs.entries,
    ext_bufs.count,
    &parsed,
    err,
    sizeof(err)
  );
  JS_FreeValue(ctx, ab);
  free_js_gltf_external_buffers(ctx, &ext_bufs);
  if (!ok) {
    return JS_ThrowInternalError(ctx, "glTF scene parse error: %s", err);
  }

  JSValue root = JS_NewObject(ctx);
  if (JS_IsException(root)) {
    parts_and_patterns_parsed_gltf_free(&parsed);
    return root;
  }
  JS_SetPropertyStr(ctx, root, "defaultSceneIndex", JS_NewInt32(ctx, parsed.default_scene_index));

  JSValue meshes_arr = JS_NewArray(ctx);
  for (size_t m = 0; m < parsed.mesh_count; m++) {
    const PartsAndPatternsGltfMesh *mesh = &parsed.meshes[m];
    JSValue m_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, m_obj, "name", JS_NewString(ctx, mesh->name ? mesh->name : ""));
    JSValue prims_arr = JS_NewArray(ctx);
    for (size_t p = 0; p < mesh->primitive_count; p++) {
      JSValue p_obj = make_js_parsed_mesh(ctx, &mesh->primitives[p]);
      if (JS_IsException(p_obj)) {
        JS_FreeValue(ctx, prims_arr);
        JS_FreeValue(ctx, m_obj);
        JS_FreeValue(ctx, meshes_arr);
        JS_FreeValue(ctx, root);
        parts_and_patterns_parsed_gltf_free(&parsed);
        return p_obj;
      }
      JS_SetPropertyUint32(ctx, prims_arr, (uint32_t)p, p_obj);
    }
    JS_SetPropertyStr(ctx, m_obj, "primitives", prims_arr);
    JS_SetPropertyUint32(ctx, meshes_arr, (uint32_t)m, m_obj);
  }
  JS_SetPropertyStr(ctx, root, "meshes", meshes_arr);

  JSValue mats_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.material_count; i++) {
    const PartsAndPatternsGltfMaterial *mat = &parsed.materials[i];
    JSValue mat_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, mat_obj, "name", JS_NewString(ctx, mat->name ? mat->name : ""));
    JS_SetPropertyStr(ctx, mat_obj, "baseColorFactor", make_js_float_array(ctx, mat->base_color_factor, 4));
    JS_SetPropertyStr(ctx, mat_obj, "emissiveFactor", make_js_float_array(ctx, mat->emissive_factor, 3));
    JS_SetPropertyStr(ctx, mat_obj, "metallicFactor", JS_NewFloat64(ctx, (double)mat->metallic_factor));
    JS_SetPropertyStr(ctx, mat_obj, "roughnessFactor", JS_NewFloat64(ctx, (double)mat->roughness_factor));
    const char *alpha_str = "opaque";
    if (mat->alpha_mode == PARTS_AND_PATTERNS_GLTF_ALPHA_MASK) alpha_str = "mask";
    else if (mat->alpha_mode == PARTS_AND_PATTERNS_GLTF_ALPHA_BLEND) alpha_str = "blend";
    JS_SetPropertyStr(ctx, mat_obj, "alphaMode", JS_NewString(ctx, alpha_str));
    JS_SetPropertyStr(ctx, mat_obj, "alphaCutoff", JS_NewFloat64(ctx, (double)mat->alpha_cutoff));
    JS_SetPropertyStr(ctx, mat_obj, "normalScale", JS_NewFloat64(ctx, (double)mat->normal_scale));
    JS_SetPropertyStr(ctx, mat_obj, "occlusionStrength", JS_NewFloat64(ctx, (double)mat->occlusion_strength));
    JS_SetPropertyStr(ctx, mat_obj, "doubleSided", JS_NewBool(ctx, mat->double_sided));
    JS_SetPropertyStr(ctx, mat_obj, "unlit", JS_NewBool(ctx, mat->unlit));
    JS_SetPropertyStr(ctx, mat_obj, "baseColorImageIndex", JS_NewInt32(ctx, mat->base_color_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "metallicRoughnessImageIndex", JS_NewInt32(ctx, mat->metallic_roughness_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "normalImageIndex", JS_NewInt32(ctx, mat->normal_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "occlusionImageIndex", JS_NewInt32(ctx, mat->occlusion_image_index));
    JS_SetPropertyStr(ctx, mat_obj, "emissiveImageIndex", JS_NewInt32(ctx, mat->emissive_image_index));
    JS_SetPropertyUint32(ctx, mats_arr, (uint32_t)i, mat_obj);
  }
  JS_SetPropertyStr(ctx, root, "materials", mats_arr);

  JSValue imgs_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.image_count; i++) {
    const PartsAndPatternsGltfImage *img = &parsed.images[i];
    JSValue img_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, img_obj, "name", JS_NewString(ctx, img->name ? img->name : ""));
    JS_SetPropertyStr(ctx, img_obj, "uri", img->uri ? JS_NewString(ctx, img->uri) : JS_NULL);
    JS_SetPropertyStr(ctx, img_obj, "mimeType", img->mime_type ? JS_NewString(ctx, img->mime_type) : JS_NULL);
    if (img->bytes && img->byte_len > 0) {
      JSValue b_arr = make_uint8_array(ctx, img->bytes, img->byte_len);
      if (JS_IsException(b_arr)) {
        JS_FreeValue(ctx, img_obj);
        JS_FreeValue(ctx, imgs_arr);
        JS_FreeValue(ctx, root);
        parts_and_patterns_parsed_gltf_free(&parsed);
        return b_arr;
      }
      JS_SetPropertyStr(ctx, img_obj, "bytes", b_arr);
    } else {
      JS_SetPropertyStr(ctx, img_obj, "bytes", JS_NULL);
    }
    JS_SetPropertyUint32(ctx, imgs_arr, (uint32_t)i, img_obj);
  }
  JS_SetPropertyStr(ctx, root, "images", imgs_arr);

  JSValue nodes_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.node_count; i++) {
    const PartsAndPatternsGltfNode *node = &parsed.nodes[i];
    JSValue node_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, node_obj, "name", JS_NewString(ctx, node->name ? node->name : ""));
    JS_SetPropertyStr(ctx, node_obj, "parentIndex", JS_NewInt32(ctx, node->parent_index));
    JS_SetPropertyStr(ctx, node_obj, "meshIndex", JS_NewInt32(ctx, node->mesh_index));
    JS_SetPropertyStr(ctx, node_obj, "translation", make_js_float_array(ctx, node->translation, 3));
    JS_SetPropertyStr(ctx, node_obj, "rotation", make_js_float_array(ctx, node->rotation, 4));
    JS_SetPropertyStr(ctx, node_obj, "scale", make_js_float_array(ctx, node->scale, 3));
    JS_SetPropertyStr(ctx, node_obj, "children", make_js_u32_array(ctx, node->children, node->child_count));
    JS_SetPropertyUint32(ctx, nodes_arr, (uint32_t)i, node_obj);
  }
  JS_SetPropertyStr(ctx, root, "nodes", nodes_arr);

  JSValue scenes_arr = JS_NewArray(ctx);
  for (size_t i = 0; i < parsed.scene_count; i++) {
    const PartsAndPatternsGltfSceneDef *sc = &parsed.scenes[i];
    JSValue sc_obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, sc_obj, "name", JS_NewString(ctx, sc->name ? sc->name : ""));
    JS_SetPropertyStr(ctx, sc_obj, "rootNodes", make_js_u32_array(ctx, sc->root_nodes, sc->root_node_count));
    JS_SetPropertyUint32(ctx, scenes_arr, (uint32_t)i, sc_obj);
  }
  JS_SetPropertyStr(ctx, root, "scenes", scenes_arr);

  parts_and_patterns_parsed_gltf_free(&parsed);
  return root;
}

void install_gltf_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue gltf_obj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, gltf_obj, "parseMesh", JS_NewCFunction(ctx, js_gltf_parse_mesh, "parseMesh", 4));
  JS_SetPropertyStr(ctx, gltf_obj, "parseScene", JS_NewCFunction(ctx, js_gltf_parse_scene, "parseScene", 2));
  JS_SetPropertyStr(ctx, host_obj, "gltf", gltf_obj);
}
