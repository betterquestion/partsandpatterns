#include "parts_and_patterns_plugin_abi.h"
#include "physics_common.h"

#include <box2d/box2d.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define BODY2D_CREATE_PAYLOAD_BYTES 88u
#define BODY2D_UPDATE_PAYLOAD_BYTES 64u
#define BODY2D_SET_STATE_PAYLOAD_BYTES 28u
#define BODY2D_IMPULSE_PAYLOAD_BYTES 12u
#define BODY2D_SYNC_RECORD_BYTES 28u
#define PHYSICS2D_MAX_JOINTS 1024u

typedef struct Physics2DJointSlot {
  bool active;
  uint32_t world_slot;
  uint32_t generation;
  uint32_t handle;
  b2JointId joint_id;
} Physics2DJointSlot;

typedef struct Physics2DState {
  PhysicsSlotPool pool;
  b2WorldId world_ids[PHYSICS_MAX_WORLDS];
  b2BodyId body_ids[PHYSICS_MAX_BODIES];
  b2ShapeId shape_ids[PHYSICS_MAX_BODIES];
  b2ChainId chain_ids[PHYSICS_MAX_BODIES];
  Physics2DJointSlot joints[PHYSICS2D_MAX_JOINTS];
} Physics2DState;

static const PhysicsBatchLayout kBatchLayout2D = {
  .create_payload_bytes = BODY2D_CREATE_PAYLOAD_BYTES,
  .update_payload_bytes = BODY2D_UPDATE_PAYLOAD_BYTES,
  .set_state_payload_bytes = BODY2D_SET_STATE_PAYLOAD_BYTES,
  .impulse_payload_bytes = BODY2D_IMPULSE_PAYLOAD_BYTES,
  .impulse_created_payload_bytes = BODY2D_IMPULSE_PAYLOAD_BYTES
};

static bool is_body_valid_2d(void *ctx, uint32_t slot_idx) {
  Physics2DState *st = (Physics2DState *)ctx;
  return b2Body_IsValid(st->body_ids[slot_idx]);
}

static b2ShapeId create_body_shape(
  b2BodyId body_id,
  uint32_t shape_kind,
  float p0,
  float p1,
  float friction,
  float restitution,
  float density,
  bool is_sensor,
  uint32_t cat_bits,
  uint32_t mask_bits
) {
  b2ShapeDef sdef = b2DefaultShapeDef();
  sdef.density = density;
  sdef.material.friction = friction;
  sdef.material.restitution = restitution;
  sdef.isSensor = is_sensor;
  sdef.enableContactEvents = true;
  sdef.enableSensorEvents = true;
  sdef.filter.categoryBits = (uint64_t)cat_bits;
  sdef.filter.maskBits = (uint64_t)mask_bits;

  if (shape_kind == 1u) {
    b2Circle circle = { { 0.0f, 0.0f }, p0 > 0.001f ? p0 : 0.5f };
    return b2CreateCircleShape(body_id, &sdef, &circle);
  } else if (shape_kind == 2u) {
    float radius = p0 > 0.001f ? p0 : 0.25f;
    float half_h = p1 > 0.001f ? p1 : 0.5f;
    b2Capsule cap = { { 0.0f, -half_h }, { 0.0f, half_h }, radius };
    return b2CreateCapsuleShape(body_id, &sdef, &cap);
  } else {
    b2Polygon box = b2MakeBox(p0 > 0.001f ? p0 : 0.5f, p1 > 0.001f ? p1 : 0.5f);
    return b2CreatePolygonShape(body_id, &sdef, &box);
  }
}

static int exec_create_body(
  Physics2DState *st,
  uint32_t world_idx,
  const uint8_t *payload,
  uint32_t *out_handle
) {
  /* Payload layout (88 bytes, starting at entityId):
     0: f64 entityId
     8: u32 bodyType (0=static, 1=kinematic, 2=dynamic)
     12: f32 x, 16: f32 y, 20: f32 angle
     24: f32 vx, 28: f32 vy, 32: f32 angVel
     36: u32 fixedRotation
     40: f32 linearDamping, 44: f32 angularDamping, 48: f32 gravityScale
     52: u32 shapeKind (0=box, 1=circle, 2=capsule)
     56: f32 p0, 60: f32 p1
     64: f32 friction, 68: f32 restitution, 72: f32 density
     76: u32 isSensor, 80: u32 categoryBits, 84: u32 maskBits */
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

  float x = physics_rd_f32(payload + 12);
  float y = physics_rd_f32(payload + 16);
  float angle = physics_rd_f32(payload + 20);
  float vx = physics_rd_f32(payload + 24);
  float vy = physics_rd_f32(payload + 28);
  float ang_vel = physics_rd_f32(payload + 32);
  uint32_t fixed_rot = physics_rd_u32(payload + 36);
  float lin_damp = physics_rd_f32(payload + 40);
  float ang_damp = physics_rd_f32(payload + 44);
  float grav_scale = physics_rd_f32(payload + 48);
  uint32_t shape_kind = physics_rd_u32(payload + 52);
  float p0 = physics_rd_f32(payload + 56);
  float p1 = physics_rd_f32(payload + 60);
  float friction = physics_rd_f32(payload + 64);
  float restitution = physics_rd_f32(payload + 68);
  float density = physics_rd_f32(payload + 72);
  uint32_t is_sensor = physics_rd_u32(payload + 76);
  uint32_t cat_bits = physics_rd_u32(payload + 80);
  uint32_t mask_bits = physics_rd_u32(payload + 84);

  b2BodyDef bdef = b2DefaultBodyDef();
  bdef.type = btype == 0u ? b2_staticBody : (btype == 1u ? b2_kinematicBody : b2_dynamicBody);
  bdef.position = (b2Vec2){ x, y };
  bdef.rotation = b2MakeRot(angle);
  bdef.linearVelocity = (b2Vec2){ vx, vy };
  bdef.angularVelocity = ang_vel;
  bdef.fixedRotation = (fixed_rot & 1u) != 0u;
  bdef.isBullet = (fixed_rot & 2u) != 0u;
  bdef.linearDamping = lin_damp;
  bdef.angularDamping = ang_damp;
  bdef.gravityScale = grav_scale;
  bdef.userData = meta;

  b2BodyId body_id = b2CreateBody(st->world_ids[world_idx], &bdef);
  b2ShapeId shape_id = create_body_shape(
    body_id,
    shape_kind,
    p0,
    p1,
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

static int exec_destroy_body(Physics2DState *st, uint32_t world_idx, uint32_t handle) {
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta) return 0;
  if (meta->world_slot != world_idx) return ERR_INVALID_HANDLE;

  bool flushed_ok = true;
  if (meta->world_slot < PHYSICS_MAX_WORLDS && st->pool.worlds[meta->world_slot].active) {
    flushed_ok = physics_flush_body_pairs(&st->pool.worlds[meta->world_slot], meta->handle);
  }
  if (b2Chain_IsValid(st->chain_ids[slot_idx])) {
    b2DestroyChain(st->chain_ids[slot_idx]);
    st->chain_ids[slot_idx] = b2_nullChainId;
  }
  if (b2Body_IsValid(st->body_ids[slot_idx])) {
    b2DestroyBody(st->body_ids[slot_idx]);
  }
  st->body_ids[slot_idx] = b2_nullBodyId;
  st->shape_ids[slot_idx] = b2_nullShapeId;
  st->chain_ids[slot_idx] = b2_nullChainId;
  physics_pool_free_body(&st->pool, slot_idx);
  return flushed_ok ? 0 : ERR_OUT_OF_MEMORY;
}

static int exec_set_body_state(Physics2DState *st, uint32_t world_idx, const uint8_t *payload) {
  uint32_t handle = physics_rd_u32(payload + 0);
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;

  float x = physics_rd_f32(payload + 4);
  float y = physics_rd_f32(payload + 8);
  float angle = physics_rd_f32(payload + 12);
  float vx = physics_rd_f32(payload + 16);
  float vy = physics_rd_f32(payload + 20);
  float ang_vel = physics_rd_f32(payload + 24);
  b2BodyId bid = st->body_ids[slot_idx];
  b2Body_SetTransform(bid, (b2Vec2){ x, y }, b2MakeRot(angle));
  b2Body_SetLinearVelocity(bid, (b2Vec2){ vx, vy });
  b2Body_SetAngularVelocity(bid, ang_vel);
  if (meta->body_type != 0u) {
    b2Body_SetAwake(bid, true);
  }
  return 0;
}

static int exec_update_body(Physics2DState *st, uint32_t world_idx, const uint8_t *payload) {
  uint32_t handle = physics_rd_u32(payload + 0);
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;

  uint32_t btype = physics_rd_u32(payload + 4);
  uint32_t fixed_rot = physics_rd_u32(payload + 8);
  float lin_damp = physics_rd_f32(payload + 12);
  float ang_damp = physics_rd_f32(payload + 16);
  float grav_scale = physics_rd_f32(payload + 20);
  uint32_t shape_kind = physics_rd_u32(payload + 24);
  float p0 = physics_rd_f32(payload + 28);
  float p1 = physics_rd_f32(payload + 32);
  float friction = physics_rd_f32(payload + 36);
  float restitution = physics_rd_f32(payload + 40);
  float density = physics_rd_f32(payload + 44);
  uint32_t is_sensor = physics_rd_u32(payload + 48);
  uint32_t cat_bits = physics_rd_u32(payload + 52);
  uint32_t mask_bits = physics_rd_u32(payload + 56);
  uint32_t recreate_shape = physics_rd_u32(payload + 60);

  b2BodyId bid = st->body_ids[slot_idx];
  meta->body_type = btype;
  b2Body_SetType(bid, btype == 0u ? b2_staticBody : (btype == 1u ? b2_kinematicBody : b2_dynamicBody));
  b2Body_SetFixedRotation(bid, (fixed_rot & 1u) != 0u);
  b2Body_SetBullet(bid, (fixed_rot & 2u) != 0u);
  b2Body_SetLinearDamping(bid, lin_damp);
  b2Body_SetAngularDamping(bid, ang_damp);
  b2Body_SetGravityScale(bid, grav_scale);

  bool flushed_ok = true;
  if (recreate_shape != 0u || !b2Shape_IsValid(st->shape_ids[slot_idx])) {
    if (meta->world_slot < PHYSICS_MAX_WORLDS && st->pool.worlds[meta->world_slot].active) {
      flushed_ok = physics_flush_body_pairs(&st->pool.worlds[meta->world_slot], meta->handle);
    }
    if (b2Shape_IsValid(st->shape_ids[slot_idx])) {
      b2DestroyShape(st->shape_ids[slot_idx], false);
    }
    st->shape_ids[slot_idx] = create_body_shape(
      bid,
      shape_kind,
      p0,
      p1,
      friction,
      restitution,
      density,
      is_sensor != 0u,
      cat_bits,
      mask_bits
    );
  } else {
    b2ShapeId sid = st->shape_ids[slot_idx];
    b2Shape_SetFriction(sid, friction);
    b2Shape_SetRestitution(sid, restitution);
    b2Shape_SetDensity(sid, density, true);
    b2Filter filter = b2Shape_GetFilter(sid);
    filter.categoryBits = (uint64_t)cat_bits;
    filter.maskBits = (uint64_t)mask_bits;
    b2Shape_SetFilter(sid, filter);
  }

  if (btype == 2u) {
    b2Body_SetAwake(bid, true);
  }
  return flushed_ok ? 0 : ERR_OUT_OF_MEMORY;
}

static int exec_apply_impulse(Physics2DState *st, uint32_t world_idx, uint32_t handle, float ix, float iy) {
  uint32_t slot_idx = 0u;
  PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
  if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
  b2Body_ApplyLinearImpulseToCenter(st->body_ids[slot_idx], (b2Vec2){ ix, iy }, true);
  return 0;
}

static int exec_batch_commands(
  Physics2DState *st,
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
        cursor += BODY2D_CREATE_PAYLOAD_BYTES;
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
        cursor += BODY2D_UPDATE_PAYLOAD_BYTES;
        break;
      }

      case BATCH_CMD_SET_BODY_STATE: {
        rc = exec_set_body_state(st, world_idx, in_bytes + cursor);
        if (rc < 0) return rc;
        cursor += BODY2D_SET_STATE_PAYLOAD_BYTES;
        break;
      }

      case BATCH_CMD_APPLY_IMPULSE: {
        uint32_t handle = physics_rd_u32(in_bytes + cursor);
        float ix = physics_rd_f32(in_bytes + cursor + 4u);
        float iy = physics_rd_f32(in_bytes + cursor + 8u);
        rc = exec_apply_impulse(st, world_idx, handle, ix, iy);
        if (rc < 0) return rc;
        cursor += BODY2D_IMPULSE_PAYLOAD_BYTES;
        break;
      }

      case BATCH_CMD_APPLY_IMPULSE_CREATED: {
        uint32_t create_idx = physics_rd_u32(in_bytes + cursor);
        float ix = physics_rd_f32(in_bytes + cursor + 4u);
        float iy = physics_rd_f32(in_bytes + cursor + 8u);
        rc = exec_apply_impulse(st, world_idx, w->batch_created_handles[create_idx], ix, iy);
        if (rc < 0) return rc;
        cursor += BODY2D_IMPULSE_PAYLOAD_BYTES;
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
  Physics2DState *st,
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
  b2WorldId world_id = st->world_ids[world_idx];
  w->pending_step_len = 0u;

  if (dt < 0.0f) dt = 0.0f;
  b2World_Step(world_id, dt, substeps > 0u ? (int)substeps : 4);

  b2BodyEvents be = b2World_GetBodyEvents(world_id);
  uint32_t body_count = 0u;
  for (int i = 0; i < be.moveCount; i++) {
    b2BodyMoveEvent *ev = &be.moveEvents[i];
    PhysicsBodyMeta *meta = (PhysicsBodyMeta *)ev->userData;
    if (!meta || !meta->active || meta->world_slot != world_idx || meta->body_type == 0u) continue;
    if (!b2Body_IsValid(ev->bodyId)) continue;
    body_count++;
  }

  b2ContactEvents ce = b2World_GetContactEvents(world_id);
  b2SensorEvents se = b2World_GetSensorEvents(world_id);

  uint32_t cb_count = 0u;
  for (int i = 0; i < ce.beginCount; i++) {
    if (!b2Shape_IsValid(ce.beginEvents[i].shapeIdA) || !b2Shape_IsValid(ce.beginEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdB));
    if (!a || !b || !a->active || !b->active) continue;
    cb_count++;
  }

  uint32_t valid_ce_count = 0u;
  for (int i = 0; i < ce.endCount; i++) {
    if (!b2Shape_IsValid(ce.endEvents[i].shapeIdA) || !b2Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdB));
    if (!a || !b || !a->active || !b->active) continue;
    valid_ce_count++;
  }

  uint32_t sb_count = 0u;
  for (int i = 0; i < se.beginCount; i++) {
    if (!b2Shape_IsValid(se.beginEvents[i].sensorShapeId) || !b2Shape_IsValid(se.beginEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].visitorShapeId));
    if (!a || !b || !a->active || !b->active) continue;
    sb_count++;
  }

  uint32_t valid_se_count = 0u;
  for (int i = 0; i < se.endCount; i++) {
    if (!b2Shape_IsValid(se.endEvents[i].sensorShapeId) || !b2Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].visitorShapeId));
    if (!a || !b || !a->active || !b->active) continue;
    valid_se_count++;
  }

  uint32_t total_ce_count = valid_ce_count + (uint32_t)w->pending_contact_end_count;
  uint32_t total_se_count = valid_se_count + (uint32_t)w->pending_sensor_end_count;

  size_t header_bytes = include_created_header ? 24u : 20u;
  size_t created_bytes = include_created_header ? (size_t)created_count * 4u : 0u;
  size_t required = header_bytes
    + created_bytes
    + (size_t)body_count * BODY2D_SYNC_RECORD_BYTES
    + (size_t)cb_count * 36u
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
    b2BodyMoveEvent *ev = &be.moveEvents[i];
    PhysicsBodyMeta *meta = (PhysicsBodyMeta *)ev->userData;
    if (!meta || !meta->active || meta->world_slot != world_idx || meta->body_type == 0u) continue;
    if (!b2Body_IsValid(ev->bodyId)) continue;
    b2Vec2 pos = ev->transform.p;
    float angle = b2Rot_GetAngle(ev->transform.q);
    b2Vec2 vel = b2Body_GetLinearVelocity(ev->bodyId);
    float avel = b2Body_GetAngularVelocity(ev->bodyId);
    physics_wr_u32(dst + cursor + 0u, meta->handle);
    physics_wr_f32(dst + cursor + 4u, pos.x);
    physics_wr_f32(dst + cursor + 8u, pos.y);
    physics_wr_f32(dst + cursor + 12u, angle);
    physics_wr_f32(dst + cursor + 16u, vel.x);
    physics_wr_f32(dst + cursor + 20u, vel.y);
    physics_wr_f32(dst + cursor + 24u, avel);
    cursor += BODY2D_SYNC_RECORD_BYTES;
  }

  for (int i = 0; i < ce.beginCount; i++) {
    if (!b2Shape_IsValid(ce.beginEvents[i].shapeIdA) || !b2Shape_IsValid(ce.beginEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdB));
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
    b2Manifold m = ce.beginEvents[i].manifold;
    float px = 0.0f, py = 0.0f;
    float nx = m.normal.x, ny = m.normal.y;
    float impulse = 0.0f;
    if (m.pointCount > 0) {
      for (int k = 0; k < m.pointCount; k++) {
        px += m.points[k].point.x;
        py += m.points[k].point.y;
        if (m.points[k].normalImpulse > impulse) impulse = m.points[k].normalImpulse;
      }
      px /= (float)m.pointCount;
      py /= (float)m.pointCount;
    } else {
      b2Vec2 pa = b2Body_GetPosition(b2Shape_GetBody(ce.beginEvents[i].shapeIdA));
      b2Vec2 pb = b2Body_GetPosition(b2Shape_GetBody(ce.beginEvents[i].shapeIdB));
      px = 0.5f * (pa.x + pb.x);
      py = 0.5f * (pa.y + pb.y);
    }
    // Check solved post-step contact data on body A (and body B if A is static) for non-zero normalImpulse.
    b2BodyId bodyA = b2Shape_GetBody(ce.beginEvents[i].shapeIdA);
    b2BodyId bodyB = b2Shape_GetBody(ce.beginEvents[i].shapeIdB);
    b2BodyId query_body = b2Body_GetType(bodyA) == b2_staticBody ? bodyB : bodyA;
    b2ContactData cdata[16];
    int ccount = b2Body_GetContactData(query_body, cdata, 16);
    for (int ci = 0; ci < ccount; ci++) {
      bool match_ab = (memcmp(&cdata[ci].shapeIdA, &ce.beginEvents[i].shapeIdA, sizeof(b2ShapeId)) == 0 &&
                       memcmp(&cdata[ci].shapeIdB, &ce.beginEvents[i].shapeIdB, sizeof(b2ShapeId)) == 0);
      bool match_ba = (memcmp(&cdata[ci].shapeIdA, &ce.beginEvents[i].shapeIdB, sizeof(b2ShapeId)) == 0 &&
                       memcmp(&cdata[ci].shapeIdB, &ce.beginEvents[i].shapeIdA, sizeof(b2ShapeId)) == 0);
      if (match_ab || match_ba) {
        if (cdata[ci].manifold.pointCount > 0) {
          float sum_imp = 0.0f;
          for (int k = 0; k < cdata[ci].manifold.pointCount; k++) {
            float pt_imp = cdata[ci].manifold.points[k].totalNormalImpulse > 0.0f
              ? cdata[ci].manifold.points[k].totalNormalImpulse
              : cdata[ci].manifold.points[k].normalImpulse;
            sum_imp += pt_imp;
          }
          if (sum_imp > impulse) impulse = sum_imp;
        }
        break;
      }
    }
    physics_wr_f32(dst + cursor + 16u, px);
    physics_wr_f32(dst + cursor + 20u, py);
    physics_wr_f32(dst + cursor + 24u, nx);
    physics_wr_f32(dst + cursor + 28u, ny);
    physics_wr_f32(dst + cursor + 32u, impulse);
    cursor += 36u;
  }

  for (int i = 0; i < ce.endCount; i++) {
    if (!b2Shape_IsValid(ce.endEvents[i].shapeIdA) || !b2Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdA));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdB));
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
    if (!b2Shape_IsValid(se.beginEvents[i].sensorShapeId) || !b2Shape_IsValid(se.beginEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].visitorShapeId));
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
    if (!b2Shape_IsValid(se.endEvents[i].sensorShapeId) || !b2Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
    PhysicsBodyMeta *a = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].sensorShapeId));
    PhysicsBodyMeta *b = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].visitorShapeId));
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

typedef struct RaycastClosestCtx {
  bool include_sensors;
  bool hit;
  b2ShapeId shape_id;
  b2Vec2 point;
  b2Vec2 normal;
  float fraction;
} RaycastClosestCtx;

static float raycast_closest_cb(b2ShapeId shape_id, b2Vec2 point, b2Vec2 normal, float fraction, void *context) {
  RaycastClosestCtx *ctx = (RaycastClosestCtx *)context;
  if (!ctx->include_sensors && b2Shape_IsSensor(shape_id)) {
    return -1.0f;
  }
  if (fraction == 0.0f && normal.x == 0.0f && normal.y == 0.0f) {
    return -1.0f;
  }
  ctx->hit = true;
  ctx->shape_id = shape_id;
  ctx->point = point;
  ctx->normal = normal;
  ctx->fraction = fraction;
  return fraction;
}

typedef struct OverlapPointCtx {
  b2Vec2 point;
  bool include_sensors;
  uint8_t *out_bytes;
  size_t out_cap;
  uint32_t count;
} OverlapPointCtx;

static bool overlap_point_cb(b2ShapeId shape_id, void *context) {
  OverlapPointCtx *ctx = (OverlapPointCtx *)context;
  if (!ctx->include_sensors && b2Shape_IsSensor(shape_id)) {
    return true;
  }
  if (b2Shape_TestPoint(shape_id, ctx->point)) {
    b2BodyId bid = b2Shape_GetBody(shape_id);
    PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b2Body_GetUserData(bid);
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

typedef struct RaycastHit2DRec {
  double entity_id;
  float px;
  float py;
  float nx;
  float ny;
  float fraction;
} RaycastHit2DRec;

typedef struct RaycastAll2DCtx {
  bool include_sensors;
  RaycastHit2DRec *hits;
  uint32_t count;
  uint32_t cap;
} RaycastAll2DCtx;

static float raycast_all_2d_cb(b2ShapeId shape_id, b2Vec2 point, b2Vec2 normal, float fraction, void *context) {
  RaycastAll2DCtx *ctx = (RaycastAll2DCtx *)context;
  if (!ctx->include_sensors && b2Shape_IsSensor(shape_id)) return -1.0f;
  if (fraction == 0.0f && normal.x == 0.0f && normal.y == 0.0f) return -1.0f;
  PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(shape_id));
  if (!meta || !meta->active) return 1.0f;
  if (ctx->count == ctx->cap) {
    uint32_t next_cap = ctx->cap == 0u ? 16u : ctx->cap * 2u;
    RaycastHit2DRec *next = (RaycastHit2DRec *)realloc(ctx->hits, (size_t)next_cap * sizeof(RaycastHit2DRec));
    if (!next) return 0.0f;
    ctx->hits = next;
    ctx->cap = next_cap;
  }
  RaycastHit2DRec *rec = &ctx->hits[ctx->count++];
  rec->entity_id = (double)meta->entity_id;
  rec->px = point.x;
  rec->py = point.y;
  rec->nx = normal.x;
  rec->ny = normal.y;
  rec->fraction = fraction;
  return 1.0f;
}

static int cmp_raycast_hit_2d(const void *a, const void *b) {
  float fa = ((const RaycastHit2DRec *)a)->fraction;
  float fb = ((const RaycastHit2DRec *)b)->fraction;
  return (fa > fb) - (fa < fb);
}

typedef struct OverlapAabb2DCtx {
  bool include_sensors;
  uint8_t *out_bytes;
  size_t out_cap;
  uint32_t count;
} OverlapAabb2DCtx;

static bool overlap_aabb_2d_cb(b2ShapeId shape_id, void *context) {
  OverlapAabb2DCtx *ctx = (OverlapAabb2DCtx *)context;
  if (!ctx->include_sensors && b2Shape_IsSensor(shape_id)) return true;
  PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(shape_id));
  if (meta && meta->active) {
    uint32_t idx = ctx->count++;
    size_t off = 4u + (size_t)idx * 8u;
    if (off + 8u <= ctx->out_cap) {
      physics_wr_f64(ctx->out_bytes + off, (double)meta->entity_id);
    }
  }
  return true;
}

#define MOVER2D_MAX_PLANES 16

typedef struct Mover2DCtx {
  uint64_t exclude_entity;
  b2CollisionPlane planes[MOVER2D_MAX_PLANES];
  int count;
  bool collided;
  bool grounded;
  b2Vec2 hit_normal;
  uint64_t hit_entity;
} Mover2DCtx;

static bool mover2d_plane_cb(b2ShapeId shape_id, const b2PlaneResult *plane, void *context) {
  Mover2DCtx *ctx = (Mover2DCtx *)context;
  if (!plane || !plane->hit) return true;
  if (b2Shape_IsSensor(shape_id)) return true;
  b2BodyId body_id = b2Shape_GetBody(shape_id);
  PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b2Body_GetUserData(body_id);
  uint64_t eid = (meta && meta->active) ? meta->entity_id : 0u;
  if (ctx->exclude_entity != 0u && eid == ctx->exclude_entity) return true;
  if (ctx->count < MOVER2D_MAX_PLANES) {
    ctx->planes[ctx->count].plane = plane->plane;
    ctx->planes[ctx->count].pushLimit = 1e30f;
    ctx->planes[ctx->count].push = 0.0f;
    ctx->planes[ctx->count].clipVelocity = true;
    ctx->count++;
  }
  if (!ctx->collided) {
    ctx->collided = true;
    ctx->hit_normal = plane->plane.normal;
    ctx->hit_entity = eid;
  }
  if (plane->plane.normal.y > 0.5f) {
    ctx->grounded = true;
    ctx->hit_normal = plane->plane.normal;
    ctx->hit_entity = eid;
  }
  return true;
}

static int physics2d_invoke(
  void *user_data,
  uint32_t op,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
) {
  Physics2DState *st = (Physics2DState *)user_data;
  *out_len = 0;

  switch (op) {
    case OP_CREATE_WORLD: {
      if (in_len < 8u || out_cap < 4u) return ERR_INVALID_ARGS;
      float gx = physics_rd_f32(in_bytes + 0u);
      float gy = physics_rd_f32(in_bytes + 4u);
      uint32_t world_idx = 0u;
      PhysicsWorldMeta *w = physics_pool_alloc_world(&st->pool, &world_idx);
      if (!w) return ERR_CAPACITY_EXCEEDED;
      b2WorldDef wdef = b2DefaultWorldDef();
      wdef.gravity = (b2Vec2){ gx, gy };
      st->world_ids[world_idx] = b2CreateWorld(&wdef);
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
        st->body_ids[cur] = b2_nullBodyId;
        st->shape_ids[cur] = b2_nullShapeId;
        st->chain_ids[cur] = b2_nullChainId;
        cur = st->pool.bodies[cur].next_in_world;
      }
      for (uint32_t j = 0; j < PHYSICS2D_MAX_JOINTS; j++) {
        if (st->joints[j].active && st->joints[j].world_slot == world_idx) {
          st->joints[j].active = false;
          st->joints[j].joint_id = b2_nullJointId;
        }
      }
      b2DestroyWorld(st->world_ids[world_idx]);
      st->world_ids[world_idx] = b2_nullWorldId;
      physics_pool_release_world(&st->pool, world_idx);
      return 0;
    }

    case OP_CREATE_BODY: {
      if (in_len < 92u || out_cap < 4u) return ERR_INVALID_ARGS;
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
      if (in_len < 4u + BODY2D_SET_STATE_PAYLOAD_BYTES) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_set_body_state(st, world_idx, in_bytes + 4u);
    }

    case OP_UPDATE_BODY: {
      if (in_len < 4u + BODY2D_UPDATE_PAYLOAD_BYTES) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_update_body(st, world_idx, in_bytes + 4u);
    }

    case OP_APPLY_IMPULSE: {
      if (in_len < 4u + BODY2D_IMPULSE_PAYLOAD_BYTES) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      return exec_apply_impulse(
        st,
        world_idx,
        physics_rd_u32(in_bytes + 4u),
        physics_rd_f32(in_bytes + 8u),
        physics_rd_f32(in_bytes + 12u)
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
        &kBatchLayout2D,
        is_body_valid_2d,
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
        &kBatchLayout2D,
        is_body_valid_2d,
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
      if (in_len < 28u || out_cap < 32u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b2Vec2 origin = { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u) };
      b2Vec2 translation = { physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 20u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 24u);
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      RaycastClosestCtx ctx = {
        .include_sensors = include_sensors != 0u,
        .hit = false,
        .shape_id = b2_nullShapeId,
        .point = { 0.0f, 0.0f },
        .normal = { 0.0f, 0.0f },
        .fraction = 1.0f
      };
      b2World_CastRay(st->world_ids[world_idx], origin, translation, filter, raycast_closest_cb, &ctx);
      if (!ctx.hit || !b2Shape_IsValid(ctx.shape_id)) {
        physics_wr_u32(out_bytes + 0u, 0u);
        *out_len = 4u;
        return 0;
      }
      PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ctx.shape_id));
      physics_wr_u32(out_bytes + 0u, 1u);
      physics_wr_f64(out_bytes + 4u, (meta && meta->active) ? (double)meta->entity_id : 0.0);
      physics_wr_f32(out_bytes + 12u, ctx.point.x);
      physics_wr_f32(out_bytes + 16u, ctx.point.y);
      physics_wr_f32(out_bytes + 20u, ctx.normal.x);
      physics_wr_f32(out_bytes + 24u, ctx.normal.y);
      physics_wr_f32(out_bytes + 28u, ctx.fraction);
      *out_len = 32u;
      return 0;
    }

    case OP_OVERLAP_POINT: {
      if (in_len < 20u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      float px = physics_rd_f32(in_bytes + 4u);
      float py = physics_rd_f32(in_bytes + 8u);
      uint32_t mask_bits = physics_rd_u32(in_bytes + 12u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 16u);
      OverlapPointCtx ctx = {
        .point = { px, py },
        .include_sensors = include_sensors != 0u,
        .out_bytes = out_bytes,
        .out_cap = out_cap,
        .count = 0u
      };
      b2AABB aabb = { { px - 0.001f, py - 0.001f }, { px + 0.001f, py + 0.001f } };
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      b2World_OverlapAABB(st->world_ids[world_idx], aabb, filter, overlap_point_cb, &ctx);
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
      if (in_len < 12u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b2Vec2 g = { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u) };
      b2World_SetGravity(st->world_ids[world_idx], g);
      return 0;
    }

    case OP_APPLY_FORCE: {
      if (in_len < 16u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b2Body_ApplyForceToCenter(st->body_ids[slot_idx], (b2Vec2){ physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u) }, true);
      return 0;
    }

    case OP_APPLY_FORCE_AT_POINT: {
      if (in_len < 24u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b2Vec2 f = { physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u) };
      b2Vec2 p = { physics_rd_f32(in_bytes + 16u), physics_rd_f32(in_bytes + 20u) };
      b2Body_ApplyForce(st->body_ids[slot_idx], f, p, true);
      return 0;
    }

    case OP_APPLY_IMPULSE_AT_POINT: {
      if (in_len < 24u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b2Vec2 imp = { physics_rd_f32(in_bytes + 8u), physics_rd_f32(in_bytes + 12u) };
      b2Vec2 p = { physics_rd_f32(in_bytes + 16u), physics_rd_f32(in_bytes + 20u) };
      b2Body_ApplyLinearImpulse(st->body_ids[slot_idx], imp, p, true);
      return 0;
    }

    case OP_APPLY_TORQUE: {
      if (in_len < 12u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b2Body_ApplyTorque(st->body_ids[slot_idx], physics_rd_f32(in_bytes + 8u), true);
      return 0;
    }

    case OP_APPLY_ANGULAR_IMPULSE: {
      if (in_len < 12u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b2Body_ApplyAngularImpulse(st->body_ids[slot_idx], physics_rd_f32(in_bytes + 8u), true);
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
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      b2Body_SetAwake(st->body_ids[slot_idx], physics_rd_u32(in_bytes + 8u) != 0u);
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
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;
      if (physics_rd_u32(in_bytes + 8u) != 0u) b2Body_Enable(st->body_ids[slot_idx]);
      else b2Body_Disable(st->body_ids[slot_idx]);
      return 0;
    }

    case OP_RAYCAST_ALL: {
      if (in_len < 28u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b2Vec2 origin = { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u) };
      b2Vec2 translation = { physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 20u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 24u);
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      RaycastAll2DCtx ctx = { .include_sensors = include_sensors != 0u, .hits = NULL, .count = 0u, .cap = 0u };
      b2World_CastRay(st->world_ids[world_idx], origin, translation, filter, raycast_all_2d_cb, &ctx);
      if (ctx.count > 1u) {
        qsort(ctx.hits, ctx.count, sizeof(RaycastHit2DRec), cmp_raycast_hit_2d);
      }
      size_t required = 4u + (size_t)ctx.count * 28u;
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
        physics_wr_f32(out_bytes + off + 16u, ctx.hits[i].nx);
        physics_wr_f32(out_bytes + off + 20u, ctx.hits[i].ny);
        physics_wr_f32(out_bytes + off + 24u, ctx.hits[i].fraction);
        off += 28u;
      }
      free(ctx.hits);
      *out_len = required;
      return 0;
    }

    case OP_OVERLAP_AABB: {
      if (in_len < 28u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      b2AABB aabb = {
        { physics_rd_f32(in_bytes + 4u), physics_rd_f32(in_bytes + 8u) },
        { physics_rd_f32(in_bytes + 12u), physics_rd_f32(in_bytes + 16u) }
      };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 20u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 24u);
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      OverlapAabb2DCtx ctx = { .include_sensors = include_sensors != 0u, .out_bytes = out_bytes, .out_cap = out_cap, .count = 0u };
      b2World_OverlapAABB(st->world_ids[world_idx], aabb, filter, overlap_aabb_2d_cb, &ctx);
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
      if (in_len < 40u || out_cap < 32u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t shape_kind = physics_rd_u32(in_bytes + 4u); /* 0=box, 1=circle */
      float p0 = physics_rd_f32(in_bytes + 8u);
      float p1 = physics_rd_f32(in_bytes + 12u);
      float ox = physics_rd_f32(in_bytes + 16u);
      float oy = physics_rd_f32(in_bytes + 20u);
      b2Vec2 translation = { physics_rd_f32(in_bytes + 24u), physics_rd_f32(in_bytes + 28u) };
      uint32_t mask_bits = physics_rd_u32(in_bytes + 32u);
      uint32_t include_sensors = physics_rd_u32(in_bytes + 36u);
      b2ShapeProxy proxy;
      if (shape_kind == 1u) {
        b2Vec2 pt = { ox, oy };
        proxy = b2MakeProxy(&pt, 1, p0 > 0.001f ? p0 : 0.001f);
      } else {
        float hx = p0 > 0.001f ? p0 : 0.001f;
        float hy = p1 > 0.001f ? p1 : 0.001f;
        b2Vec2 pts[4] = {
          { ox - hx, oy - hy },
          { ox + hx, oy - hy },
          { ox + hx, oy + hy },
          { ox - hx, oy + hy }
        };
        proxy = b2MakeProxy(pts, 4, 0.0f);
      }
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      RaycastClosestCtx ctx = {
        .include_sensors = include_sensors != 0u,
        .hit = false,
        .shape_id = b2_nullShapeId,
        .point = { 0.0f, 0.0f },
        .normal = { 0.0f, 0.0f },
        .fraction = 1.0f
      };
      b2World_CastShape(st->world_ids[world_idx], &proxy, translation, filter, raycast_closest_cb, &ctx);
      if (!ctx.hit || !b2Shape_IsValid(ctx.shape_id)) {
        physics_wr_u32(out_bytes + 0u, 0u);
        *out_len = 4u;
        return 0;
      }
      PhysicsBodyMeta *meta = (PhysicsBodyMeta *)b2Body_GetUserData(b2Shape_GetBody(ctx.shape_id));
      physics_wr_u32(out_bytes + 0u, 1u);
      physics_wr_f64(out_bytes + 4u, (meta && meta->active) ? (double)meta->entity_id : 0.0);
      physics_wr_f32(out_bytes + 12u, ctx.point.x);
      physics_wr_f32(out_bytes + 16u, ctx.point.y);
      physics_wr_f32(out_bytes + 20u, ctx.normal.x);
      physics_wr_f32(out_bytes + 24u, ctx.normal.y);
      physics_wr_f32(out_bytes + 28u, ctx.fraction);
      *out_len = 32u;
      return 0;
    }

    case OP_CLEAR_BODY_SHAPES: {
      if (in_len < 8u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;

      if (b2Chain_IsValid(st->chain_ids[slot_idx])) {
        b2DestroyChain(st->chain_ids[slot_idx]);
        st->chain_ids[slot_idx] = b2_nullChainId;
      }
      int count = b2Body_GetShapeCount(st->body_ids[slot_idx]);
      if (count > 0) {
        b2ShapeId stack_shapes[32];
        b2ShapeId *shapes = count <= 32 ? stack_shapes : (b2ShapeId *)malloc((size_t)count * sizeof(b2ShapeId));
        if (!shapes) return ERR_OUT_OF_MEMORY;
        int got = b2Body_GetShapes(st->body_ids[slot_idx], shapes, count);
        for (int i = 0; i < got; i++) {
          if (b2Shape_IsValid(shapes[i])) {
            b2DestroyShape(shapes[i], true);
          }
        }
        if (shapes != stack_shapes) free(shapes);
      }
      st->shape_ids[slot_idx] = b2_nullShapeId;
      return 0;
    }

    case OP_ADD_SHAPE: {
      if (in_len < 56u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t handle = physics_rd_u32(in_bytes + 4u);
      uint32_t shape_kind = physics_rd_u32(in_bytes + 8u);
      float p0 = physics_rd_f32(in_bytes + 12u);
      float p1 = physics_rd_f32(in_bytes + 16u);
      float ox = physics_rd_f32(in_bytes + 20u);
      float oy = physics_rd_f32(in_bytes + 24u);
      float friction = physics_rd_f32(in_bytes + 28u);
      float restitution = physics_rd_f32(in_bytes + 32u);
      float density = physics_rd_f32(in_bytes + 36u);
      uint32_t flags = physics_rd_u32(in_bytes + 40u);
      uint32_t cat_bits = physics_rd_u32(in_bytes + 44u);
      uint32_t mask_bits = physics_rd_u32(in_bytes + 48u);
      uint32_t pt_count = physics_rd_u32(in_bytes + 52u);

      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t slot_idx = 0u;
      PhysicsBodyMeta *meta = physics_pool_find_body(&st->pool, handle, &slot_idx);
      if (!meta || meta->world_slot != world_idx || !b2Body_IsValid(st->body_ids[slot_idx])) return ERR_INVALID_HANDLE;

      b2BodyId body_id = st->body_ids[slot_idx];
      bool is_sensor = (flags & 1u) != 0u;
      bool is_loop = (flags & 2u) != 0u;

      if (shape_kind == 4u) {
        uint32_t min_pts = is_loop ? 4u : 2u;
        if (pt_count < min_pts || in_len < 56u + (size_t)pt_count * 8u) return ERR_INVALID_ARGS;
        /* Box2D treats points[0] and points[count-1] of an open chain as non-colliding ghost vertices.
           Synthesize collinear ghost endpoints so every user-provided segment collides as drawn. */
        uint32_t b2_count = is_loop ? pt_count : (pt_count + 2u);
        b2Vec2 *pts = (b2Vec2 *)malloc((size_t)b2_count * sizeof(b2Vec2));
        if (!pts) return ERR_OUT_OF_MEMORY;
        uint32_t dst_off = is_loop ? 0u : 1u;
        for (uint32_t i = 0; i < pt_count; i++) {
          pts[dst_off + i].x = physics_rd_f32(in_bytes + 56u + (size_t)i * 8u) + ox;
          pts[dst_off + i].y = physics_rd_f32(in_bytes + 56u + (size_t)i * 8u + 4u) + oy;
        }
        if (!is_loop) {
          pts[0].x = 2.0f * pts[1].x - pts[2].x;
          pts[0].y = 2.0f * pts[1].y - pts[2].y;
          pts[b2_count - 1u].x = 2.0f * pts[b2_count - 2u].x - pts[b2_count - 3u].x;
          pts[b2_count - 1u].y = 2.0f * pts[b2_count - 2u].y - pts[b2_count - 3u].y;
        }
        b2SurfaceMaterial mat = b2DefaultSurfaceMaterial();
        mat.friction = friction;
        mat.restitution = restitution;
        b2ChainDef cdef = b2DefaultChainDef();
        cdef.points = pts;
        cdef.count = (int)b2_count;
        cdef.materials = &mat;
        cdef.materialCount = 1;
        cdef.isLoop = is_loop;
        cdef.filter.categoryBits = (uint64_t)cat_bits;
        cdef.filter.maskBits = (uint64_t)mask_bits;
        cdef.enableSensorEvents = true;
        b2ChainId cid = b2CreateChain(body_id, &cdef);
        free(pts);
        if (!b2Chain_IsValid(cid)) return ERR_INVALID_ARGS;
        st->chain_ids[slot_idx] = cid;
        return 0;
      }

      b2ShapeDef sdef = b2DefaultShapeDef();
      sdef.density = density;
      sdef.material.friction = friction;
      sdef.material.restitution = restitution;
      sdef.isSensor = is_sensor;
      sdef.enableContactEvents = true;
      sdef.enableSensorEvents = true;
      sdef.filter.categoryBits = (uint64_t)cat_bits;
      sdef.filter.maskBits = (uint64_t)mask_bits;

      b2ShapeId sid = b2_nullShapeId;
      if (shape_kind == 1u) {
        b2Circle circle = { { ox, oy }, p0 > 0.001f ? p0 : 0.5f };
        sid = b2CreateCircleShape(body_id, &sdef, &circle);
      } else if (shape_kind == 2u) {
        float r = p0 > 0.001f ? p0 : 0.25f;
        float hh = p1 > 0.001f ? p1 : 0.5f;
        b2Capsule cap = { { ox, oy - hh }, { ox, oy + hh }, r };
        sid = b2CreateCapsuleShape(body_id, &sdef, &cap);
      } else if (shape_kind == 3u) {
        if (pt_count < 3u || pt_count > B2_MAX_POLYGON_VERTICES || in_len < 56u + (size_t)pt_count * 8u) {
          return ERR_INVALID_ARGS;
        }
        b2Vec2 pts[B2_MAX_POLYGON_VERTICES];
        for (uint32_t i = 0; i < pt_count; i++) {
          pts[i].x = physics_rd_f32(in_bytes + 56u + (size_t)i * 8u);
          pts[i].y = physics_rd_f32(in_bytes + 56u + (size_t)i * 8u + 4u);
        }
        b2Hull hull = b2ComputeHull(pts, (int)pt_count);
        if (hull.count < 3) return ERR_INVALID_ARGS;
        b2Polygon poly = b2MakeOffsetPolygon(&hull, (b2Vec2){ ox, oy }, b2Rot_identity);
        sid = b2CreatePolygonShape(body_id, &sdef, &poly);
      } else {
        float hx = p0 > 0.001f ? p0 : 0.5f;
        float hy = p1 > 0.001f ? p1 : 0.5f;
        b2Polygon box = b2MakeOffsetBox(hx, hy, (b2Vec2){ ox, oy }, b2Rot_identity);
        sid = b2CreatePolygonShape(body_id, &sdef, &box);
      }
      if (!b2Shape_IsValid(sid)) return ERR_INVALID_ARGS;
      if (!b2Shape_IsValid(st->shape_ids[slot_idx])) {
        st->shape_ids[slot_idx] = sid;
      }
      return 0;
    }

    case OP_CREATE_JOINT: {
      if (in_len < 64u || out_cap < 4u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t jtype = physics_rd_u32(in_bytes + 4u);
      uint32_t handle_a = physics_rd_u32(in_bytes + 8u);
      uint32_t handle_b = physics_rd_u32(in_bytes + 12u);
      float ax = physics_rd_f32(in_bytes + 16u);
      float ay = physics_rd_f32(in_bytes + 20u);
      float bx = physics_rd_f32(in_bytes + 24u);
      float by = physics_rd_f32(in_bytes + 28u);
      float axis_x = physics_rd_f32(in_bytes + 32u);
      float axis_y = physics_rd_f32(in_bytes + 36u);
      float f0 = physics_rd_f32(in_bytes + 40u);
      float f1 = physics_rd_f32(in_bytes + 44u);
      float f2 = physics_rd_f32(in_bytes + 48u);
      float f3 = physics_rd_f32(in_bytes + 52u);
      float f4 = physics_rd_f32(in_bytes + 56u);
      uint32_t flags = physics_rd_u32(in_bytes + 60u);

      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t slot_a = 0u, slot_b = 0u;
      PhysicsBodyMeta *ma = physics_pool_find_body(&st->pool, handle_a, &slot_a);
      PhysicsBodyMeta *mb = physics_pool_find_body(&st->pool, handle_b, &slot_b);
      if (!ma || !mb || ma->world_slot != world_idx || mb->world_slot != world_idx) return ERR_INVALID_HANDLE;
      if (!b2Body_IsValid(st->body_ids[slot_a]) || !b2Body_IsValid(st->body_ids[slot_b])) return ERR_INVALID_HANDLE;

      uint32_t jslot = PHYSICS2D_MAX_JOINTS;
      for (uint32_t i = 0; i < PHYSICS2D_MAX_JOINTS; i++) {
        if (!st->joints[i].active) {
          jslot = i;
          break;
        }
      }
      if (jslot == PHYSICS2D_MAX_JOINTS) return ERR_CAPACITY_EXCEEDED;

      bool collide = (flags & 1u) != 0u;
      bool enable_limit = (flags & 2u) != 0u;
      bool enable_motor = (flags & 4u) != 0u;
      bool enable_spring = (flags & 8u) != 0u;
      b2JointId jid = b2_nullJointId;

      if (jtype == 0u) {
        b2DistanceJointDef jd = b2DefaultDistanceJointDef();
        jd.bodyIdA = st->body_ids[slot_a];
        jd.bodyIdB = st->body_ids[slot_b];
        jd.localAnchorA = (b2Vec2){ ax, ay };
        jd.localAnchorB = (b2Vec2){ bx, by };
        jd.length = f0 > 0.001f ? f0 : 1.0f;
        jd.enableLimit = enable_limit;
        if (enable_limit) {
          jd.minLength = f1 > 0.001f ? f1 : 0.001f;
          jd.maxLength = f2 >= jd.minLength ? f2 : jd.minLength;
        }
        jd.enableSpring = enable_spring;
        if (enable_spring) {
          jd.hertz = f3 > 0.0f ? f3 : 4.0f;
          jd.dampingRatio = f4 >= 0.0f ? f4 : 0.5f;
        }
        jd.collideConnected = collide;
        jid = b2CreateDistanceJoint(st->world_ids[world_idx], &jd);
      } else if (jtype == 1u) {
        b2RevoluteJointDef jd = b2DefaultRevoluteJointDef();
        jd.bodyIdA = st->body_ids[slot_a];
        jd.bodyIdB = st->body_ids[slot_b];
        jd.localAnchorA = (b2Vec2){ ax, ay };
        jd.localAnchorB = (b2Vec2){ bx, by };
        jd.enableLimit = enable_limit;
        jd.lowerAngle = f0;
        jd.upperAngle = f1;
        jd.enableMotor = enable_motor;
        jd.motorSpeed = f2;
        jd.maxMotorTorque = f3;
        jd.collideConnected = collide;
        jid = b2CreateRevoluteJoint(st->world_ids[world_idx], &jd);
      } else if (jtype == 2u) {
        b2PrismaticJointDef jd = b2DefaultPrismaticJointDef();
        jd.bodyIdA = st->body_ids[slot_a];
        jd.bodyIdB = st->body_ids[slot_b];
        jd.localAnchorA = (b2Vec2){ ax, ay };
        jd.localAnchorB = (b2Vec2){ bx, by };
        float alen = sqrtf(axis_x * axis_x + axis_y * axis_y);
        jd.localAxisA = alen > 1e-5f ? (b2Vec2){ axis_x / alen, axis_y / alen } : (b2Vec2){ 1.0f, 0.0f };
        jd.enableLimit = enable_limit;
        jd.lowerTranslation = f0;
        jd.upperTranslation = f1;
        jd.enableMotor = enable_motor;
        jd.motorSpeed = f2;
        jd.maxMotorForce = f3;
        jd.collideConnected = collide;
        jid = b2CreatePrismaticJoint(st->world_ids[world_idx], &jd);
      } else if (jtype == 3u) {
        b2WeldJointDef jd = b2DefaultWeldJointDef();
        jd.bodyIdA = st->body_ids[slot_a];
        jd.bodyIdB = st->body_ids[slot_b];
        jd.localAnchorA = (b2Vec2){ ax, ay };
        jd.localAnchorB = (b2Vec2){ bx, by };
        jd.linearHertz = f0;
        jd.angularHertz = f1;
        jd.linearDampingRatio = f2 > 0.0f ? f2 : 1.0f;
        jd.angularDampingRatio = f3 > 0.0f ? f3 : 1.0f;
        jd.collideConnected = collide;
        jid = b2CreateWeldJoint(st->world_ids[world_idx], &jd);
      } else if (jtype == 4u) {
        b2MotorJointDef jd = b2DefaultMotorJointDef();
        jd.bodyIdA = st->body_ids[slot_a];
        jd.bodyIdB = st->body_ids[slot_b];
        jd.linearOffset = (b2Vec2){ ax, ay };
        jd.angularOffset = f0;
        jd.maxForce = f1 > 0.0f ? f1 : 100.0f;
        jd.maxTorque = f2 > 0.0f ? f2 : 100.0f;
        jd.correctionFactor = f3 > 0.0f ? f3 : 0.3f;
        jd.collideConnected = collide;
        jid = b2CreateMotorJoint(st->world_ids[world_idx], &jd);
      } else {
        return ERR_INVALID_ARGS;
      }

      if (!b2Joint_IsValid(jid)) return ERR_INVALID_ARGS;
      st->joints[jslot].active = true;
      st->joints[jslot].world_slot = world_idx;
      st->joints[jslot].generation = (st->joints[jslot].generation + 1u) & 0xFFFFFu;
      if (st->joints[jslot].generation == 0u) st->joints[jslot].generation = 1u;
      uint32_t jhandle = (st->joints[jslot].generation << 12u) | jslot;
      st->joints[jslot].handle = jhandle;
      st->joints[jslot].joint_id = jid;
      physics_wr_u32(out_bytes, jhandle);
      *out_len = 4u;
      return 0;
    }

    case OP_DESTROY_JOINT: {
      if (in_len < 8u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      uint32_t jhandle = physics_rd_u32(in_bytes + 4u);
      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;
      uint32_t jslot = jhandle & 0xFFFu;
      if (jslot >= PHYSICS2D_MAX_JOINTS || !st->joints[jslot].active ||
          st->joints[jslot].handle != jhandle || st->joints[jslot].world_slot != world_idx) {
        return 0;
      }
      if (b2Joint_IsValid(st->joints[jslot].joint_id)) {
        b2DestroyJoint(st->joints[jslot].joint_id);
      }
      st->joints[jslot].active = false;
      st->joints[jslot].joint_id = b2_nullJointId;
      return 0;
    }

    case OP_MOVE_CHARACTER: {
      if (in_len < 44u || out_cap < 28u) return ERR_INVALID_ARGS;
      uint32_t wid = physics_rd_u32(in_bytes + 0u);
      float x = physics_rd_f32(in_bytes + 4u);
      float y = physics_rd_f32(in_bytes + 8u);
      float radius = physics_rd_f32(in_bytes + 12u);
      float half_len = physics_rd_f32(in_bytes + 16u);
      float dx = physics_rd_f32(in_bytes + 20u);
      float dy = physics_rd_f32(in_bytes + 24u);
      uint32_t max_iters = physics_rd_u32(in_bytes + 28u);
      uint32_t mask_bits = physics_rd_u32(in_bytes + 32u);
      uint64_t exclude_entity = (uint64_t)physics_rd_f64(in_bytes + 36u);

      uint32_t world_idx = 0u;
      if (!physics_pool_find_world(&st->pool, wid, &world_idx)) return ERR_INVALID_HANDLE;

      if (radius < 0.01f) radius = 0.01f;
      if (half_len < 0.0f) half_len = 0.0f;
      if (max_iters == 0u) max_iters = 4u;
      if (max_iters > 8u) max_iters = 8u;

      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;

      b2Vec2 pos = { x, y };
      b2Vec2 target = { dx, dy };
      bool any_collided = false;
      bool any_grounded = false;
      b2Vec2 best_normal = { 0.0f, 0.0f };
      uint64_t best_entity = 0u;

      for (uint32_t iter = 0; iter < max_iters; iter++) {
        b2Vec2 candidate = { pos.x + target.x, pos.y + target.y };
        b2Capsule cap = {
          .center1 = { candidate.x, candidate.y - half_len },
          .center2 = { candidate.x, candidate.y + half_len },
          .radius = radius
        };
        Mover2DCtx mctx;
        memset(&mctx, 0, sizeof(mctx));
        mctx.exclude_entity = exclude_entity;
        b2World_CollideMover(st->world_ids[world_idx], &cap, filter, mover2d_plane_cb, &mctx);
        if (mctx.count == 0) {
          pos = candidate;
          break;
        }
        if (mctx.collided) {
          if (!any_collided || mctx.grounded) {
            best_normal = mctx.hit_normal;
            best_entity = mctx.hit_entity;
          }
          any_collided = true;
        }
        if (mctx.grounded) any_grounded = true;

        b2PlaneSolverResult solved = b2SolvePlanes(target, mctx.planes, mctx.count);
        pos.x += solved.translation.x;
        pos.y += solved.translation.y;

        b2Vec2 rem = { target.x - solved.translation.x, target.y - solved.translation.y };
        target = b2ClipVector(rem, mctx.planes, mctx.count);
        if (target.x * target.x + target.y * target.y < 1e-8f) {
          break;
        }
      }

      uint32_t out_flags = (any_collided ? 1u : 0u) | (any_grounded ? 2u : 0u);
      physics_wr_f32(out_bytes + 0u, pos.x);
      physics_wr_f32(out_bytes + 4u, pos.y);
      physics_wr_u32(out_bytes + 8u, out_flags);
      physics_wr_f32(out_bytes + 12u, best_normal.x);
      physics_wr_f32(out_bytes + 16u, best_normal.y);
      physics_wr_f64(out_bytes + 20u, (double)best_entity);
      *out_len = 28u;
      return 0;
    }

    default:
      return ERR_UNKNOWN_OP;
  }
}

static void physics2d_shutdown(void *user_data) {
  Physics2DState *st = (Physics2DState *)user_data;
  if (!st) return;
  for (uint32_t i = 0; i < PHYSICS_MAX_WORLDS; i++) {
    if (st->pool.worlds[i].active) {
      b2DestroyWorld(st->world_ids[i]);
      physics_pool_release_world(&st->pool, i);
    }
  }
  free(st);
}

PARTS_AND_PATTERNS_PLUGIN_EXPORT int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
  if (!api || api->abi_version != PARTS_AND_PATTERNS_SCHEMA_ABI_VERSION || !api->register_js_addon) {
    return -1;
  }
  Physics2DState *st = (Physics2DState *)calloc(1, sizeof(Physics2DState));
  if (!st) return -2;
  physics_pool_init(&st->pool);
  if (api->register_js_addon("physics2d", physics2d_invoke, physics2d_shutdown, st) != 0) {
    free(st);
    return -3;
  }
  if (api->register_capability) {
    api->register_capability(PARTS_AND_PATTERNS_CAP_PHYSICS2D, (void *)physics2d_invoke);
  }
  return 0;
}
