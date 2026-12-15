#include "parts_and_patterns_plugin_abi.h"
#include "physics_common.h"

#include <box3d/box3d.h>
#include <box3d/collision.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define BODY3D_CREATE_PAYLOAD_BYTES 120u
#define BODY3D_UPDATE_PAYLOAD_BYTES 68u
#define BODY3D_SET_STATE_PAYLOAD_BYTES 56u
#define BODY3D_IMPULSE_PAYLOAD_BYTES 16u
#define BODY3D_SYNC_RECORD_BYTES 56u

typedef struct Physics3DState {
  PhysicsSlotPool pool;
  b3WorldId world_ids[PHYSICS_MAX_WORLDS];
  b3BodyId body_ids[PHYSICS_MAX_BODIES];
  b3ShapeId shape_ids[PHYSICS_MAX_BODIES];
} Physics3DState;

static const PhysicsBatchLayout kBatchLayout3D = {
  .create_payload_bytes = BODY3D_CREATE_PAYLOAD_BYTES,
  .update_payload_bytes = BODY3D_UPDATE_PAYLOAD_BYTES,
  .set_state_payload_bytes = BODY3D_SET_STATE_PAYLOAD_BYTES,
  .impulse_payload_bytes = BODY3D_IMPULSE_PAYLOAD_BYTES,
  .impulse_created_payload_bytes = BODY3D_IMPULSE_PAYLOAD_BYTES
};

static bool is_body_valid_3d(void *ctx, uint32_t slot_idx) {
  Physics3DState *st = (Physics3DState *)ctx;
  return b3Body_IsValid(st->body_ids[slot_idx]);
}

static b3Quat safe_normalize_quat(float qx, float qy, float qz, float qw) {
  if (!isfinite(qx) || !isfinite(qy) || !isfinite(qz) || !isfinite(qw)) {
    return b3Quat_identity;
  }
  return b3NormalizeQuat((b3Quat){ { qx, qy, qz }, qw });
}

static b3ShapeId create_body_shape(
  b3BodyId body_id,
  uint32_t shape_kind,
  float p0,
  float p1,
  float p2,
  float friction,
  float restitution,
  float density,
  bool is_sensor,
  uint32_t cat_bits,
  uint32_t mask_bits
) {
  b3ShapeDef sdef = b3DefaultShapeDef();
  sdef.density = density;
  sdef.baseMaterial.friction = friction;
  sdef.baseMaterial.restitution = restitution;
  sdef.isSensor = is_sensor;
  sdef.enableContactEvents = true;
  sdef.enableSensorEvents = true;
  sdef.filter.categoryBits = (uint64_t)cat_bits;
  sdef.filter.maskBits = (uint64_t)mask_bits;

  if (shape_kind == 1u) {
    b3Sphere sphere = { { 0.0f, 0.0f, 0.0f }, p0 > 0.001f ? p0 : 0.5f };
    return b3CreateSphereShape(body_id, &sdef, &sphere);
  } else if (shape_kind == 2u) {
    float radius = p0 > 0.001f ? p0 : 0.25f;
    float half_h = p1 > 0.001f ? p1 : 0.5f;
    b3Capsule cap = { { 0.0f, -half_h, 0.0f }, { 0.0f, half_h, 0.0f }, radius };
    return b3CreateCapsuleShape(body_id, &sdef, &cap);
  } else {
    b3BoxHull box = b3MakeBoxHull(
      p0 > 0.001f ? p0 : 0.5f,
      p1 > 0.001f ? p1 : 0.5f,
      p2 > 0.001f ? p2 : 0.5f
    );
    return b3CreateHullShape(body_id, &sdef, &box.base);
  }
}

static int exec_create_body(
  Physics3DState *st,
  uint32_t world_idx,
  const uint8_t *payload,
  uint32_t *out_handle
) {
  /* Payload layout (120 bytes, starting at entityId):
     0: f64 entityId
     8: u32 bodyType (0=static, 1=kinematic, 2=dynamic)
     12: f32 px, 16: f32 py, 20: f32 pz
     24: f32 qx, 28: f32 qy, 32: f32 qz, 36: f32 qw
     40: f32 vx, 44: f32 vy, 48: f32 vz
     52: f32 avx, 56: f32 avy, 60: f32 avz
     64: u32 lockRotation
     68: f32 linearDamping, 72: f32 angularDamping, 76: f32 gravityScale
     80: u32 shapeKind (0=box, 1=sphere, 2=capsule)
     84: f32 p0, 88: f32 p1, 92: f32 p2
     96: f32 friction, 100: f32 restitution, 104: f32 density
     108: u32 isSensor, 112: u32 categoryBits, 116: u32 maskBits */
  double entity_d = physics_rd_f64(payload + 0);
  uint32_t btype = physics_rd_u32(payload + 8);
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_alloc_body(
    &st->pool,
    world_idx,
    (uint64_t)entity_d,
    btype,
    &slot_idx
  );
  if (!meta) return ERR_CAPACITY_EXCEEDED;

  float px = physics_rd_f32(payload + 12);
  float py = physics_rd_f32(payload + 16);
  float pz = physics_rd_f32(payload + 20);
  float qx = physics_rd_f32(payload + 24);
  float qy = physics_rd_f32(payload + 28);
  float qz = physics_rd_f32(payload + 32);
  float qw = physics_rd_f32(payload + 36);
  float vx = physics_rd_f32(payload + 40);
  float vy = physics_rd_f32(payload + 44);
  float vz = physics_rd_f32(payload + 48);
  float avx = physics_rd_f32(payload + 52);
  float avy = physics_rd_f32(payload + 56);
  float avz = physics_rd_f32(payload + 60);
  uint32_t lock_rot = physics_rd_u32(payload + 64);
  float lin_damp = physics_rd_f32(payload + 68);
  float ang_damp = physics_rd_f32(payload + 72);
  float grav_scale = physics_rd_f32(payload + 76);
  uint32_t shape_kind = physics_rd_u32(payload + 80);
  float p0 = physics_rd_f32(payload + 84);
  float p1 = physics_rd_f32(payload + 88);
  float p2 = physics_rd_f32(payload + 92);
  float friction = physics_rd_f32(payload + 96);
  float restitution = physics_rd_f32(payload + 100);
  float density = physics_rd_f32(payload + 104);
  uint32_t is_sensor = physics_rd_u32(payload + 108);
  uint32_t cat_bits = physics_rd_u32(payload + 112);
  uint32_t mask_bits = physics_rd_u32(payload + 116);

  b3BodyDef bdef = b3DefaultBodyDef();
  bdef.type = btype == 0u ? b3_staticBody : (btype == 1u ? b3_kinematicBody : b3_dynamicBody);
  bdef.position = (b3Pos){ px, py, pz };
  bdef.rotation = safe_normalize_quat(qx, qy, qz, qw);
  bdef.linearVelocity = (b3Vec3){ vx, vy, vz };
  bdef.angularVelocity = (b3Vec3){ avx, avy, avz };
  bdef.linearDamping = lin_damp;
  bdef.angularDamping = ang_damp;
  bdef.gravityScale = grav_scale;
  bdef.isBullet = (lock_rot & 2u) != 0u;
  if ((lock_rot & 1u) != 0u) {
    bdef.motionLocks.angularX = true;
    bdef.motionLocks.angularY = true;
    bdef.motionLocks.angularZ = true;
  }
  bdef.userData = meta;

  b3BodyId body_id = b3CreateBody(st->world_ids[world_idx], &bdef);
  b3ShapeId shape_id = create_body_shape(
    body_id,
    shape_kind,
    p0,
    p1,
    p2,
    friction,
    restitution,
    density,
    is_sensor != 0u,
    cat_bits,
    mask_bits
  );

  st->body_ids[slot_idx] = body_id;
  st->shape_ids[slot_idx] = shape_id;
  *out_handle = meta->handle;
  return 0;
}

static int exec_destroy_body(Physics3DState *st, uint32_t world_idx, uint32_t handle) {
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta) return 0;
  if (meta->world_slot != world_idx) return ERR_INVALID_HANDLE;

  bool flushed_ok = true;
  if (meta->world_slot < PHYSICS_MAX_WORLDS && st->pool.worlds[meta->world_slot].active) {
    flushed_ok = physics_flush_body_pairs(&st->pool.worlds[meta->world_slot], meta->handle);
  }
  if (b3Body_IsValid(st->body_ids[slot_idx])) {
    b3DestroyBody(st->body_ids[slot_idx]);
  }
  st->body_ids[slot_idx] = b3_nullBodyId;
  st->shape_ids[slot_idx] = b3_nullShapeId;
  physics_pool_free_body(&st->pool, slot_idx);
  return flushed_ok ? 0 : ERR_OUT_OF_MEMORY;
}

static int exec_set_body_state(Physics3DState *st, uint32_t world_idx, const uint8_t *payload) {
  uint32_t handle = physics_rd_u32(payload + 0);
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;

  b3Pos pos = { physics_rd_f32(payload + 4), physics_rd_f32(payload + 8), physics_rd_f32(payload + 12) };
  b3Quat rot = safe_normalize_quat(
    physics_rd_f32(payload + 16),
    physics_rd_f32(payload + 20),
    physics_rd_f32(payload + 24),
    physics_rd_f32(payload + 28)
  );
  b3Vec3 vel = { physics_rd_f32(payload + 32), physics_rd_f32(payload + 36), physics_rd_f32(payload + 40) };
  b3Vec3 avel = { physics_rd_f32(payload + 44), physics_rd_f32(payload + 48), physics_rd_f32(payload + 52) };
  b3BodyId bid = st->body_ids[slot_idx];
  b3Body_SetTransform(bid, pos, rot);
  b3Body_SetLinearVelocity(bid, vel);
  b3Body_SetAngularVelocity(bid, avel);
  if (meta->body_type != 0u) {
    b3Body_SetAwake(bid, true);
  }
  return 0;
}

static int exec_update_body(Physics3DState *st, uint32_t world_idx, const uint8_t *payload) {
  uint32_t handle = physics_rd_u32(payload + 0);
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;

  uint32_t btype = physics_rd_u32(payload + 4);
  uint32_t lock_rot = physics_rd_u32(payload + 8);
  float lin_damp = physics_rd_f32(payload + 12);
  float ang_damp = physics_rd_f32(payload + 16);
  float grav_scale = physics_rd_f32(payload + 20);
  uint32_t shape_kind = physics_rd_u32(payload + 24);
  float p0 = physics_rd_f32(payload + 28);
  float p1 = physics_rd_f32(payload + 32);
  float p2 = physics_rd_f32(payload + 36);
  float friction = physics_rd_f32(payload + 40);
  float restitution = physics_rd_f32(payload + 44);
  float density = physics_rd_f32(payload + 48);
  uint32_t is_sensor = physics_rd_u32(payload + 52);
  uint32_t cat_bits = physics_rd_u32(payload + 56);
  uint32_t mask_bits = physics_rd_u32(payload + 60);
  uint32_t recreate_shape = physics_rd_u32(payload + 64);

  b3BodyId bid = st->body_ids[slot_idx];
  meta->body_type = btype;
  b3Body_SetType(bid, btype == 0u ? b3_staticBody : (btype == 1u ? b3_kinematicBody : b3_dynamicBody));
  b3MotionLocks locks = b3Body_GetMotionLocks(bid);
  locks.angularX = (lock_rot & 1u) != 0u;
  locks.angularY = (lock_rot & 1u) != 0u;
  locks.angularZ = (lock_rot & 1u) != 0u;
  b3Body_SetMotionLocks(bid, locks);
  b3Body_SetBullet(bid, (lock_rot & 2u) != 0u);
  b3Body_SetLinearDamping(bid, lin_damp);
  b3Body_SetAngularDamping(bid, ang_damp);
  b3Body_SetGravityScale(bid, grav_scale);

  bool flushed_ok = true;
  if (recreate_shape != 0u || !b3Shape_IsValid(st->shape_ids[slot_idx])) {
    if (meta->world_slot < PHYSICS_MAX_WORLDS && st->pool.worlds[meta->world_slot].active) {
      flushed_ok = physics_flush_body_pairs(&st->pool.worlds[meta->world_slot], meta->handle);
    }
    if (b3Shape_IsValid(st->shape_ids[slot_idx])) {
      b3DestroyShape(st->shape_ids[slot_idx], false);
    }
    st->shape_ids[slot_idx] = create_body_shape(
      bid,
      shape_kind,
      p0,
      p1,
      p2,
      friction,
      restitution,
      density,
      is_sensor != 0u,
      cat_bits,
      mask_bits
    );
  } else {
    b3ShapeId sid = st->shape_ids[slot_idx];
    b3Shape_SetFriction(sid, friction);
    b3Shape_SetRestitution(sid, restitution);
    b3Shape_SetDensity(sid, density, true);
    b3Filter filter = b3Shape_GetFilter(sid);
    filter.categoryBits = (uint64_t)cat_bits;
    filter.maskBits = (uint64_t)mask_bits;
    b3Shape_SetFilter(sid, filter, true);
  }

  if (btype == 2u) {
    b3Body_SetAwake(bid, true);
  }
  return flushed_ok ? 0 : ERR_OUT_OF_MEMORY;
}

static int exec_apply_impulse(Physics3DState *st, uint32_t world_idx, uint32_t handle, float ix, float iy, float iz) {
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
  b3Body_ApplyLinearImpulseToCenter(st->body_ids[slot_idx], (b3Vec3){ ix, iy, iz }, true);
  return 0;
}

static int exec_batch_commands(
  Physics3DState *st,
  uint32_t world_idx,
  const uint8_t *in_bytes,
  uint32_t cmd_count,
  uint32_t *out_created_count
) {
  PhysicsWorldMeta *w = &st->pool.worlds[world_idx];
  size_t cursor = PHYSICS_BATCH_HEADER_BYTES;
  uint32_t created = 0u;

  for (uint32_t i = 0; i < cmd_count; i++) {
    uint32_t kind = physics_rd_u32(in_bytes + cursor);
    cursor += 4u;
    int rc = 0;

    switch (kind) {
      case BATCH_CMD_CREATE_BODY: {
        uint32_t handle = 0u;
        rc = exec_create_body(st, world_idx, in_bytes + cursor, &handle);
        if (rc < 0) return rc;
        w->batch_created_handles[created++] = handle;
        cursor += BODY3D_CREATE_PAYLOAD_BYTES;
        break;
      }

      case BATCH_CMD_DESTROY_BODY: {
        uint32_t handle = physics_rd_u32(in_bytes + cursor);
        rc = exec_destroy_body(st, world_idx, handle);
        if (rc < 0) return rc;
        cursor += 4u;
        break;
      }

      case BATCH_CMD_UPDATE_BODY: {
        rc = exec_update_body(st, world_idx, in_bytes + cursor);
        if (rc < 0) return rc;
        cursor += BODY3D_UPDATE_PAYLOAD_BYTES;
        break;
      }

      case BATCH_CMD_SET_BODY_STATE: {
        rc = exec_set_body_state(st, world_idx, in_bytes + cursor);
        if (rc < 0) return rc;
        cursor += BODY3D_SET_STATE_PAYLOAD_BYTES;
        break;
      }

      case BATCH_CMD_APPLY_IMPULSE: {
        uint32_t handle = physics_rd_u32(in_bytes + cursor);
        float ix = physics_rd_f32(in_bytes + cursor + 4u);
        float iy = physics_rd_f32(in_bytes + cursor + 8u);
        float iz = physics_rd_f32(in_bytes + cursor + 12u);
        rc = exec_apply_impulse(st, world_idx, handle, ix, iy, iz);
        if (rc < 0) return rc;
        cursor += BODY3D_IMPULSE_PAYLOAD_BYTES;
        break;
      }

      case BATCH_CMD_APPLY_IMPULSE_CREATED: {
        uint32_t create_idx = physics_rd_u32(in_bytes + cursor);
        float ix = physics_rd_f32(in_bytes + cursor + 4u);
        float iy = physics_rd_f32(in_bytes + cursor + 8u);
        float iz = physics_rd_f32(in_bytes + cursor + 12u);
        rc = exec_apply_impulse(st, world_idx, w->batch_created_handles[create_idx], ix, iy, iz);
        if (rc < 0) return rc;
        cursor += BODY3D_IMPULSE_PAYLOAD_BYTES;
        break;
      }

      default:
        return ERR_INVALID_ARGS;
    }
  }

  *out_created_count = created;
  return 0;
}

static int exec_step_and_serialize(
  Physics3DState *st,
  uint32_t world_idx,
  float dt,
  uint32_t substeps,
  bool include_created_header,
  uint32_t created_count,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
) {
  PhysicsWorldMeta *w = &st->pool.worlds[world_idx];
  b3WorldId world_id = st->world_ids[world_idx];
  w->pending_step_len = 0u;

  if (dt < 0.0f) dt = 0.0f;
  b3World_Step(world_id, dt, substeps > 0u ? (int)substeps : 4);

  b3BodyEvents be = b3World_GetBodyEvents(world_id);
  uint32_t body_count = 0u;
  for (int i = 0; i < be.moveCount; i++) {
    b3BodyMoveEvent *ev = &be.moveEvents[i];
    PhysicsBodyMeta *meta = (PhysicsBodyMeta *)ev->userData;
    if (!meta || !meta->active || meta->world_slot != world_idx || meta->body_type == 0u) continue;
    if (!b3Body_IsValid(ev->bodyId)) continue;
    body_count++;
  }

  b3ContactEvents ce = b3World_GetContactEvents(world_id);
  b3SensorEvents se = b3World_GetSensorEvents(world_id);

  uint32_t cb_count = 0u;
  for (int i = 0; i < ce.beginCount; i++) {
    if (!b3Shape_IsValid(ce.beginEvents[i].shapeIdA) || !b3Shape_IsValid(ce.beginEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.beginEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.beginEvents[i].shapeIdB));
    if (!a || !b || !a->active || !b->active) continue;
    cb_count++;
  }

  uint32_t valid_ce_count = 0u;
  for (int i = 0; i < ce.endCount; i++) {
    if (!b3Shape_IsValid(ce.endEvents[i].shapeIdA) || !b3Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.endEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.endEvents[i].shapeIdB));
    if (!a || !b || !a->active || !b->active) continue;
    valid_ce_count++;
  }

  uint32_t sb_count = 0u;
  for (int i = 0; i < se.beginCount; i++) {
    if (!b3Shape_IsValid(se.beginEvents[i].sensorShapeId) || !b3Shape_IsValid(se.beginEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.beginEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.beginEvents[i].visitorShapeId));
    if (!a || !b || !a->active || !b->active) continue;
    sb_count++;
  }

  uint32_t valid_se_count = 0u;
  for (int i = 0; i < se.endCount; i++) {
    if (!b3Shape_IsValid(se.endEvents[i].sensorShapeId) || !b3Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.endEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.endEvents[i].visitorShapeId));
    if (!a || !b || !a->active || !b->active) continue;
    valid_se_count++;
  }

  uint32_t total_ce_count = valid_ce_count + (uint32_t)w->pending_contact_end_count;
  uint32_t total_se_count = valid_se_count + (uint32_t)w->pending_sensor_end_count;

  size_t header_bytes = include_created_header ? 24u : 20u;
  size_t created_bytes = include_created_header ? (size_t)created_count * 4u : 0u;
  size_t required = header_bytes
    + created_bytes
    + (size_t)body_count * BODY3D_SYNC_RECORD_BYTES
    + (size_t)cb_count * 44u
    + (size_t)(total_ce_count + sb_count + total_se_count) * 16u;

  bool overflow = false;
  uint8_t *dst = physics_prepare_step_output(w, required, out_bytes, out_cap, &overflow);
  if (!dst) return ERR_OUT_OF_MEMORY;

  size_t cursor = header_bytes;
  if (include_created_header) {
    for (uint32_t i = 0; i < created_count; i++) {
      physics_wr_u32(dst + cursor, w->batch_created_handles[i]);
      cursor += 4u;
    }
  }

  for (int i = 0; i < be.moveCount; i++) {
    b3BodyMoveEvent *ev = &be.moveEvents[i];
    PhysicsBodyMeta *meta = (PhysicsBodyMeta *)ev->userData;
    if (!meta || !meta->active || meta->world_slot != world_idx || meta->body_type == 0u) continue;
    if (!b3Body_IsValid(ev->bodyId)) continue;
    b3Pos pos = ev->transform.p;
    b3Quat rot = ev->transform.q;
    b3Vec3 vel = b3Body_GetLinearVelocity(ev->bodyId);
    b3Vec3 avel = b3Body_GetAngularVelocity(ev->bodyId);
    physics_wr_u32(dst + cursor + 0u, meta->handle);
    physics_wr_f32(dst + cursor + 4u, (float)pos.x);
    physics_wr_f32(dst + cursor + 8u, (float)pos.y);
    physics_wr_f32(dst + cursor + 12u, (float)pos.z);
    physics_wr_f32(dst + cursor + 16u, rot.v.x);
    physics_wr_f32(dst + cursor + 20u, rot.v.y);
    physics_wr_f32(dst + cursor + 24u, rot.v.z);
    physics_wr_f32(dst + cursor + 28u, rot.s);
    physics_wr_f32(dst + cursor + 32u, vel.x);
    physics_wr_f32(dst + cursor + 36u, vel.y);
    physics_wr_f32(dst + cursor + 40u, vel.z);
    physics_wr_f32(dst + cursor + 44u, avel.x);
    physics_wr_f32(dst + cursor + 48u, avel.y);
    physics_wr_f32(dst + cursor + 52u, avel.z);
    cursor += BODY3D_SYNC_RECORD_BYTES;
  }

  for (int i = 0; i < ce.beginCount; i++) {
    if (!b3Shape_IsValid(ce.beginEvents[i].shapeIdA) || !b3Shape_IsValid(ce.beginEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.beginEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.beginEvents[i].shapeIdB));
    if (!a || !b || !a->active || !b->active) continue;
    if (!physics_active_pair_push(
          &w->active_contacts,
          &w->active_contact_count,
          &w->active_contact_cap,
          a->handle,
          b->handle,
          a->entity_id,
          b->entity_id,
          false
        )) {
      return ERR_OUT_OF_MEMORY;
    }
    physics_wr_f64(dst + cursor + 0u, (double)a->entity_id);
    physics_wr_f64(dst + cursor + 8u, (double)b->entity_id);
    float px = 0.0f, py = 0.0f, pz = 0.0f;
    float nx = 0.0f, ny = 1.0f, nz = 0.0f;
    float impulse = 0.0f;
    b3BodyId bodyA = b3Shape_GetBody(ce.beginEvents[i].shapeIdA);
    b3BodyId bodyB = b3Shape_GetBody(ce.beginEvents[i].shapeIdB);
    if (b3Contact_IsValid(ce.beginEvents[i].contactId)) {
      b3ContactData cd = b3Contact_GetData(ce.beginEvents[i].contactId);
      if (cd.manifoldCount > 0 && cd.manifolds && cd.manifolds[0].pointCount > 0) {
        const b3Manifold *m = &cd.manifolds[0];
        nx = m->normal.x;
        ny = m->normal.y;
        nz = m->normal.z;
        b3Pos comA = b3Body_GetWorldCenterOfMass(bodyA);
        for (int k = 0; k < m->pointCount; k++) {
          px += (float)(comA.x + m->points[k].anchorA.x);
          py += (float)(comA.y + m->points[k].anchorA.y);
          pz += (float)(comA.z + m->points[k].anchorA.z);
          impulse += m->points[k].totalNormalImpulse > 0.0f
            ? m->points[k].totalNormalImpulse
            : m->points[k].normalImpulse;
        }
        px /= (float)m->pointCount;
        py /= (float)m->pointCount;
        pz /= (float)m->pointCount;
      } else {
        b3Pos pa = b3Body_GetPosition(bodyA);
        b3Pos pb = b3Body_GetPosition(bodyB);
        px = (float)(0.5 * (pa.x + pb.x));
        py = (float)(0.5 * (pa.y + pb.y));
        pz = (float)(0.5 * (pa.z + pb.z));
      }
    } else {
      b3Pos pa = b3Body_GetPosition(bodyA);
      b3Pos pb = b3Body_GetPosition(bodyB);
      px = (float)(0.5 * (pa.x + pb.x));
      py = (float)(0.5 * (pa.y + pb.y));
      pz = (float)(0.5 * (pa.z + pb.z));
    }
    physics_wr_f32(dst + cursor + 16u, px);
    physics_wr_f32(dst + cursor + 20u, py);
    physics_wr_f32(dst + cursor + 24u, pz);
    physics_wr_f32(dst + cursor + 28u, nx);
    physics_wr_f32(dst + cursor + 32u, ny);
    physics_wr_f32(dst + cursor + 36u, nz);
    physics_wr_f32(dst + cursor + 40u, impulse);
    cursor += 44u;
  }

  for (int i = 0; i < ce.endCount; i++) {
    if (!b3Shape_IsValid(ce.endEvents[i].shapeIdA) || !b3Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.endEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ce.endEvents[i].shapeIdB));
    if (!a || !b || !a->active || !b->active) continue;
    physics_active_pair_remove(w->active_contacts, &w->active_contact_count, a->handle, b->handle, false);
    physics_wr_f64(dst + cursor + 0u, (double)a->entity_id);
    physics_wr_f64(dst + cursor + 8u, (double)b->entity_id);
    cursor += 16u;
  }
  for (size_t i = 0; i < w->pending_contact_end_count; i++) {
    physics_wr_f64(dst + cursor + 0u, (double)w->pending_contact_ends[i].entity_a);
    physics_wr_f64(dst + cursor + 8u, (double)w->pending_contact_ends[i].entity_b);
    cursor += 16u;
  }
  w->pending_contact_end_count = 0u;

  for (int i = 0; i < se.beginCount; i++) {
    if (!b3Shape_IsValid(se.beginEvents[i].sensorShapeId) || !b3Shape_IsValid(se.beginEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.beginEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.beginEvents[i].visitorShapeId));
    if (!a || !b || !a->active || !b->active) continue;
    if (!physics_active_pair_push(
          &w->active_sensors,
          &w->active_sensor_count,
          &w->active_sensor_cap,
          a->handle,
          b->handle,
          a->entity_id,
          b->entity_id,
          true
        )) {
      return ERR_OUT_OF_MEMORY;
    }
    physics_wr_f64(dst + cursor + 0u, (double)a->entity_id);
    physics_wr_f64(dst + cursor + 8u, (double)b->entity_id);
    cursor += 16u;
  }

  for (int i = 0; i < se.endCount; i++) {
    if (!b3Shape_IsValid(se.endEvents[i].sensorShapeId) || !b3Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.endEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(se.endEvents[i].visitorShapeId));
    if (!a || !b || !a->active || !b->active) continue;
    physics_active_pair_remove(w->active_sensors, &w->active_sensor_count, a->handle, b->handle, true);
    physics_wr_f64(dst + cursor + 0u, (double)a->entity_id);
    physics_wr_f64(dst + cursor + 8u, (double)b->entity_id);
    cursor += 16u;
  }
  for (size_t i = 0; i < w->pending_sensor_end_count; i++) {
    physics_wr_f64(dst + cursor + 0u, (double)w->pending_sensor_ends[i].entity_a);
    physics_wr_f64(dst + cursor + 8u, (double)w->pending_sensor_ends[i].entity_b);
    cursor += 16u;
  }
  w->pending_sensor_end_count = 0u;

  if (include_created_header) {
    physics_wr_u32(dst + 0u, created_count);
    physics_wr_u32(dst + 4u, body_count);
    physics_wr_u32(dst + 8u, cb_count);
    physics_wr_u32(dst + 12u, total_ce_count);
    physics_wr_u32(dst + 16u, sb_count);
    physics_wr_u32(dst + 20u, total_se_count);
  } else {
    physics_wr_u32(dst + 0u, body_count);
    physics_wr_u32(dst + 4u, cb_count);
    physics_wr_u32(dst + 8u, total_ce_count);
    physics_wr_u32(dst + 12u, sb_count);
    physics_wr_u32(dst + 16u, total_se_count);
  }

  return physics_finalize_step_output(w, overflow, cursor, out_bytes, out_len);
}

typedef struct RaycastClosest3DCtx {
  bool include_sensors;
  bool hit;
  b3ShapeId shape_id;
  b3Pos point;
  b3Vec3 normal;
  float fraction;
} RaycastClosest3DCtx;

static float raycast_closest_cb(
  b3ShapeId shape_id,
  b3Pos point,
  b3Vec3 normal,
  float fraction,
  uint64_t user_material_id,
  int triangle_index,
  int child_index,
  void *context
) {
  (void)user_material_id;
  (void)triangle_index;
  (void)child_index;
  RaycastClosest3DCtx *ctx = (RaycastClosest3DCtx *)context;
  if (!ctx->include_sensors && b3Shape_IsSensor(shape_id)) {
    return -1.0f;
  }
  if (fraction == 0.0f && normal.x == 0.0f && normal.y == 0.0f && normal.z == 0.0f) {
    return -1.0f;
  }
  ctx->hit = true;
  ctx->shape_id = shape_id;
  ctx->point = point;
  ctx->normal = normal;
  ctx->fraction = fraction;
  return fraction;
}

typedef struct OverlapPoint3DCtx {
  b3Pos point;
  bool include_sensors;
  uint8_t *out_bytes;
  size_t out_cap;
  uint32_t count;
} OverlapPoint3DCtx;

static bool overlap_point_cb(b3ShapeId shape_id, void *context) {
  OverlapPoint3DCtx *ctx = (OverlapPoint3DCtx *)context;
  if (!ctx->include_sensors && b3Shape_IsSensor(shape_id)) {
    return true;
  }
  b3Pos closest = b3Shape_GetClosestPoint(shape_id, ctx->point);
  double dx = closest.x - ctx->point.x;
  double dy = closest.y - ctx->point.y;
  double dz = closest.z - ctx->point.z;
  if (dx * dx + dy * dy + dz * dz <= 1e-4) {
    b3BodyId bid = b3Shape_GetBody(shape_id);
    PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b3Body_GetUserData(bid);
    if (meta && meta->active) {
      uint32_t idx = ctx->count++;
      size_t off = 4u + (size_t)idx * 8u;
      if (off + 8u <= ctx->out_cap) {
        physics_wr_f64(ctx->out_bytes + off, (double)meta->entity_id);
      }
    }
  }
  return true;
}

typedef struct RaycastHit3DRec {
  double entity_id;
  float px, py, pz;
  float nx, ny, nz;
  float fraction;
} RaycastHit3DRec;

typedef struct RaycastAll3DCtx {
  bool include_sensors;
  RaycastHit3DRec *hits;
  uint32_t count;
  uint32_t cap;
} RaycastAll3DCtx;

static float raycast_all_3d_cb(
  b3ShapeId shape_id,
  b3Pos point,
  b3Vec3 normal,
  float fraction,
  uint64_t user_material_id,
  int triangle_index,
  int child_index,
  void *context
) {
  (void)user_material_id;
  (void)triangle_index;
  (void)child_index;
  RaycastAll3DCtx *ctx = (RaycastAll3DCtx *)context;
  if (!ctx->include_sensors && b3Shape_IsSensor(shape_id)) return -1.0f;
  if (fraction == 0.0f && normal.x == 0.0f && normal.y == 0.0f && normal.z == 0.0f) return -1.0f;
  PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(shape_id));
  if (!meta || !meta->active) return 1.0f;
  if (ctx->count == ctx->cap) {
    uint32_t next_cap = ctx->cap == 0u ? 16u : ctx->cap * 2u;
    RaycastHit3DRec *next = (RaycastHit3DRec *)realloc(ctx->hits, (size_t)next_cap * sizeof(RaycastHit3DRec));
    if (!next) return 0.0f;
    ctx->hits = next;
    ctx->cap = next_cap;
  }
  RaycastHit3DRec *rec = &ctx->hits[ctx->count++];
  rec->entity_id = (double)meta->entity_id;
  rec->px = (float)point.x;
  rec->py = (float)point.y;
  rec->pz = (float)point.z;
  rec->nx = normal.x;
  rec->ny = normal.y;
  rec->nz = normal.z;
  rec->fraction = fraction;
  return 1.0f;
}

static int cmp_raycast_hit_3d(const void *a, const void *b) {
  float fa = ((const RaycastHit3DRec *)a)->fraction;
  float fb = ((const RaycastHit3DRec *)b)->fraction;
  return (fa > fb) - (fa < fb);
}

typedef struct OverlapAabb3DCtx {
  bool include_sensors;
  uint8_t *out_bytes;
  size_t out_cap;
  uint32_t count;
} OverlapAabb3DCtx;

static bool overlap_aabb_3d_cb(b3ShapeId shape_id, void *context) {
  OverlapAabb3DCtx *ctx = (OverlapAabb3DCtx *)context;
  if (!ctx->include_sensors && b3Shape_IsSensor(shape_id)) return true;
  PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(shape_id));
  if (meta && meta->active) {
    uint32_t idx = ctx->count++;
    size_t off = 4u + (size_t)idx * 8u;
    if (off + 8u <= ctx->out_cap) {
      physics_wr_f64(ctx->out_bytes + off, (double)meta->entity_id);
    }
  }
  return true;
}

static int physics3d_invoke(
  void *user_data,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
) {
  Physics3DState *st = (Physics3DState *)user_data;
  *out_len = 0;

  switch (op) {
    case OP_CREATE_WORLD: {
      if (in_len < 12u || out_cap < 4u) return ERR_INVALID_ARGS;
      float gx = physics_rd_f32(in_bytes + 0u);
      float gy = physics_rd_f32(in_bytes + 4u);
      float gz = physics_rd_f32(in_bytes + 8u);
      uint32_t world_idx = 0u;
      PhysicsWorldMeta *w = physics_pool_alloc_world(&st->pool, &world_idx);
      if (!w) return ERR_CAPACITY_EXCEEDED;
      b3WorldDef wdef = b3DefaultWorldDef();
      wdef.gravity = (b3Vec3){ gx, gy, gz };
      st->world_ids[world_idx] = b3CreateWorld(&wdef);
      physics_wr_u32(out_bytes, w->handle);
      *out_len = 4u;
      return 0;
    }

    case OP_DESTROY_WORLD: {
      if (in_len < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes);
      uint32_t world_idx = 0u;
      PhysicsWorldMeta *w = physics_pool_find_world(&st->pool, wid, &world_idx);
      if (!w) return ERR_INVALID_HANDLE;
      uint32_t cur = w->body_head;
      while (cur != PHYSICS_INVALID_INDEX) {
        st->body_ids[cur] = b3_nullBodyId;
        st->shape_ids[cur] = b3_nullShapeId;
        cur = st->pool.bodies[cur].next_in_world;
      }
      b3DestroyWorld(st->world_ids[world_idx]);
      st->world_ids[world_idx] = b3_nullWorldId;
      physics_pool_release_world(&st->pool, world_idx);
      return 0;
    }

    case OP_CREATE_BODY: {
      if (in_len < 124u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = 0u;
      int rc = exec_create_body(st, world_idx, in_bytes + 4u, &handle);
      if (rc < 0) return rc;
      physics_wr_u32(out_bytes, handle);
      *out_len = 4u;
      return 0;
    }

    case OP_DESTROY_BODY: {
      if (in_len < 8u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_destroy_body(st, world_idx, physics_rd_u32(in_bytes + 4u));
    }

    case OP_SET_BODY_STATE: {
      if (in_len < 4u + BODY3D_SET_STATE_PAYLOAD_BYTES) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_set_body_state(st, world_idx, in_bytes + 4u);
    }

    case OP_UPDATE_BODY: {
      if (in_len < 4u + BODY3D_UPDATE_PAYLOAD_BYTES) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_update_body(st, world_idx, in_bytes + 4u);
    }

    case OP_APPLY_IMPULSE: {
      if (in_len < 4u + BODY3D_IMPULSE_PAYLOAD_BYTES) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_apply_impulse(
        st,
        world_idx,
        physics_rd_u32(in_bytes + 4u),
        physics_rd_f32(in_bytes + 8u),
        physics_rd_f32(in_bytes + 12u),
        physics_rd_f32(in_bytes + 16u)
      );
    }

    case OP_STEP_AND_SYNC: {
      if (in_len < 12u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      float dt = physics_rd_f32(in_bytes + 4u);
      uint32_t substeps = physics_rd_u32(in_bytes + 8u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_step_and_serialize(st, world_idx, dt, substeps, false, 0u, out_bytes, out_cap, out_len);
    }

    case OP_BATCH_STEP: {
      if (in_len < PHYSICS_BATCH_HEADER_BYTES || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      float dt = physics_rd_f32(in_bytes + 4u);
      uint32_t substeps = physics_rd_u32(in_bytes + 8u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;

      uint32_t cmd_count = 0u;
      uint32_t create_count = 0u;
      size_t total_bytes = 0u;
      int vrc = physics_validate_batch(
        &st->pool,
        world_idx,
        in_bytes,
        in_len,
        &kBatchLayout3D,
        is_body_valid_3d,
        st,
        &cmd_count,
        &create_count,
        &total_bytes
      );
      if (vrc < 0) return vrc;

      uint32_t actual_created = 0u;
      int erc = exec_batch_commands(st, world_idx, in_bytes, cmd_count, &actual_created);
      if (erc < 0) return erc;

      return exec_step_and_serialize(
        st,
        world_idx,
        dt,
        substeps,
        true,
        actual_created,
        out_bytes,
        out_cap,
        out_len
      );
    }

    case OP_BATCH_COMMANDS: {
      if (in_len < PHYSICS_BATCH_HEADER_BYTES || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      PhysicsWorldMeta *w = physics_pool_find_world(&st->pool, wid, &world_idx);
      if (!w) return ERR_INVALID_HANDLE;

      uint32_t cmd_count = 0u;
      uint32_t create_count = 0u;
      size_t total_bytes = 0u;
      int vrc = physics_validate_batch(
        &st->pool,
        world_idx,
        in_bytes,
        in_len,
        &kBatchLayout3D,
        is_body_valid_3d,
        st,
        &cmd_count,
        &create_count,
        &total_bytes
      );
      if (vrc < 0) return vrc;

      uint32_t actual_created = 0u;
      int erc = exec_batch_commands(st, world_idx, in_bytes, cmd_count, &actual_created);
      if (erc < 0) return erc;

      size_t required = 4u + (size_t)actual_created * 4u;
      bool overflow = false;
      uint8_t *dst = physics_prepare_step_output(w, required, out_bytes, out_cap, &overflow);
      if (!dst) return ERR_OUT_OF_MEMORY;
      physics_wr_u32(dst + 0u, actual_created);
      for (uint32_t i = 0; i < actual_created; i++) {
        physics_wr_u32(dst + 4u + (size_t)i * 4u, w->batch_created_handles[i]);
      }
      return physics_finalize_step_output(w, overflow, required, out_bytes, out_len);
    }

    case OP_READ_PENDING_STEP:
      return physics_handle_read_pending_step(&st->pool, in_bytes, in_len, out_bytes, out_cap, out_len);

    case OP_RAYCAST: {
      if (in_len < 36u || out_cap < 40u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b3Pos origin = { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u) };
      b3Vec3 translation = {
        physics_rd_f32(in_bytes + 16u),
        physics_rd_f32(in_bytes + 20u),
        physics_rd_f32(in_bytes + 24u)
      };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 28u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 32u);
      b3QueryFilter filter = b3DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      RaycastClosest3DCtx ctx = {
        .include_sensors = include_sensors != 0u,
        .hit = false,
        .shape_id = b3_nullShapeId,
        .point = { 0.0, 0.0, 0.0 },
        .normal = { 0.0f, 0.0f, 0.0f },
        .fraction = 1.0f
      };
      b3World_CastRay(st->world_ids[world_idx], origin, translation, filter, raycast_closest_cb, &ctx);
      if (!ctx.hit || !b3Shape_IsValid(ctx.shape_id)) {
        physics_wr_u32(out_bytes + 0u, 0u);
        *out_len = 4u;
        return 0;
      }
      PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ctx.shape_id));
      physics_wr_u32(out_bytes + 0u, 1u);
      physics_wr_f64(out_bytes + 4u, (meta && meta->active) ? (double)meta->entity_id : 0.0);
      physics_wr_f32(out_bytes + 12u, (float)ctx.point.x);
      physics_wr_f32(out_bytes + 16u, (float)ctx.point.y);
      physics_wr_f32(out_bytes + 20u, (float)ctx.point.z);
      physics_wr_f32(out_bytes + 24u, ctx.normal.x);
      physics_wr_f32(out_bytes + 28u, ctx.normal.y);
      physics_wr_f32(out_bytes + 32u, ctx.normal.z);
      physics_wr_f32(out_bytes + 36u, ctx.fraction);
      *out_len = 40u;
      return 0;
    }

    case OP_OVERLAP_POINT: {
      if (in_len < 24u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      float px = physics_rd_f32(in_bytes + 4u);
      float py = physics_rd_f32(in_bytes + 8u);
      float pz = physics_rd_f32(in_bytes + 12u);
      uint32_t mask_bits = physics_rd_u32(in_bytes + 16u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 20u);
      OverlapPoint3DCtx ctx = {
        .point = { px, py, pz },
        .include_sensors = include_sensors != 0u,
        .out_bytes = out_bytes,
        .out_cap = out_cap,
        .count = 0u
      };
      b3AABB aabb = {
        { px - 0.001f, py - 0.001f, pz - 0.001f },
        { px + 0.001f, py + 0.001f, pz + 0.001f }
      };
      b3QueryFilter filter = b3DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      b3World_OverlapAABB(st->world_ids[world_idx], aabb, filter, overlap_point_cb, &ctx);
      size_t required = 4u + (size_t)ctx.count * 8u;
      if (required > out_cap) {
        physics_wr_u32(out_bytes + 0u, (uint32_t)required);
        return ERR_BUFFER_TOO_SMALL;
      }
      physics_wr_u32(out_bytes + 0u, ctx.count);
      *out_len = required;
      return 0;
    }

    case OP_SET_GRAVITY: {
      if (in_len < 16u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b3Vec3 g = { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u) };
      b3World_SetGravity(st->world_ids[world_idx], g);
      return 0;
    }

    case OP_APPLY_FORCE: {
      if (in_len < 20u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b3Vec3 f = { physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) };
      b3Body_ApplyForceToCenter(st->body_ids[slot_idx], f, true);
      return 0;
    }

    case OP_APPLY_FORCE_AT_POINT: {
      if (in_len < 32u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b3Vec3 f = { physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) };
      b3Pos p = { physics_rd_f32(in_bytes + 20u), physics_rd_f32(in_bytes + 24u), physics_rd_f32(in_bytes + 28u) };
      b3Body_ApplyForce(st->body_ids[slot_idx], f, p, true);
      return 0;
    }

    case OP_APPLY_IMPULSE_AT_POINT: {
      if (in_len < 32u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b3Vec3 imp = { physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) };
      b3Pos p = { physics_rd_f32(in_bytes + 20u), physics_rd_f32(in_bytes + 24u), physics_rd_f32(in_bytes + 28u) };
      b3Body_ApplyLinearImpulse(st->body_ids[slot_idx], imp, p, true);
      return 0;
    }

    case OP_APPLY_TORQUE: {
      if (in_len < 20u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b3Vec3 t = { physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) };
      b3Body_ApplyTorque(st->body_ids[slot_idx], t, true);
      return 0;
    }

    case OP_APPLY_ANGULAR_IMPULSE: {
      if (in_len < 20u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b3Vec3 imp = { physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) };
      b3Body_ApplyAngularImpulse(st->body_ids[slot_idx], imp, true);
      return 0;
    }

    case OP_SET_BODY_AWAKE: {
      if (in_len < 12u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b3Body_SetAwake(st->body_ids[slot_idx], physics_rd_u32(in_bytes + 8u) != 0u);
      return 0;
    }

    case OP_SET_BODY_ENABLED: {
      if (in_len < 12u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b3Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      if (physics_rd_u32(in_bytes + 8u) != 0u) b3Body_Enable(st->body_ids[slot_idx]);
      else b3Body_Disable(st->body_ids[slot_idx]);
      return 0;
    }

    case OP_RAYCAST_ALL: {
      if (in_len < 36u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b3Pos origin = { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u) };
      b3Vec3 translation = { physics_rd_f32(in_bytes + 16u), physics_rd_f32(in_bytes + 20u), physics_rd_f32(in_bytes + 24u) };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 28u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 32u);
      b3QueryFilter filter = b3DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      RaycastAll3DCtx ctx = { .include_sensors = include_sensors != 0u, .hits = NULL, .count = 0u, .cap = 0u };
      b3World_CastRay(st->world_ids[world_idx], origin, translation, filter, raycast_all_3d_cb, &ctx);
      if (ctx.count > 1u) {
        qsort(ctx.hits, ctx.count, sizeof(RaycastHit3DRec), cmp_raycast_hit_3d);
      }
      size_t required = 4u + (size_t)ctx.count * 36u;
      if (required > out_cap) {
        free(ctx.hits);
        physics_wr_u32(out_bytes + 0u, (uint32_t)required);
        return ERR_BUFFER_TOO_SMALL;
      }
      physics_wr_u32(out_bytes + 0u, ctx.count);
      size_t off = 4u;
      for (uint32_t i = 0u; i < ctx.count; i++) {
        physics_wr_f64(out_bytes + off + 0u, ctx.hits[i].entity_id);
        physics_wr_f32(out_bytes + off + 8u, ctx.hits[i].px);
        physics_wr_f32(out_bytes + off + 12u, ctx.hits[i].py);
        physics_wr_f32(out_bytes + off + 16u, ctx.hits[i].pz);
        physics_wr_f32(out_bytes + off + 20u, ctx.hits[i].nx);
        physics_wr_f32(out_bytes + off + 24u, ctx.hits[i].ny);
        physics_wr_f32(out_bytes + off + 28u, ctx.hits[i].nz);
        physics_wr_f32(out_bytes + off + 32u, ctx.hits[i].fraction);
        off += 36u;
      }
      free(ctx.hits);
      *out_len = required;
      return 0;
    }

    case OP_OVERLAP_AABB: {
      if (in_len < 36u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b3AABB aabb = {
        { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u) },
        { physics_rd_f32(in_bytes + 16u), physics_rd_f32(in_bytes + 20u), physics_rd_f32(in_bytes + 24u) }
      };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 28u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 32u);
      b3QueryFilter filter = b3DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      OverlapAabb3DCtx ctx = { .include_sensors = include_sensors != 0u, .out_bytes = out_bytes, .out_cap = out_cap, .count = 0u };
      b3World_OverlapAABB(st->world_ids[world_idx], aabb, filter, overlap_aabb_3d_cb, &ctx);
      size_t required = 4u + (size_t)ctx.count * 8u;
      if (required > out_cap) {
        physics_wr_u32(out_bytes + 0u, (uint32_t)required);
        return ERR_BUFFER_TOO_SMALL;
      }
      physics_wr_u32(out_bytes + 0u, ctx.count);
      *out_len = required;
      return 0;
    }

    case OP_SHAPE_CAST: {
      if (in_len < 52u || out_cap < 40u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t shape_kind = physics_rd_u32(in_bytes + 4u); /* 0=box, 1=sphere */
      float p0 = physics_rd_f32(in_bytes + 8u);
      float p1 = physics_rd_f32(in_bytes + 12u);
      float p2 = physics_rd_f32(in_bytes + 16u);
      b3Pos origin = { physics_rd_f32(in_bytes + 20u), physics_rd_f32(in_bytes + 24u), physics_rd_f32(in_bytes + 28u) };
      b3Vec3 translation = { physics_rd_f32(in_bytes + 32u), physics_rd_f32(in_bytes + 36u), physics_rd_f32(in_bytes + 40u) };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 44u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 48u);
      b3Vec3 pts[8];
      b3ShapeProxy proxy;
      if (shape_kind == 1u) {
        pts[0] = (b3Vec3){ 0.0f, 0.0f, 0.0f };
        proxy = (b3ShapeProxy){ .points = pts, .count = 1, .radius = p0 > 0.001f ? p0 : 0.001f };
      } else {
        float hx = p0 > 0.001f ? p0 : 0.001f;
        float hy = p1 > 0.001f ? p1 : 0.001f;
        float hz = p2 > 0.001f ? p2 : 0.001f;
        pts[0] = (b3Vec3){ -hx, -hy, -hz };
        pts[1] = (b3Vec3){  hx, -hy, -hz };
        pts[2] = (b3Vec3){  hx,  hy, -hz };
        pts[3] = (b3Vec3){ -hx,  hy, -hz };
        pts[4] = (b3Vec3){ -hx, -hy,  hz };
        pts[5] = (b3Vec3){  hx, -hy,  hz };
        pts[6] = (b3Vec3){  hx,  hy,  hz };
        pts[7] = (b3Vec3){ -hx,  hy,  hz };
        proxy = (b3ShapeProxy){ .points = pts, .count = 8, .radius = 0.0f };
      }
      b3QueryFilter filter = b3DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      RaycastClosest3DCtx ctx = {
        .include_sensors = include_sensors != 0u,
        .hit = false,
        .shape_id = b3_nullShapeId,
        .point = { 0.0, 0.0, 0.0 },
        .normal = { 0.0f, 0.0f, 0.0f },
        .fraction = 1.0f
      };
      b3World_CastShape(st->world_ids[world_idx], origin, &proxy, translation, filter, raycast_closest_cb, &ctx);
      if (!ctx.hit || !b3Shape_IsValid(ctx.shape_id)) {
        physics_wr_u32(out_bytes + 0u, 0u);
        *out_len = 4u;
        return 0;
      }
      PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b3Body_GetUserData(b3Shape_GetBody(ctx.shape_id));
      physics_wr_u32(out_bytes + 0u, 1u);
      physics_wr_f64(out_bytes + 4u, (meta && meta->active) ? (double)meta->entity_id : 0.0);
      physics_wr_f32(out_bytes + 12u, (float)ctx.point.x);
      physics_wr_f32(out_bytes + 16u, (float)ctx.point.y);
      physics_wr_f32(out_bytes + 20u, (float)ctx.point.z);
      physics_wr_f32(out_bytes + 24u, ctx.normal.x);
      physics_wr_f32(out_bytes + 28u, ctx.normal.y);
      physics_wr_f32(out_bytes + 32u, ctx.normal.z);
      physics_wr_f32(out_bytes + 36u, ctx.fraction);
      *out_len = 40u;
      return 0;
    }

    default:
      return ERR_UNKNOWN_OP;
  }
}

static void physics3d_shutdown(void *user_data) {
  Physics3DState *st = (Physics3DState *)user_data;
  if (!st) return;
  for (uint32_t i = 0; i < PHYSICS_MAX_WORLDS; i++) {
    if (st->pool.worlds[i].active) {
      b3DestroyWorld(st->world_ids[i]);
      physics_pool_release_world(&st->pool, i);
    }
  }
  free(st);
}

PARTS_AND_PATTERNS_PLUGIN_EXPORT int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
  if (!api || api->abi_version != PARTS_AND_PATTERNS_SCHEMA_ABI_VERSION || !api->register_js_addon) {
    return -1;
  }
  Physics3DState *st = (Physics3DState *)calloc(1, sizeof(Physics3DState));
  if (!st) return -2;
  physics_pool_init(&st->pool);
  if (api->register_js_addon("physics3d", physics3d_invoke, physics3d_shutdown, st) != 0) {
    free(st);
    return -3;
  }
  if (api->register_capability) {
    api->register_capability(PARTS_AND_PATTERNS_CAP_PHYSICS3D, (void *)physics3d_invoke);
  }
  return 0;
}
