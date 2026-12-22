#include "host_internal.h"
#include "gpu_profile.h"

static JSValue js_gpu_begin_uploads(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_gpu_begin_uploads());
}

static JSValue js_gpu_end_uploads(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  return JS_NewBool(ctx, parts_and_patterns_gpu_end_uploads(argc && JS_ToBool(ctx, argv[0]) > 0));
}

static JSValue js_gpu_create_target(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  uint32_t id, w, h;
  if (argc < 3) return JS_FALSE;
  if (JS_ToUint32(ctx, &id, argv[0]) || JS_ToUint32(ctx, &w, argv[1]) || JS_ToUint32(ctx, &h, argv[2])) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_gpu_create_render_texture(id, w, h));
}

static JSValue js_gpu_set_target(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  uint32_t id;
  if (!argc) return JS_FALSE;
  if (JS_ToUint32(ctx, &id, argv[0])) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_gpu_set_camera_target(id));
}

static JSValue js_gpu_upload_texture(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_FALSE;
  uint32_t tex_id = 0, w = 0, h = 0;
  if (JS_ToUint32(ctx, &tex_id, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToUint32(ctx, &w, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToUint32(ctx, &h, argv[2]) != 0) return JS_EXCEPTION;
  JSValue ab = JS_UNDEFINED;
  size_t len = 0;
  const uint8_t *pixels = get_u8_view(ctx, argv[3], &ab, &len);
  if (!pixels) return JS_EXCEPTION;
  if (w == 0 || h == 0 || (uint64_t)w * (uint64_t)h * 4 > (uint64_t)len) {
    if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
    return JS_FALSE;
  }
  bool ok = parts_and_patterns_gpu_upload_texture(tex_id, w, h, pixels);
  if (!JS_IsUndefined(ab)) JS_FreeValue(ctx, ab);
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_is_available(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val; (void)argc; (void)argv;
  return JS_NewBool(ctx, parts_and_patterns_gpu_is_available());
}

static JSValue js_gpu_upload_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 3) return JS_FALSE;
  uint32_t mesh_id = 0;
  if (JS_ToUint32(ctx, &mesh_id, argv[0]) != 0) return JS_EXCEPTION;
  JSValue v_ab = JS_UNDEFINED, i_ab = JS_UNDEFINED;
  size_t v_count = 0, i_count = 0;
  const float *verts = get_f32_view(ctx, argv[1], &v_ab, &v_count);
  if (!verts) return JS_EXCEPTION;
  const uint32_t *indices = get_u32_view(ctx, argv[2], &i_ab, &i_count);
  if (!indices) {
    if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
    return JS_EXCEPTION;
  }
  JSValue skin_ref = JS_UNDEFINED;
  size_t skin_count = 0;
  bool has_skin = argc > 3 && !JS_IsUndefined(argv[3]);
  const float *skin = has_skin ? get_f32_view(ctx, argv[3], &skin_ref, &skin_count) : NULL;
  bool ok = (!has_skin || (skin && skin_count == v_count)) &&
            parts_and_patterns_gpu_upload_skinned(mesh_id, verts, v_count, indices, i_count, skin);
  JS_FreeValue(ctx, skin_ref);
  if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
  if (!JS_IsUndefined(i_ab)) JS_FreeValue(ctx, i_ab);
  if (has_skin && !skin) return JS_EXCEPTION;
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_delete_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  uint32_t mesh_id = 0;
  if (JS_ToUint32(ctx, &mesh_id, argv[0]) != 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_gpu_delete_mesh(mesh_id));
}

static JSValue js_gpu_delete_texture(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_FALSE;
  uint32_t tex_id = 0;
  if (JS_ToUint32(ctx, &tex_id, argv[0]) != 0) return JS_EXCEPTION;
  return JS_NewBool(ctx, parts_and_patterns_gpu_delete_texture(tex_id));
}

static JSValue js_gpu_begin_frame(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 8) return JS_FALSE;
  double cr = 0, cg = 0, cb = 0, ca = 1;
  if (JS_ToFloat64(ctx, &cr, argv[0]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &cg, argv[1]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &cb, argv[2]) != 0) return JS_EXCEPTION;
  if (JS_ToFloat64(ctx, &ca, argv[3]) != 0) return JS_EXCEPTION;

  JSValue vp_ab = JS_UNDEFINED, lvp_ab = JS_UNDEFINED, cam_ab = JS_UNDEFINED, light_ab = JS_UNDEFINED;
  size_t vp_n = 0, lvp_n = 0, cam_n = 0, light_n = 0;
  const float *vp = get_f32_view(ctx, argv[4], &vp_ab, &vp_n);
  if (!vp) return JS_EXCEPTION;
  const float *lvp = get_f32_view(ctx, argv[5], &lvp_ab, &lvp_n);
  if (!lvp) {
    if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
    return JS_EXCEPTION;
  }
  const float *cam = get_f32_view(ctx, argv[6], &cam_ab, &cam_n);
  if (!cam) {
    if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
    if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
    return JS_EXCEPTION;
  }
  const float *lights = get_f32_view(ctx, argv[7], &light_ab, &light_n);
  if (!lights) {
    if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
    if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
    if (!JS_IsUndefined(cam_ab)) JS_FreeValue(ctx, cam_ab);
    return JS_EXCEPTION;
  }

  bool ok = false;
  if (vp && lvp && cam && lights && vp_n >= 16 && lvp_n >= 16 && cam_n >= 4 && light_n >= 16) {
    ok = parts_and_patterns_gpu_begin_frame_lights((float)cr, (float)cg, (float)cb, (float)ca, vp, lvp, cam, lights, light_n);
  }
  if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
  if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
  if (!JS_IsUndefined(cam_ab)) JS_FreeValue(ctx, cam_ab);
  if (!JS_IsUndefined(light_ab)) JS_FreeValue(ctx, light_ab);
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_begin_camera(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 9) return JS_FALSE;
  int clear_b = JS_ToBool(ctx, argv[0]);
  if (clear_b < 0) return JS_EXCEPTION;
  double cr = 0, cg = 0, cb = 0, ca = 1;
  if (JS_ToFloat64(ctx, &cr, argv[1]) != 0 ||
      JS_ToFloat64(ctx, &cg, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &cb, argv[3]) != 0 ||
      JS_ToFloat64(ctx, &ca, argv[4]) != 0) {
    return JS_EXCEPTION;
  }

  JSValue vp_ab = JS_UNDEFINED, lvp_ab = JS_UNDEFINED, cam_ab = JS_UNDEFINED, light_ab = JS_UNDEFINED;
  size_t vp_n = 0, lvp_n = 0, cam_n = 0, light_n = 0;
  const float *vp = get_f32_view(ctx, argv[5], &vp_ab, &vp_n);
  const float *lvp = vp ? get_f32_view(ctx, argv[6], &lvp_ab, &lvp_n) : NULL;
  const float *cam = lvp ? get_f32_view(ctx, argv[7], &cam_ab, &cam_n) : NULL;
  const float *lights = cam ? get_f32_view(ctx, argv[8], &light_ab, &light_n) : NULL;

  bool ok = false;
  if (vp && lvp && cam && lights && vp_n >= 16 && lvp_n >= 16 && cam_n >= 4 && light_n >= 16) {
    ok = parts_and_patterns_gpu_begin_camera(clear_b > 0, (float)cr, (float)cg, (float)cb, (float)ca, vp, lvp, cam, lights, light_n);
  }
  if (!JS_IsUndefined(vp_ab)) JS_FreeValue(ctx, vp_ab);
  if (!JS_IsUndefined(lvp_ab)) JS_FreeValue(ctx, lvp_ab);
  if (!JS_IsUndefined(cam_ab)) JS_FreeValue(ctx, cam_ab);
  if (!JS_IsUndefined(light_ab)) JS_FreeValue(ctx, light_ab);
  if (!lights) return JS_EXCEPTION;
  return JS_NewBool(ctx, ok);
}

static JSValue js_gpu_set_temporal_view(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  if (argc < 2) return JS_UNDEFINED;
  JSValue ref = JS_UNDEFINED;
  size_t length = 0;
  const float *data = get_f32_view(ctx, argv[1], &ref, &length);
  if (data && length >= 32) {
    if (length == 54) parts_and_patterns_gpu_set_taa(data);
    else if (argc > 2 && JS_ToBool(ctx, argv[2]) > 0) parts_and_patterns_gpu_set_reactive_view();
    else parts_and_patterns_gpu_set_temporal_view(JS_ToBool(ctx, argv[0]) > 0, data);
  }
  JS_FreeValue(ctx, ref);
  return data ? JS_UNDEFINED : JS_EXCEPTION;
}

static JSValue js_gpu_set_post_fx(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 5) return JS_UNDEFINED;
  double render_scale = 1, bloom_intensity = 0, bloom_threshold = 1, exposure = 1, saturation = 1;
  uint32_t tonemap_mode = PARTS_AND_PATTERNS_TONEMAP_ACES;
  if (JS_ToFloat64(ctx, &bloom_intensity, argv[0]) != 0 ||
      JS_ToFloat64(ctx, &bloom_threshold, argv[1]) != 0 ||
      JS_ToFloat64(ctx, &exposure, argv[2]) != 0 ||
      JS_ToFloat64(ctx, &saturation, argv[3]) != 0 ||
      (argc > 6 && JS_ToFloat64(ctx, &render_scale, argv[6]) != 0) ||
      JS_ToUint32(ctx, &tonemap_mode, argv[4]) != 0) {
    return JS_EXCEPTION;
  }
  parts_and_patterns_gpu_set_render_scale((float)render_scale, argc > 7 && JS_ToBool(ctx, argv[7]) > 0);
  parts_and_patterns_gpu_set_camera_post_fx(
    (float)bloom_intensity,
    (float)bloom_threshold,
    (float)exposure,
    (float)saturation,
    tonemap_mode,
    argc > 5 && JS_ToBool(ctx, argv[5]) > 0
  );
  return JS_UNDEFINED;
}

static JSValue js_gpu_draw_mesh(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 3) return JS_UNDEFINED;
  uint32_t mesh_id = 0;
  uint32_t base_tex_id = 0;
  bool cast_shadows = false;
  uint32_t draw_flags = 0;
  if (JS_ToUint32(ctx, &mesh_id, argv[0]) != 0) return JS_EXCEPTION;
  if (argc >= 4 && !JS_IsUndefined(argv[3]) && !JS_IsNull(argv[3])) {
    if (JS_ToUint32(ctx, &base_tex_id, argv[3]) != 0) return JS_EXCEPTION;
  }
  if (argc >= 5) {
    if (!js_to_bool_checked(ctx, argv[4], &cast_shadows)) return JS_EXCEPTION;
  }
  if (argc >= 6 && !JS_IsUndefined(argv[5]) && !JS_IsNull(argv[5])) {
    if (JS_ToUint32(ctx, &draw_flags, argv[5]) != 0) return JS_EXCEPTION;
  }
  JSValue m_ab = JS_UNDEFINED, mat_ab = JS_UNDEFINED;
  size_t m_n = 0, mat_n = 0;
  const float *model = get_f32_view(ctx, argv[1], &m_ab, &m_n);
  if (!model) return JS_EXCEPTION;
  const float *mat = get_f32_view(ctx, argv[2], &mat_ab, &mat_n);
  if (!mat) {
    if (!JS_IsUndefined(m_ab)) JS_FreeValue(ctx, m_ab);
    return JS_EXCEPTION;
  }
  JSValue result = JS_UNDEFINED;
  if (m_n >= 16 && mat_n >= 12) {
    JSValue pose_ref = JS_UNDEFINED, model_ref = JS_UNDEFINED, history_ref = JS_UNDEFINED;
    size_t length = 0, model_length = 0, history_length = 0;
    const float *previous = NULL, *history = NULL;
    if (argc > 7 && !JS_IsUndefined(argv[7])) {
      previous = get_f32_view(ctx, argv[7], &model_ref, &model_length);
      if (!previous) result = JS_EXCEPTION;
      else if (model_length < 16) result = JS_ThrowRangeError(ctx, "Invalid previous model matrix");
    }
    if (!JS_IsException(result) && argc > 8 && !JS_IsUndefined(argv[8])) {
      history = get_f32_view(ctx, argv[8], &history_ref, &history_length);
      if (!history) result = JS_EXCEPTION;
    }
    if (!JS_IsException(result)) {
      if (argc > 6 && !JS_IsUndefined(argv[6])) {
        const float *pose = get_f32_view(ctx, argv[6], &pose_ref, &length);
        if (!pose) result = JS_EXCEPTION;
        else if (!parts_and_patterns_gpu_draw_skinned_motion(mesh_id, model, mat, mat_n, base_tex_id, cast_shadows,
            draw_flags, pose, length, previous, history, history_length))
          result = JS_ThrowRangeError(ctx, "Invalid mesh, palette, or skinning buffer capacity");
      } else if (previous) {
        parts_and_patterns_gpu_draw_motion_mesh(mesh_id, model, mat, mat_n, base_tex_id, cast_shadows, draw_flags, previous);
      } else {
        parts_and_patterns_gpu_draw_mesh_ex(mesh_id, model, mat, mat_n, base_tex_id, cast_shadows, draw_flags);
      }
    }
    JS_FreeValue(ctx, pose_ref);
    JS_FreeValue(ctx, model_ref);
    JS_FreeValue(ctx, history_ref);
  }
  JS_FreeValue(ctx, m_ab);
  JS_FreeValue(ctx, mat_ab);
  return result;
}

static JSValue js_gpu_draw_sprites(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 4) return JS_ThrowTypeError(ctx, "Expected meshId, count, floats and meta");
  uint32_t mesh_id = 0, count = 0;
  if (JS_ToUint32(ctx, &mesh_id, argv[0]) != 0 || JS_ToUint32(ctx, &count, argv[1]) != 0) {
    return JS_EXCEPTION;
  }
  JSValue f_ab = JS_UNDEFINED, m_ab = JS_UNDEFINED;
  size_t f_n = 0, m_n = 0;
  const float *floats = get_f32_view(ctx, argv[2], &f_ab, &f_n);
  if (!floats) return JS_EXCEPTION;
  const uint32_t *meta = get_u32_view(ctx, argv[3], &m_ab, &m_n);
  if (!meta) {
    JS_FreeValue(ctx, f_ab);
    return JS_EXCEPTION;
  }
  JSValue result = JS_UNDEFINED;
  if (count > f_n / 24 || count > m_n / 2) {
    result = JS_ThrowRangeError(ctx, "Invalid sprite batch buffer lengths");
  } else if (count > 0) {
    parts_and_patterns_gpu_draw_sprites(mesh_id, count, floats, meta);
  }
  JS_FreeValue(ctx, f_ab);
  JS_FreeValue(ctx, m_ab);
  return result;
}

static JSValue js_gpu_draw_meshes(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 7) return JS_ThrowTypeError(ctx, "Expected count, packedFloats, packedMeta, materialCount, materialFloats, materialMeta and shadowsEnabled");
  uint32_t count = 0, material_count = 0;
  bool shadows_enabled = false;
  if (JS_ToUint32(ctx, &count, argv[0]) != 0 ||
      JS_ToUint32(ctx, &material_count, argv[3]) != 0 ||
      !js_to_bool_checked(ctx, argv[6], &shadows_enabled)) {
    return JS_EXCEPTION;
  }
  JSValue refs[4] = { JS_UNDEFINED, JS_UNDEFINED, JS_UNDEFINED, JS_UNDEFINED };
  size_t pf_n = 0, pm_n = 0, mf_n = 0, mm_n = 0;
  JSValue result = JS_EXCEPTION;
  const float *packed_floats = get_f32_view(ctx, argv[1], &refs[0], &pf_n);
  if (!packed_floats) goto done;
  const uint32_t *packed_meta = get_u32_view(ctx, argv[2], &refs[1], &pm_n);
  if (!packed_meta) goto done;
  const float *material_floats = get_f32_view(ctx, argv[4], &refs[2], &mf_n);
  if (!material_floats) goto done;
  const uint32_t *material_meta = get_u32_view(ctx, argv[5], &refs[3], &mm_n);
  if (!material_meta) goto done;

  if (count > pf_n / 20 || count > pm_n / 3 || material_count > mf_n / 24 || material_count > mm_n / 2) {
    result = JS_ThrowRangeError(ctx, "Invalid mesh batch buffer lengths");
    goto done;
  }

  uint32_t tris = 0;
  if (count > 0 && material_count > 0) {
    tris = parts_and_patterns_gpu_draw_meshes(
      count,
      packed_floats,
      packed_meta,
      material_count,
      material_floats,
      material_meta,
      shadows_enabled
    );
  }
  result = JS_NewUint32(ctx, tris);
done:
  for (int i = 0; i < 4; ++i) JS_FreeValue(ctx, refs[i]);
  return result;
}

static JSValue js_gpu_draw_gizmo_lines(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  JSValue v_ab = JS_UNDEFINED;
  size_t v_n = 0;
  const float *verts = get_f32_view(ctx, argv[0], &v_ab, &v_n);
  if (!verts) return JS_EXCEPTION;
  if (v_n >= 14) {
    parts_and_patterns_gpu_draw_gizmo_lines(verts, v_n);
  }
  if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
  return JS_UNDEFINED;
}

static JSValue js_gpu_draw_ui_quads(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)this_val;
  if (argc < 1) return JS_UNDEFINED;
  uint32_t tex_id = 0;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    if (JS_ToUint32(ctx, &tex_id, argv[1]) != 0) return JS_EXCEPTION;
  }
  JSValue v_ab = JS_UNDEFINED;
  size_t v_n = 0;
  const float *verts = get_f32_view(ctx, argv[0], &v_ab, &v_n);
  if (!verts) return JS_EXCEPTION;
  if (v_n >= 24) {
    parts_and_patterns_gpu_draw_ui_quads(verts, v_n, tex_id);
  }
  if (!JS_IsUndefined(v_ab)) JS_FreeValue(ctx, v_ab);
  return JS_UNDEFINED;
}

static JSValue js_gpu_end_frame(JSContext *ctx, JSValueConst this_val, int argc, JSValueConst *argv) {
  (void)ctx; (void)this_val; (void)argc; (void)argv;
  if (!parts_and_patterns_gpu_end_frame()) return JS_FALSE;
  return JS_NewUint32(ctx, parts_and_patterns_gpu_saved_draws());
}

#ifdef PP_VULKAN_TIMESTAMPS
static JSValue js_gpu_profile_request(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  uint32_t frame = 0;
  if (argc && JS_ToUint32(ctx, &frame, argv[0]) < 0) return JS_EXCEPTION;
  pp_profile_request(frame);
  return JS_UNDEFINED;
}

static JSValue js_gpu_profile_poll(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  (void)self;
  const PassResults *r = pp_profile_poll(argc && JS_ToBool(ctx, argv[0]));
  if (!r) return JS_NULL;
  JSValue result = JS_NewObject(ctx);
  if (JS_IsException(result)) return JS_EXCEPTION;
  if (JS_SetPropertyStr(ctx, result, "frame", JS_NewUint32(ctx, r->frame)) < 0) goto fail;
  JSValue passes = JS_NewArray(ctx);
  if (JS_IsException(passes)) goto fail;
  if (JS_SetPropertyStr(ctx, result, "passes", passes) < 0) goto fail;
  for (uint32_t i = 0; i < r->count; i++) {
    JSValue pass = JS_NewObject(ctx);
    if (JS_IsException(pass) || JS_SetPropertyUint32(ctx, passes, i, pass) < 0) goto fail;
    JSValue name = JS_NewString(ctx, r->names[i]);
    if (JS_IsException(name) || JS_SetPropertyStr(ctx, pass, "name", name) < 0 ||
        JS_SetPropertyStr(ctx, pass, "durationMs", JS_NewFloat64(ctx, r->ms[i])) < 0) goto fail;
  }
  return result;
fail:
  JS_FreeValue(ctx, result);
  return JS_EXCEPTION;
}
#endif

void install_gpu_bindings(JSContext *ctx, JSValue host_obj) {
  JSValue gpu_obj = JS_NewObject(ctx);
  install_program_bindings(ctx, gpu_obj);
  JS_SetPropertyStr(ctx, gpu_obj, "beginUploads", JS_NewCFunction(ctx, js_gpu_begin_uploads, "beginUploads", 0));
  JS_SetPropertyStr(ctx, gpu_obj, "endUploads", JS_NewCFunction(ctx, js_gpu_end_uploads, "endUploads", 1));
#ifdef PP_VULKAN_TIMESTAMPS
  JS_SetPropertyStr(ctx, gpu_obj, "profileFrame", JS_NewCFunction(ctx, js_gpu_profile_request, "profileFrame", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "pollProfile", JS_NewCFunction(ctx, js_gpu_profile_poll, "pollProfile", 1));
#endif
  JS_SetPropertyStr(ctx, gpu_obj, "isAvailable", JS_NewCFunction(ctx, js_gpu_is_available, "isAvailable", 0));
  JS_SetPropertyStr(ctx, gpu_obj, "uploadMesh", JS_NewCFunction(ctx, js_gpu_upload_mesh, "uploadMesh", 3));
  JS_SetPropertyStr(ctx, gpu_obj, "createRenderTexture", JS_NewCFunction(ctx, js_gpu_create_target, "createRenderTexture", 3));
  JS_SetPropertyStr(ctx, gpu_obj, "setCameraTarget", JS_NewCFunction(ctx, js_gpu_set_target, "setCameraTarget", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "uploadTexture", JS_NewCFunction(ctx, js_gpu_upload_texture, "uploadTexture", 4));
  JS_SetPropertyStr(ctx, gpu_obj, "deleteMesh", JS_NewCFunction(ctx, js_gpu_delete_mesh, "deleteMesh", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "deleteTexture", JS_NewCFunction(ctx, js_gpu_delete_texture, "deleteTexture", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "beginFrame", JS_NewCFunction(ctx, js_gpu_begin_frame, "beginFrame", 8));
  JS_SetPropertyStr(ctx, gpu_obj, "beginCamera", JS_NewCFunction(ctx, js_gpu_begin_camera, "beginCamera", 9));
  JS_SetPropertyStr(ctx, gpu_obj, "setTemporalView", JS_NewCFunction(ctx, js_gpu_set_temporal_view, "setTemporalView", 2));
  JS_SetPropertyStr(ctx, gpu_obj, "setPostFx", JS_NewCFunction(ctx, js_gpu_set_post_fx, "setPostFx", 8));
  JS_SetPropertyStr(ctx, gpu_obj, "drawMesh", JS_NewCFunction(ctx, js_gpu_draw_mesh, "drawMesh", 6));
  JS_SetPropertyStr(ctx, gpu_obj, "drawSprites", JS_NewCFunction(ctx, js_gpu_draw_sprites, "drawSprites", 4));
  JS_SetPropertyStr(ctx, gpu_obj, "drawMeshes", JS_NewCFunction(ctx, js_gpu_draw_meshes, "drawMeshes", 7));
  JS_SetPropertyStr(ctx, gpu_obj, "drawGizmoLines", JS_NewCFunction(ctx, js_gpu_draw_gizmo_lines, "drawGizmoLines", 1));
  JS_SetPropertyStr(ctx, gpu_obj, "drawUiQuads", JS_NewCFunction(ctx, js_gpu_draw_ui_quads, "drawUiQuads", 2));
  JS_SetPropertyStr(ctx, gpu_obj, "endFrame", JS_NewCFunction(ctx, js_gpu_end_frame, "endFrame", 0));
  JS_SetPropertyStr(ctx, host_obj, "gpu", gpu_obj);
}
