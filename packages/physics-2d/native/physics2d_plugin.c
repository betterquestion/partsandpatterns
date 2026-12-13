#include "parts_and_patterns_plugin_abi.h"

#include <box2d/box2d.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define PARTS_AND_PATTERNS_PLUGIN_EXPORT __declspec(dllexport)
#else
#define PARTS_AND_PATTERNS_PLUGIN_EXPORT __attribute__((visibility("default")))
#endif

enum Physics2DOp {
  OP_CREATE_WORLD = 1,
  OP_DESTROY_WORLD = 2,
  OP_CREATE_BODY = 3,
  OP_DESTROY_BODY = 4,
  OP_SET_BODY_STATE = 5,
  OP_APPLY_IMPULSE = 6,
  OP_STEP_AND_SYNC = 7,
  OP_RAYCAST = 8,
  OP_OVERLAP_POINT = 9,
  OP_UPDATE_BODY = 10,
  OP_READ_PENDING_STEP = 11
};

#define MAX_WORLDS 16
#define MAX_BODIES 4096
#define BODY_INDEX_BITS 12
#define BODY_INDEX_MASK 0xFFFu
#define BODY_GEN_MAX 0xFFFFFu

#define ERR_UNKNOWN_OP -1
#define ERR_INVALID_ARGS -2
#define ERR_CAPACITY_EXCEEDED -3
#define ERR_INVALID_HANDLE -4
#define ERR_BUFFER_TOO_SMALL -5
#define ERR_OUT_OF_MEMORY -6

typedef struct BodySlot {
  bool active;
  uint32_t world_slot;
  uint32_t generation;
  uint32_t handle;
  uint64_t entity_id;
  b2BodyId body_id;
  b2ShapeId shape_id;
} BodySlot;

typedef struct ActivePair {
  uint32_t handle_a;
  uint32_t handle_b;
  uint64_t entity_a;
  uint64_t entity_b;
} ActivePair;

typedef struct PendingEntityPair {
  uint64_t entity_a;
  uint64_t entity_b;
} PendingEntityPair;

typedef struct WorldSlot {
  bool active;
  b2WorldId world_id;
  ActivePair *active_contacts;
  size_t active_contact_count;
  size_t active_contact_cap;
  ActivePair *active_sensors;
  size_t active_sensor_count;
  size_t active_sensor_cap;
  PendingEntityPair *pending_contact_ends;
  size_t pending_contact_end_count;
  size_t pending_contact_end_cap;
  PendingEntityPair *pending_sensor_ends;
  size_t pending_sensor_end_count;
  size_t pending_sensor_end_cap;
  uint8_t *pending_step_buf;
  size_t pending_step_len;
  size_t pending_step_cap;
} WorldSlot;

typedef struct Physics2DState {
  WorldSlot worlds[MAX_WORLDS];
  BodySlot bodies[MAX_BODIES];
} Physics2DState;

static uint32_t rd_u32(const uint8_t *p) {
  uint32_t v = 0;
  memcpy(&v, p, 4);
  return v;
}

static float rd_f32(const uint8_t *p) {
  float v = 0.0f;
  memcpy(&v, p, 4);
  return v;
}

static double rd_f64(const uint8_t *p) {
  double v = 0.0;
  memcpy(&v, p, 8);
  return v;
}

static void wr_u32(uint8_t *p, uint32_t v) {
  memcpy(p, &v, 4);
}

static void wr_f32(uint8_t *p, float v) {
  memcpy(p, &v, 4);
}

static void wr_f64(uint8_t *p, double v) {
  memcpy(p, &v, 8);
}

static BodySlot *find_body(Physics2DState *st, uint32_t handle) {
  if (handle == 0) return NULL;
  uint32_t idx = handle & BODY_INDEX_MASK;
  if (idx >= MAX_BODIES) return NULL;
  BodySlot *slot = &st->bodies[idx];
  if (!slot->active || slot->handle != handle) return NULL;
  return slot;
}

static uint32_t next_body_handle(BodySlot *slot, uint32_t idx) {
  uint32_t gen = slot->generation + 1u;
  if (gen == 0u || gen > BODY_GEN_MAX) {
    gen = 1u;
  }
  slot->generation = gen;
  return (gen << BODY_INDEX_BITS) | (idx & BODY_INDEX_MASK);
}

static bool active_pair_push(
  ActivePair **arr,
  size_t *count,
  size_t *cap,
  uint32_t ha,
  uint32_t hb,
  uint64_t ea,
  uint64_t eb,
  bool ordered
) {
  for (size_t i = 0; i < *count; i++) {
    ActivePair *p = &(*arr)[i];
    if (ordered) {
      if (p->handle_a == ha && p->handle_b == hb) return true;
    } else {
      if ((p->handle_a == ha && p->handle_b == hb) || (p->handle_a == hb && p->handle_b == ha)) {
        return true;
      }
    }
  }
  if (*count == *cap) {
    size_t new_cap = *cap == 0 ? 16 : (*cap * 2);
    ActivePair *next = (ActivePair *)realloc(*arr, new_cap * sizeof(ActivePair));
    if (!next) return false;
    *arr = next;
    *cap = new_cap;
  }
  (*arr)[(*count)++] = (ActivePair){ ha, hb, ea, eb };
  return true;
}

static bool active_pair_remove(
  ActivePair *arr,
  size_t *count,
  uint32_t ha,
  uint32_t hb,
  bool ordered
) {
  for (size_t i = 0; i < *count; i++) {
    ActivePair *p = &arr[i];
    bool match = ordered
      ? (p->handle_a == ha && p->handle_b == hb)
      : ((p->handle_a == ha && p->handle_b == hb) || (p->handle_a == hb && p->handle_b == ha));
    if (match) {
      arr[i] = arr[--(*count)];
      return true;
    }
  }
  return false;
}

static bool pending_end_push(
  PendingEntityPair **arr,
  size_t *count,
  size_t *cap,
  uint64_t ea,
  uint64_t eb
) {
  if (*count == *cap) {
    size_t new_cap = *cap == 0 ? 16 : (*cap * 2);
    PendingEntityPair *next = (PendingEntityPair *)realloc(*arr, new_cap * sizeof(PendingEntityPair));
    if (!next) return false;
    *arr = next;
    *cap = new_cap;
  }
  (*arr)[(*count)++] = (PendingEntityPair){ ea, eb };
  return true;
}

static bool flush_body_pairs(WorldSlot *w, uint32_t handle) {
  bool ok = true;
  size_t i = 0;
  while (i < w->active_contact_count) {
    ActivePair p = w->active_contacts[i];
    if (p.handle_a == handle || p.handle_b == handle) {
      if (!pending_end_push(
            &w->pending_contact_ends,
            &w->pending_contact_end_count,
            &w->pending_contact_end_cap,
            p.entity_a,
            p.entity_b
          )) {
        ok = false;
      }
      w->active_contacts[i] = w->active_contacts[--w->active_contact_count];
    } else {
      i++;
    }
  }

  i = 0;
  while (i < w->active_sensor_count) {
    ActivePair p = w->active_sensors[i];
    if (p.handle_a == handle || p.handle_b == handle) {
      if (!pending_end_push(
            &w->pending_sensor_ends,
            &w->pending_sensor_end_count,
            &w->pending_sensor_end_cap,
            p.entity_a,
            p.entity_b
          )) {
        ok = false;
      }
      w->active_sensors[i] = w->active_sensors[--w->active_sensor_count];
    } else {
      i++;
    }
  }
  return ok;
}

static void free_world_buffers(WorldSlot *w) {
  free(w->active_contacts);
  w->active_contacts = NULL;
  w->active_contact_count = 0;
  w->active_contact_cap = 0;

  free(w->active_sensors);
  w->active_sensors = NULL;
  w->active_sensor_count = 0;
  w->active_sensor_cap = 0;

  free(w->pending_contact_ends);
  w->pending_contact_ends = NULL;
  w->pending_contact_end_count = 0;
  w->pending_contact_end_cap = 0;

  free(w->pending_sensor_ends);
  w->pending_sensor_ends = NULL;
  w->pending_sensor_end_count = 0;
  w->pending_sensor_end_cap = 0;

  free(w->pending_step_buf);
  w->pending_step_buf = NULL;
  w->pending_step_len = 0;
  w->pending_step_cap = 0;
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

  if (shape_kind == 1) {
    b2Circle circle = { { 0.0f, 0.0f }, p0 > 0.001f ? p0 : 0.5f };
    return b2CreateCircleShape(body_id, &sdef, &circle);
  } else if (shape_kind == 2) {
    float radius = p0 > 0.001f ? p0 : 0.25f;
    float half_h = p1 > 0.001f ? p1 : 0.5f;
    b2Capsule cap = { { 0.0f, -half_h }, { 0.0f, half_h }, radius };
    return b2CreateCapsuleShape(body_id, &sdef, &cap);
  } else {
    b2Polygon box = b2MakeBox(p0 > 0.001f ? p0 : 0.5f, p1 > 0.001f ? p1 : 0.5f);
    return b2CreatePolygonShape(body_id, &sdef, &box);
  }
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
    BodySlot *slot = (BodySlot *)b2Body_GetUserData(bid);
    if (slot) {
      uint32_t idx = ctx->count++;
      size_t off = 4 + (size_t)idx * 8;
      if (off + 8 <= ctx->out_cap) {
        wr_f64(ctx->out_bytes + off, (double)slot->entity_id);
      }
    }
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
      if (in_len < 8 || out_cap < 4) return ERR_INVALID_ARGS;
      float gx = rd_f32(in_bytes + 0);
      float gy = rd_f32(in_bytes + 4);
      for (uint32_t i = 0; i < MAX_WORLDS; i++) {
        if (!st->worlds[i].active) {
          b2WorldDef wdef = b2DefaultWorldDef();
          wdef.gravity = (b2Vec2){ gx, gy };
          st->worlds[i].world_id = b2CreateWorld(&wdef);
          st->worlds[i].active = true;
          wr_u32(out_bytes, i + 1);
          *out_len = 4;
          return 0;
        }
      }
      return ERR_CAPACITY_EXCEEDED;
    }

    case OP_DESTROY_WORLD: {
      if (in_len < 4) return ERR_INVALID_ARGS;
      uint32_t wid = rd_u32(in_bytes);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return ERR_INVALID_HANDLE;
      for (int i = 0; i < MAX_BODIES; i++) {
        if (st->bodies[i].active && st->bodies[i].world_slot == wid - 1) {
          st->bodies[i].active = false;
          st->bodies[i].handle = 0;
        }
      }
      free_world_buffers(&st->worlds[wid - 1]);
      b2DestroyWorld(st->worlds[wid - 1].world_id);
      st->worlds[wid - 1].active = false;
      return 0;
    }

    case OP_CREATE_BODY: {
      /* Layout (92 bytes):
         0: u32 worldId
         4: f64 entityId (JS safe integer)
         12: u32 bodyType (0=static, 1=kinematic, 2=dynamic)
         16: f32 x, 20: f32 y, 24: f32 angle
         28: f32 vx, 32: f32 vy, 36: f32 angVel
         40: u32 fixedRotation
         44: f32 linearDamping, 48: f32 angularDamping, 52: f32 gravityScale
         56: u32 shapeKind (0=box, 1=circle, 2=capsule)
         60: f32 p0, 64: f32 p1
         68: f32 friction, 72: f32 restitution, 76: f32 density
         80: u32 isSensor, 84: u32 categoryBits, 88: u32 maskBits */
      if (in_len < 92 || out_cap < 4) return ERR_INVALID_ARGS;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return ERR_INVALID_HANDLE;

      BodySlot *slot = NULL;
      uint32_t slot_idx = 0;
      for (uint32_t i = 0; i < MAX_BODIES; i++) {
        if (!st->bodies[i].active) {
          slot = &st->bodies[i];
          slot_idx = i;
          break;
        }
      }
      if (!slot) return ERR_CAPACITY_EXCEEDED;

      double entity_d = rd_f64(in_bytes + 4);
      uint32_t btype = rd_u32(in_bytes + 12);
      float x = rd_f32(in_bytes + 16);
      float y = rd_f32(in_bytes + 20);
      float angle = rd_f32(in_bytes + 24);
      float vx = rd_f32(in_bytes + 28);
      float vy = rd_f32(in_bytes + 32);
      float ang_vel = rd_f32(in_bytes + 36);
      uint32_t fixed_rot = rd_u32(in_bytes + 40);
      float lin_damp = rd_f32(in_bytes + 44);
      float ang_damp = rd_f32(in_bytes + 48);
      float grav_scale = rd_f32(in_bytes + 52);
      uint32_t shape_kind = rd_u32(in_bytes + 56);
      float p0 = rd_f32(in_bytes + 60);
      float p1 = rd_f32(in_bytes + 64);
      float friction = rd_f32(in_bytes + 68);
      float restitution = rd_f32(in_bytes + 72);
      float density = rd_f32(in_bytes + 76);
      uint32_t is_sensor = rd_u32(in_bytes + 80);
      uint32_t cat_bits = rd_u32(in_bytes + 84);
      uint32_t mask_bits = rd_u32(in_bytes + 88);

      b2BodyDef bdef = b2DefaultBodyDef();
      bdef.type = btype == 0 ? b2_staticBody : (btype == 1 ? b2_kinematicBody : b2_dynamicBody);
      bdef.position = (b2Vec2){ x, y };
      bdef.rotation = b2MakeRot(angle);
      bdef.linearVelocity = (b2Vec2){ vx, vy };
      bdef.angularVelocity = ang_vel;
      bdef.fixedRotation = fixed_rot != 0;
      bdef.linearDamping = lin_damp;
      bdef.angularDamping = ang_damp;
      bdef.gravityScale = grav_scale;
      bdef.userData = slot;

      b2BodyId body_id = b2CreateBody(st->worlds[wid - 1].world_id, &bdef);
      b2ShapeId shape_id = create_body_shape(
        body_id,
        shape_kind,
        p0,
        p1,
        friction,
        restitution,
        density,
        is_sensor != 0,
        cat_bits,
        mask_bits
      );

      slot->active = true;
      slot->world_slot = wid - 1;
      slot->handle = next_body_handle(slot, slot_idx);
      slot->entity_id = (uint64_t)entity_d;
      slot->body_id = body_id;
      slot->shape_id = shape_id;

      wr_u32(out_bytes, slot->handle);
      *out_len = 4;
      return 0;
    }

    case OP_DESTROY_BODY: {
      if (in_len < 4) return ERR_INVALID_ARGS;
      uint32_t handle = rd_u32(in_bytes);
      BodySlot *slot = find_body(st, handle);
      if (!slot) return 0;
      bool flushed_ok = true;
      if (slot->world_slot < MAX_WORLDS && st->worlds[slot->world_slot].active) {
        flushed_ok = flush_body_pairs(&st->worlds[slot->world_slot], slot->handle);
      }
      if (b2Body_IsValid(slot->body_id)) {
        b2DestroyBody(slot->body_id);
      }
      slot->active = false;
      slot->handle = 0;
      return flushed_ok ? 0 : ERR_OUT_OF_MEMORY;
    }

    case OP_SET_BODY_STATE: {
      if (in_len < 28) return ERR_INVALID_ARGS;
      uint32_t handle = rd_u32(in_bytes + 0);
      BodySlot *slot = find_body(st, handle);
      if (!slot || !b2Body_IsValid(slot->body_id)) return ERR_INVALID_HANDLE;
      float x = rd_f32(in_bytes + 4);
      float y = rd_f32(in_bytes + 8);
      float angle = rd_f32(in_bytes + 12);
      float vx = rd_f32(in_bytes + 16);
      float vy = rd_f32(in_bytes + 20);
      float ang_vel = rd_f32(in_bytes + 24);
      b2Body_SetTransform(slot->body_id, (b2Vec2){ x, y }, b2MakeRot(angle));
      b2Body_SetLinearVelocity(slot->body_id, (b2Vec2){ vx, vy });
      b2Body_SetAngularVelocity(slot->body_id, ang_vel);
      b2Body_SetAwake(slot->body_id, true);
      return 0;
    }

    case OP_UPDATE_BODY: {
      /* Layout (64 bytes):
         0: u32 handle
         4: u32 bodyType
         8: u32 fixedRotation
         12: f32 linearDamping, 16: f32 angularDamping, 20: f32 gravityScale
         24: u32 shapeKind, 28: f32 p0, 32: f32 p1
         36: f32 friction, 40: f32 restitution, 44: f32 density
         48: u32 isSensor, 52: u32 categoryBits, 56: u32 maskBits
         60: u32 recreateShape */
      if (in_len < 64) return ERR_INVALID_ARGS;
      uint32_t handle = rd_u32(in_bytes + 0);
      BodySlot *slot = find_body(st, handle);
      if (!slot || !b2Body_IsValid(slot->body_id)) return ERR_INVALID_HANDLE;

      uint32_t btype = rd_u32(in_bytes + 4);
      uint32_t fixed_rot = rd_u32(in_bytes + 8);
      float lin_damp = rd_f32(in_bytes + 12);
      float ang_damp = rd_f32(in_bytes + 16);
      float grav_scale = rd_f32(in_bytes + 20);
      uint32_t shape_kind = rd_u32(in_bytes + 24);
      float p0 = rd_f32(in_bytes + 28);
      float p1 = rd_f32(in_bytes + 32);
      float friction = rd_f32(in_bytes + 36);
      float restitution = rd_f32(in_bytes + 40);
      float density = rd_f32(in_bytes + 44);
      uint32_t is_sensor = rd_u32(in_bytes + 48);
      uint32_t cat_bits = rd_u32(in_bytes + 52);
      uint32_t mask_bits = rd_u32(in_bytes + 56);
      uint32_t recreate_shape = rd_u32(in_bytes + 60);

      b2Body_SetType(slot->body_id, btype == 0 ? b2_staticBody : (btype == 1 ? b2_kinematicBody : b2_dynamicBody));
      b2Body_SetFixedRotation(slot->body_id, fixed_rot != 0);
      b2Body_SetLinearDamping(slot->body_id, lin_damp);
      b2Body_SetAngularDamping(slot->body_id, ang_damp);
      b2Body_SetGravityScale(slot->body_id, grav_scale);

      bool flushed_ok = true;
      if (recreate_shape != 0 || !b2Shape_IsValid(slot->shape_id)) {
        if (slot->world_slot < MAX_WORLDS && st->worlds[slot->world_slot].active) {
          flushed_ok = flush_body_pairs(&st->worlds[slot->world_slot], slot->handle);
        }
        if (b2Shape_IsValid(slot->shape_id)) {
          b2DestroyShape(slot->shape_id, false);
        }
        slot->shape_id = create_body_shape(
          slot->body_id,
          shape_kind,
          p0,
          p1,
          friction,
          restitution,
          density,
          is_sensor != 0,
          cat_bits,
          mask_bits
        );
      } else {
        b2Shape_SetFriction(slot->shape_id, friction);
        b2Shape_SetRestitution(slot->shape_id, restitution);
        b2Shape_SetDensity(slot->shape_id, density, true);
        b2Filter filter = b2Shape_GetFilter(slot->shape_id);
        filter.categoryBits = (uint64_t)cat_bits;
        filter.maskBits = (uint64_t)mask_bits;
        b2Shape_SetFilter(slot->shape_id, filter);
      }

      if (btype == 2) {
        b2Body_SetAwake(slot->body_id, true);
      }
      return flushed_ok ? 0 : ERR_OUT_OF_MEMORY;
    }

    case OP_APPLY_IMPULSE: {
      if (in_len < 12) return ERR_INVALID_ARGS;
      uint32_t handle = rd_u32(in_bytes + 0);
      BodySlot *slot = find_body(st, handle);
      if (!slot || !b2Body_IsValid(slot->body_id)) return ERR_INVALID_HANDLE;
      float ix = rd_f32(in_bytes + 4);
      float iy = rd_f32(in_bytes + 8);
      b2Body_ApplyLinearImpulseToCenter(slot->body_id, (b2Vec2){ ix, iy }, true);
      return 0;
    }

    case OP_STEP_AND_SYNC: {
      if (in_len < 12 || out_cap < 4) return ERR_INVALID_ARGS;
      uint32_t wid = rd_u32(in_bytes + 0);
      float dt = rd_f32(in_bytes + 4);
      uint32_t substeps = rd_u32(in_bytes + 8);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return ERR_INVALID_HANDLE;
      WorldSlot *w = &st->worlds[wid - 1];
      b2WorldId world_id = w->world_id;
      w->pending_step_len = 0;

      b2World_Step(world_id, dt, substeps > 0 ? (int)substeps : 4);

      uint32_t body_count = 0;
      for (int i = 0; i < MAX_BODIES; i++) {
        if (st->bodies[i].active && st->bodies[i].world_slot == wid - 1) {
          body_count++;
        }
      }

      b2ContactEvents ce = b2World_GetContactEvents(world_id);
      b2SensorEvents se = b2World_GetSensorEvents(world_id);

      uint32_t cb_count = 0;
      for (int i = 0; i < ce.beginCount; i++) {
        if (!b2Shape_IsValid(ce.beginEvents[i].shapeIdA) || !b2Shape_IsValid(ce.beginEvents[i].shapeIdB)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdA));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdB));
        if (!a || !b) continue;
        cb_count++;
      }

      uint32_t valid_ce_count = 0;
      for (int i = 0; i < ce.endCount; i++) {
        if (!b2Shape_IsValid(ce.endEvents[i].shapeIdA) || !b2Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdA));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdB));
        if (!a || !b) continue;
        valid_ce_count++;
      }

      uint32_t sb_count = 0;
      for (int i = 0; i < se.beginCount; i++) {
        if (!b2Shape_IsValid(se.beginEvents[i].sensorShapeId) || !b2Shape_IsValid(se.beginEvents[i].visitorShapeId)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].sensorShapeId));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].visitorShapeId));
        if (!a || !b) continue;
        sb_count++;
      }

      uint32_t valid_se_count = 0;
      for (int i = 0; i < se.endCount; i++) {
        if (!b2Shape_IsValid(se.endEvents[i].sensorShapeId) || !b2Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].sensorShapeId));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].visitorShapeId));
        if (!a || !b) continue;
        valid_se_count++;
      }

      uint32_t total_ce_count = valid_ce_count + (uint32_t)w->pending_contact_end_count;
      uint32_t total_se_count = valid_se_count + (uint32_t)w->pending_sensor_end_count;

      size_t required = 20
        + (size_t)body_count * 28
        + (size_t)(cb_count + total_ce_count + sb_count + total_se_count) * 16;

      uint8_t *dst = out_bytes;
      bool overflow = required > out_cap;
      if (overflow) {
        if (required > w->pending_step_cap) {
          uint8_t *next = (uint8_t *)realloc(w->pending_step_buf, required);
          if (!next) return ERR_OUT_OF_MEMORY;
          w->pending_step_buf = next;
          w->pending_step_cap = required;
        }
        dst = w->pending_step_buf;
      }

      size_t cursor = 20;
      for (int i = 0; i < MAX_BODIES; i++) {
        BodySlot *s = &st->bodies[i];
        if (!s->active || s->world_slot != wid - 1) continue;
        b2Vec2 pos = b2Body_GetPosition(s->body_id);
        float angle = b2Rot_GetAngle(b2Body_GetRotation(s->body_id));
        b2Vec2 vel = b2Body_GetLinearVelocity(s->body_id);
        float avel = b2Body_GetAngularVelocity(s->body_id);
        wr_u32(dst + cursor + 0, s->handle);
        wr_f32(dst + cursor + 4, pos.x);
        wr_f32(dst + cursor + 8, pos.y);
        wr_f32(dst + cursor + 12, angle);
        wr_f32(dst + cursor + 16, vel.x);
        wr_f32(dst + cursor + 20, vel.y);
        wr_f32(dst + cursor + 24, avel);
        cursor += 28;
      }

      for (int i = 0; i < ce.beginCount; i++) {
        if (!b2Shape_IsValid(ce.beginEvents[i].shapeIdA) || !b2Shape_IsValid(ce.beginEvents[i].shapeIdB)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdA));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdB));
        if (!a || !b) continue;
        if (!active_pair_push(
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
        wr_f64(dst + cursor + 0, (double)a->entity_id);
        wr_f64(dst + cursor + 8, (double)b->entity_id);
        cursor += 16;
      }

      for (int i = 0; i < ce.endCount; i++) {
        if (!b2Shape_IsValid(ce.endEvents[i].shapeIdA) || !b2Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdA));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdB));
        if (!a || !b) continue;
        active_pair_remove(w->active_contacts, &w->active_contact_count, a->handle, b->handle, false);
        wr_f64(dst + cursor + 0, (double)a->entity_id);
        wr_f64(dst + cursor + 8, (double)b->entity_id);
        cursor += 16;
      }
      for (size_t i = 0; i < w->pending_contact_end_count; i++) {
        wr_f64(dst + cursor + 0, (double)w->pending_contact_ends[i].entity_a);
        wr_f64(dst + cursor + 8, (double)w->pending_contact_ends[i].entity_b);
        cursor += 16;
      }
      w->pending_contact_end_count = 0;

      for (int i = 0; i < se.beginCount; i++) {
        if (!b2Shape_IsValid(se.beginEvents[i].sensorShapeId) || !b2Shape_IsValid(se.beginEvents[i].visitorShapeId)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].sensorShapeId));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].visitorShapeId));
        if (!a || !b) continue;
        if (!active_pair_push(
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
        wr_f64(dst + cursor + 0, (double)a->entity_id);
        wr_f64(dst + cursor + 8, (double)b->entity_id);
        cursor += 16;
      }

      for (int i = 0; i < se.endCount; i++) {
        if (!b2Shape_IsValid(se.endEvents[i].sensorShapeId) || !b2Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].sensorShapeId));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].visitorShapeId));
        if (!a || !b) continue;
        active_pair_remove(w->active_sensors, &w->active_sensor_count, a->handle, b->handle, true);
        wr_f64(dst + cursor + 0, (double)a->entity_id);
        wr_f64(dst + cursor + 8, (double)b->entity_id);
        cursor += 16;
      }
      for (size_t i = 0; i < w->pending_sensor_end_count; i++) {
        wr_f64(dst + cursor + 0, (double)w->pending_sensor_ends[i].entity_a);
        wr_f64(dst + cursor + 8, (double)w->pending_sensor_ends[i].entity_b);
        cursor += 16;
      }
      w->pending_sensor_end_count = 0;

      wr_u32(dst + 0, body_count);
      wr_u32(dst + 4, cb_count);
      wr_u32(dst + 8, total_ce_count);
      wr_u32(dst + 12, sb_count);
      wr_u32(dst + 16, total_se_count);

      if (overflow) {
        w->pending_step_len = cursor;
        wr_u32(out_bytes + 0, (uint32_t)cursor);
        return ERR_BUFFER_TOO_SMALL;
      }
      *out_len = cursor;
      return 0;
    }

    case OP_READ_PENDING_STEP: {
      if (in_len < 4 || out_cap < 4) return ERR_INVALID_ARGS;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return ERR_INVALID_HANDLE;
      WorldSlot *w = &st->worlds[wid - 1];
      if (w->pending_step_len == 0) return ERR_INVALID_HANDLE;
      if (out_cap < w->pending_step_len) {
        wr_u32(out_bytes + 0, (uint32_t)w->pending_step_len);
        return ERR_BUFFER_TOO_SMALL;
      }
      memcpy(out_bytes, w->pending_step_buf, w->pending_step_len);
      *out_len = w->pending_step_len;
      w->pending_step_len = 0;
      return 0;
    }

    case OP_RAYCAST: {
      if (in_len < 28 || out_cap < 32) return ERR_INVALID_ARGS;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return ERR_INVALID_HANDLE;
      b2Vec2 origin = { rd_f32(in_bytes + 4), rd_f32(in_bytes + 8) };
      b2Vec2 translation = { rd_f32(in_bytes + 12), rd_f32(in_bytes + 16) };
      uint32_t mask_bits = rd_u32(in_bytes + 20);
      uint32_t include_sensors = rd_u32(in_bytes + 24);
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      RaycastClosestCtx ctx = {
        .include_sensors = include_sensors != 0,
        .hit = false,
        .shape_id = b2_nullShapeId,
        .point = { 0.0f, 0.0f },
        .normal = { 0.0f, 0.0f },
        .fraction = 1.0f
      };
      b2World_CastRay(st->worlds[wid - 1].world_id, origin, translation, filter, raycast_closest_cb, &ctx);
      if (!ctx.hit || !b2Shape_IsValid(ctx.shape_id)) {
        wr_u32(out_bytes + 0, 0);
        *out_len = 4;
        return 0;
      }
      BodySlot *slot = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ctx.shape_id));
      wr_u32(out_bytes + 0, 1);
      wr_f64(out_bytes + 4, slot ? (double)slot->entity_id : 0.0);
      wr_f32(out_bytes + 12, ctx.point.x);
      wr_f32(out_bytes + 16, ctx.point.y);
      wr_f32(out_bytes + 20, ctx.normal.x);
      wr_f32(out_bytes + 24, ctx.normal.y);
      wr_f32(out_bytes + 28, ctx.fraction);
      *out_len = 32;
      return 0;
    }

    case OP_OVERLAP_POINT: {
      if (in_len < 20 || out_cap < 4) return ERR_INVALID_ARGS;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return ERR_INVALID_HANDLE;
      float px = rd_f32(in_bytes + 4);
      float py = rd_f32(in_bytes + 8);
      uint32_t mask_bits = rd_u32(in_bytes + 12);
      uint32_t include_sensors = rd_u32(in_bytes + 16);
      OverlapPointCtx ctx = {
        .point = { px, py },
        .include_sensors = include_sensors != 0,
        .out_bytes = out_bytes,
        .out_cap = out_cap,
        .count = 0
      };
      b2AABB aabb = { { px - 0.001f, py - 0.001f }, { px + 0.001f, py + 0.001f } };
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.categoryBits = UINT64_MAX;
      filter.maskBits = (uint64_t)mask_bits;
      b2World_OverlapAABB(st->worlds[wid - 1].world_id, aabb, filter, overlap_point_cb, &ctx);
      size_t required = 4 + (size_t)ctx.count * 8;
      if (required > out_cap) {
        wr_u32(out_bytes + 0, (uint32_t)required);
        return ERR_BUFFER_TOO_SMALL;
      }
      wr_u32(out_bytes + 0, ctx.count);
      *out_len = required;
      return 0;
    }

    default:
      return ERR_UNKNOWN_OP;
  }
}

static void physics2d_shutdown(void *user_data) {
  Physics2DState *st = (Physics2DState *)user_data;
  if (!st) return;
  for (int i = 0; i < MAX_WORLDS; i++) {
    if (st->worlds[i].active) {
      free_world_buffers(&st->worlds[i]);
      b2DestroyWorld(st->worlds[i].world_id);
      st->worlds[i].active = false;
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
  if (api->register_js_addon("physics2d", physics2d_invoke, physics2d_shutdown, st) != 0) {
    free(st);
    return -3;
  }
  if (api->register_capability) {
    api->register_capability(PARTS_AND_PATTERNS_CAP_PHYSICS2D, (void *)physics2d_invoke);
  }
  return 0;
}
