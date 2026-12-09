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
  OP_OVERLAP_POINT = 9
};

#define MAX_WORLDS 16
#define MAX_BODIES 4096

typedef struct BodySlot {
  bool active;
  uint32_t world_slot;
  uint32_t handle;
  uint64_t entity_id;
  b2BodyId body_id;
  b2ShapeId shape_id;
} BodySlot;

typedef struct WorldSlot {
  bool active;
  b2WorldId world_id;
} WorldSlot;

typedef struct Physics2DState {
  WorldSlot worlds[MAX_WORLDS];
  BodySlot bodies[MAX_BODIES];
  uint32_t next_handle;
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
  for (int i = 0; i < MAX_BODIES; i++) {
    if (st->bodies[i].active && st->bodies[i].handle == handle) {
      return &st->bodies[i];
    }
  }
  return NULL;
}

typedef struct OverlapPointCtx {
  b2Vec2 point;
  uint64_t *entities;
  uint32_t count;
  uint32_t cap;
} OverlapPointCtx;

static bool overlap_point_cb(b2ShapeId shape_id, void *context) {
  OverlapPointCtx *ctx = (OverlapPointCtx *)context;
  if (b2Shape_TestPoint(shape_id, ctx->point)) {
    b2BodyId bid = b2Shape_GetBody(shape_id);
    BodySlot *slot = (BodySlot *)b2Body_GetUserData(bid);
    if (slot && ctx->count < ctx->cap) {
      ctx->entities[ctx->count++] = slot->entity_id;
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
      if (in_len < 8 || out_cap < 4) return -2;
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
      return -3;
    }

    case OP_DESTROY_WORLD: {
      if (in_len < 4) return -2;
      uint32_t wid = rd_u32(in_bytes);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;
      for (int i = 0; i < MAX_BODIES; i++) {
        if (st->bodies[i].active && st->bodies[i].world_slot == wid - 1) {
          st->bodies[i].active = false;
        }
      }
      b2DestroyWorld(st->worlds[wid - 1].world_id);
      st->worlds[wid - 1].active = false;
      return 0;
    }

    case OP_CREATE_BODY: {
      /* Layout (84 bytes):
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
         80: u32 isSensor, 84: u32 categoryBits, 88: u32 maskBits
         Total: 92 bytes */
      if (in_len < 92 || out_cap < 4) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;

      BodySlot *slot = NULL;
      for (int i = 0; i < MAX_BODIES; i++) {
        if (!st->bodies[i].active) {
          slot = &st->bodies[i];
          break;
        }
      }
      if (!slot) return -3;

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

      b2ShapeDef sdef = b2DefaultShapeDef();
      sdef.density = density;
      sdef.material.friction = friction;
      sdef.material.restitution = restitution;
      sdef.isSensor = is_sensor != 0;
      sdef.enableContactEvents = true;
      sdef.enableSensorEvents = true;
      sdef.filter.categoryBits = (uint64_t)cat_bits;
      sdef.filter.maskBits = (uint64_t)mask_bits;

      b2ShapeId shape_id;
      if (shape_kind == 1) {
        b2Circle circle = { { 0.0f, 0.0f }, p0 > 0.001f ? p0 : 0.5f };
        shape_id = b2CreateCircleShape(body_id, &sdef, &circle);
      } else if (shape_kind == 2) {
        float radius = p0 > 0.001f ? p0 : 0.25f;
        float half_h = p1 > 0.001f ? p1 : 0.5f;
        b2Capsule cap = { { 0.0f, -half_h }, { 0.0f, half_h }, radius };
        shape_id = b2CreateCapsuleShape(body_id, &sdef, &cap);
      } else {
        b2Polygon box = b2MakeBox(p0 > 0.001f ? p0 : 0.5f, p1 > 0.001f ? p1 : 0.5f);
        shape_id = b2CreatePolygonShape(body_id, &sdef, &box);
      }

      slot->active = true;
      slot->world_slot = wid - 1;
      slot->handle = ++st->next_handle;
      slot->entity_id = (uint64_t)entity_d;
      slot->body_id = body_id;
      slot->shape_id = shape_id;

      wr_u32(out_bytes, slot->handle);
      *out_len = 4;
      return 0;
    }

    case OP_DESTROY_BODY: {
      if (in_len < 4) return -2;
      uint32_t handle = rd_u32(in_bytes);
      BodySlot *slot = find_body(st, handle);
      if (!slot) return 0;
      if (b2Body_IsValid(slot->body_id)) {
        b2DestroyBody(slot->body_id);
      }
      slot->active = false;
      return 0;
    }

    case OP_SET_BODY_STATE: {
      if (in_len < 28) return -2;
      uint32_t handle = rd_u32(in_bytes + 0);
      BodySlot *slot = find_body(st, handle);
      if (!slot || !b2Body_IsValid(slot->body_id)) return -4;
      float x = rd_f32(in_bytes + 4);
      float y = rd_f32(in_bytes + 8);
      float angle = rd_f32(in_bytes + 12);
      float vx = rd_f32(in_bytes + 16);
      float vy = rd_f32(in_bytes + 20);
      float ang_vel = rd_f32(in_bytes + 24);
      b2Body_SetTransform(slot->body_id, (b2Vec2){ x, y }, b2MakeRot(angle));
      b2Body_SetLinearVelocity(slot->body_id, (b2Vec2){ vx, vy });
      b2Body_SetAngularVelocity(slot->body_id, ang_vel);
      return 0;
    }

    case OP_APPLY_IMPULSE: {
      if (in_len < 12) return -2;
      uint32_t handle = rd_u32(in_bytes + 0);
      BodySlot *slot = find_body(st, handle);
      if (!slot || !b2Body_IsValid(slot->body_id)) return -4;
      float ix = rd_f32(in_bytes + 4);
      float iy = rd_f32(in_bytes + 8);
      b2Body_ApplyLinearImpulseToCenter(slot->body_id, (b2Vec2){ ix, iy }, true);
      return 0;
    }

    case OP_STEP_AND_SYNC: {
      if (in_len < 12 || out_cap < 20) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      float dt = rd_f32(in_bytes + 4);
      uint32_t substeps = rd_u32(in_bytes + 8);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;
      b2WorldId world_id = st->worlds[wid - 1].world_id;

      b2World_Step(world_id, dt, substeps > 0 ? (int)substeps : 4);

      /* Output buffer format:
         Header (20 bytes):
           0: u32 bodyCount
           4: u32 contactBeginCount
           8: u32 contactEndCount
           12: u32 sensorBeginCount
           16: u32 sensorEndCount
         Body records (28 bytes each):
           u32 handle, f32 x, f32 y, f32 angle, f32 vx, f32 vy, f32 angVel
         Event pairs (16 bytes each):
           f64 entityA, f64 entityB
      */
      size_t cursor = 20;
      uint32_t body_count = 0;
      for (int i = 0; i < MAX_BODIES; i++) {
        BodySlot *s = &st->bodies[i];
        if (!s->active || s->world_slot != wid - 1) continue;
        if (cursor + 28 > out_cap) break;
        b2Vec2 pos = b2Body_GetPosition(s->body_id);
        float angle = b2Rot_GetAngle(b2Body_GetRotation(s->body_id));
        b2Vec2 vel = b2Body_GetLinearVelocity(s->body_id);
        float avel = b2Body_GetAngularVelocity(s->body_id);
        wr_u32(out_bytes + cursor + 0, s->handle);
        wr_f32(out_bytes + cursor + 4, pos.x);
        wr_f32(out_bytes + cursor + 8, pos.y);
        wr_f32(out_bytes + cursor + 12, angle);
        wr_f32(out_bytes + cursor + 16, vel.x);
        wr_f32(out_bytes + cursor + 20, vel.y);
        wr_f32(out_bytes + cursor + 24, avel);
        cursor += 28;
        body_count++;
      }

      b2ContactEvents ce = b2World_GetContactEvents(world_id);
      uint32_t cb_count = 0;
      for (int i = 0; i < ce.beginCount; i++) {
        if (cursor + 16 > out_cap) break;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdA));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.beginEvents[i].shapeIdB));
        if (!a || !b) continue;
        wr_f64(out_bytes + cursor + 0, (double)a->entity_id);
        wr_f64(out_bytes + cursor + 8, (double)b->entity_id);
        cursor += 16;
        cb_count++;
      }

      uint32_t ce_count = 0;
      for (int i = 0; i < ce.endCount; i++) {
        if (cursor + 16 > out_cap) break;
        if (!b2Shape_IsValid(ce.endEvents[i].shapeIdA) || !b2Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdA));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(ce.endEvents[i].shapeIdB));
        if (!a || !b) continue;
        wr_f64(out_bytes + cursor + 0, (double)a->entity_id);
        wr_f64(out_bytes + cursor + 8, (double)b->entity_id);
        cursor += 16;
        ce_count++;
      }

      b2SensorEvents se = b2World_GetSensorEvents(world_id);
      uint32_t sb_count = 0;
      for (int i = 0; i < se.beginCount; i++) {
        if (cursor + 16 > out_cap) break;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].sensorShapeId));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.beginEvents[i].visitorShapeId));
        if (!a || !b) continue;
        wr_f64(out_bytes + cursor + 0, (double)a->entity_id);
        wr_f64(out_bytes + cursor + 8, (double)b->entity_id);
        cursor += 16;
        sb_count++;
      }

      uint32_t se_count = 0;
      for (int i = 0; i < se.endCount; i++) {
        if (cursor + 16 > out_cap) break;
        if (!b2Shape_IsValid(se.endEvents[i].sensorShapeId) || !b2Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
        BodySlot *a = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].sensorShapeId));
        BodySlot *b = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(se.endEvents[i].visitorShapeId));
        if (!a || !b) continue;
        wr_f64(out_bytes + cursor + 0, (double)a->entity_id);
        wr_f64(out_bytes + cursor + 8, (double)b->entity_id);
        cursor += 16;
        se_count++;
      }

      wr_u32(out_bytes + 0, body_count);
      wr_u32(out_bytes + 4, cb_count);
      wr_u32(out_bytes + 8, ce_count);
      wr_u32(out_bytes + 12, sb_count);
      wr_u32(out_bytes + 16, se_count);
      *out_len = cursor;
      return 0;
    }

    case OP_RAYCAST: {
      if (in_len < 28 || out_cap < 32) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;
      b2Vec2 origin = { rd_f32(in_bytes + 4), rd_f32(in_bytes + 8) };
      b2Vec2 translation = { rd_f32(in_bytes + 12), rd_f32(in_bytes + 16) };
      uint32_t mask_bits = rd_u32(in_bytes + 20);
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.maskBits = (uint64_t)mask_bits;
      b2RayResult res = b2World_CastRayClosest(st->worlds[wid - 1].world_id, origin, translation, filter);
      if (!res.hit || !b2Shape_IsValid(res.shapeId)) {
        wr_u32(out_bytes + 0, 0);
        *out_len = 4;
        return 0;
      }
      BodySlot *slot = (BodySlot *)b2Body_GetUserData(b2Shape_GetBody(res.shapeId));
      wr_u32(out_bytes + 0, 1);
      wr_f64(out_bytes + 4, slot ? (double)slot->entity_id : 0.0);
      wr_f32(out_bytes + 12, res.point.x);
      wr_f32(out_bytes + 16, res.point.y);
      wr_f32(out_bytes + 20, res.normal.x);
      wr_f32(out_bytes + 24, res.normal.y);
      wr_f32(out_bytes + 28, res.fraction);
      *out_len = 32;
      return 0;
    }

    case OP_OVERLAP_POINT: {
      if (in_len < 16 || out_cap < 4) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;
      float px = rd_f32(in_bytes + 4);
      float py = rd_f32(in_bytes + 8);
      uint32_t mask_bits = rd_u32(in_bytes + 12);
      uint64_t hits[64];
      OverlapPointCtx ctx = {
        .point = { px, py },
        .entities = hits,
        .count = 0,
        .cap = 64
      };
      b2AABB aabb = { { px - 0.001f, py - 0.001f }, { px + 0.001f, py + 0.001f } };
      b2QueryFilter filter = b2DefaultQueryFilter();
      filter.maskBits = (uint64_t)mask_bits;
      b2World_OverlapAABB(st->worlds[wid - 1].world_id, aabb, filter, overlap_point_cb, &ctx);
      uint32_t max_out = (uint32_t)((out_cap - 4) / 8);
      uint32_t n = ctx.count < max_out ? ctx.count : max_out;
      wr_u32(out_bytes + 0, n);
      for (uint32_t i = 0; i < n; i++) {
        wr_f64(out_bytes + 4 + i * 8, (double)hits[i]);
      }
      *out_len = 4 + n * 8;
      return 0;
    }

    default:
      return -1;
  }
}

static void physics2d_shutdown(void *user_data) {
  Physics2DState *st = (Physics2DState *)user_data;
  if (!st) return;
  for (int i = 0; i < MAX_WORLDS; i++) {
    if (st->worlds[i].active) {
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
