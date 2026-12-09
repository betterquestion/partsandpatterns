#include "parts_and_patterns_plugin_abi.h"

#include <box3d/box3d.h>
#include <box3d/collision.h>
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

enum Physics3DOp {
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

typedef struct BodySlot3D {
  bool active;
  uint32_t world_slot;
  uint32_t handle;
  uint64_t entity_id;
  b3BodyId body_id;
  b3ShapeId shape_id;
} BodySlot3D;

typedef struct WorldSlot3D {
  bool active;
  b3WorldId world_id;
} WorldSlot3D;

typedef struct Physics3DState {
  WorldSlot3D worlds[MAX_WORLDS];
  BodySlot3D bodies[MAX_BODIES];
  uint32_t next_handle;
} Physics3DState;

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

static BodySlot3D *find_body(Physics3DState *st, uint32_t handle) {
  if (handle == 0) return NULL;
  for (int i = 0; i < MAX_BODIES; i++) {
    if (st->bodies[i].active && st->bodies[i].handle == handle) {
      return &st->bodies[i];
    }
  }
  return NULL;
}

typedef struct OverlapPoint3DCtx {
  b3Vec3 point;
  uint64_t *entities;
  uint32_t count;
  uint32_t cap;
} OverlapPoint3DCtx;

static bool overlap_point_cb(b3ShapeId shape_id, void *context) {
  OverlapPoint3DCtx *ctx = (OverlapPoint3DCtx *)context;
  b3Vec3 closest = b3Shape_GetClosestPoint(shape_id, ctx->point);
  float dx = closest.x - ctx->point.x;
  float dy = closest.y - ctx->point.y;
  float dz = closest.z - ctx->point.z;
  if (dx * dx + dy * dy + dz * dz <= 1e-4f) {
    b3BodyId bid = b3Shape_GetBody(shape_id);
    BodySlot3D *slot = (BodySlot3D *)b3Body_GetUserData(bid);
    if (slot && ctx->count < ctx->cap) {
      ctx->entities[ctx->count++] = slot->entity_id;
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
      if (in_len < 12 || out_cap < 4) return -2;
      float gx = rd_f32(in_bytes + 0);
      float gy = rd_f32(in_bytes + 4);
      float gz = rd_f32(in_bytes + 8);
      for (uint32_t i = 0; i < MAX_WORLDS; i++) {
        if (!st->worlds[i].active) {
          b3WorldDef wdef = b3DefaultWorldDef();
          wdef.gravity = (b3Vec3){ gx, gy, gz };
          st->worlds[i].world_id = b3CreateWorld(&wdef);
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
      b3DestroyWorld(st->worlds[wid - 1].world_id);
      st->worlds[wid - 1].active = false;
      return 0;
    }

    case OP_CREATE_BODY: {
      /* Layout (120 bytes):
         0: u32 worldId
         4: f64 entityId
         12: u32 bodyType (0=static, 1=kinematic, 2=dynamic)
         16: f32 px, 20: f32 py, 24: f32 pz
         28: f32 qx, 32: f32 qy, 36: f32 qz, 40: f32 qw
         44: f32 vx, 48: f32 vy, 52: f32 vz
         56: f32 avx, 60: f32 avy, 64: f32 avz
         68: u32 lockRotation
         72: f32 linearDamping, 76: f32 angularDamping, 80: f32 gravityScale
         84: u32 shapeKind (0=box, 1=sphere, 2=capsule)
         88: f32 p0, 92: f32 p1, 96: f32 p2
         100: f32 friction, 104: f32 restitution, 108: f32 density
         112: u32 isSensor, 116: u32 categoryBits, 120: u32 maskBits
         Total: 124 bytes */
      if (in_len < 124 || out_cap < 4) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;

      BodySlot3D *slot = NULL;
      for (int i = 0; i < MAX_BODIES; i++) {
        if (!st->bodies[i].active) {
          slot = &st->bodies[i];
          break;
        }
      }
      if (!slot) return -3;

      double entity_d = rd_f64(in_bytes + 4);
      uint32_t btype = rd_u32(in_bytes + 12);
      float px = rd_f32(in_bytes + 16);
      float py = rd_f32(in_bytes + 20);
      float pz = rd_f32(in_bytes + 24);
      float qx = rd_f32(in_bytes + 28);
      float qy = rd_f32(in_bytes + 32);
      float qz = rd_f32(in_bytes + 36);
      float qw = rd_f32(in_bytes + 40);
      float vx = rd_f32(in_bytes + 44);
      float vy = rd_f32(in_bytes + 48);
      float vz = rd_f32(in_bytes + 52);
      float avx = rd_f32(in_bytes + 56);
      float avy = rd_f32(in_bytes + 60);
      float avz = rd_f32(in_bytes + 64);
      uint32_t lock_rot = rd_u32(in_bytes + 68);
      float lin_damp = rd_f32(in_bytes + 72);
      float ang_damp = rd_f32(in_bytes + 76);
      float grav_scale = rd_f32(in_bytes + 80);
      uint32_t shape_kind = rd_u32(in_bytes + 84);
      float p0 = rd_f32(in_bytes + 88);
      float p1 = rd_f32(in_bytes + 92);
      float p2 = rd_f32(in_bytes + 96);
      float friction = rd_f32(in_bytes + 100);
      float restitution = rd_f32(in_bytes + 104);
      float density = rd_f32(in_bytes + 108);
      uint32_t is_sensor = rd_u32(in_bytes + 112);
      uint32_t cat_bits = rd_u32(in_bytes + 116);
      uint32_t mask_bits = rd_u32(in_bytes + 120);

      b3BodyDef bdef = b3DefaultBodyDef();
      bdef.type = btype == 0 ? b3_staticBody : (btype == 1 ? b3_kinematicBody : b3_dynamicBody);
      bdef.position = (b3Pos){ px, py, pz };
      bdef.rotation = (b3Quat){ { qx, qy, qz }, qw };
      bdef.linearVelocity = (b3Vec3){ vx, vy, vz };
      bdef.angularVelocity = (b3Vec3){ avx, avy, avz };
      bdef.linearDamping = lin_damp;
      bdef.angularDamping = ang_damp;
      bdef.gravityScale = grav_scale;
      if (lock_rot != 0) {
        bdef.motionLocks.angularX = true;
        bdef.motionLocks.angularY = true;
        bdef.motionLocks.angularZ = true;
      }
      bdef.userData = slot;

      b3BodyId body_id = b3CreateBody(st->worlds[wid - 1].world_id, &bdef);

      b3ShapeDef sdef = b3DefaultShapeDef();
      sdef.density = density;
      sdef.baseMaterial.friction = friction;
      sdef.baseMaterial.restitution = restitution;
      sdef.isSensor = is_sensor != 0;
      sdef.enableContactEvents = true;
      sdef.enableSensorEvents = true;
      sdef.filter.categoryBits = (uint64_t)cat_bits;
      sdef.filter.maskBits = (uint64_t)mask_bits;

      b3ShapeId shape_id;
      if (shape_kind == 1) {
        b3Sphere sphere = { { 0.0f, 0.0f, 0.0f }, p0 > 0.001f ? p0 : 0.5f };
        shape_id = b3CreateSphereShape(body_id, &sdef, &sphere);
      } else if (shape_kind == 2) {
        float radius = p0 > 0.001f ? p0 : 0.25f;
        float half_h = p1 > 0.001f ? p1 : 0.5f;
        b3Capsule cap = { { 0.0f, -half_h, 0.0f }, { 0.0f, half_h, 0.0f }, radius };
        shape_id = b3CreateCapsuleShape(body_id, &sdef, &cap);
      } else {
        b3BoxHull box = b3MakeBoxHull(
          p0 > 0.001f ? p0 : 0.5f,
          p1 > 0.001f ? p1 : 0.5f,
          p2 > 0.001f ? p2 : 0.5f
        );
        shape_id = b3CreateHullShape(body_id, &sdef, &box.base);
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
      BodySlot3D *slot = find_body(st, handle);
      if (!slot) return 0;
      if (b3Body_IsValid(slot->body_id)) {
        b3DestroyBody(slot->body_id);
      }
      slot->active = false;
      return 0;
    }

    case OP_SET_BODY_STATE: {
      /* 56 bytes: u32 handle, 3 pos, 4 quat, 3 vel, 3 avel */
      if (in_len < 56) return -2;
      uint32_t handle = rd_u32(in_bytes + 0);
      BodySlot3D *slot = find_body(st, handle);
      if (!slot || !b3Body_IsValid(slot->body_id)) return -4;
      b3Pos pos = { rd_f32(in_bytes + 4), rd_f32(in_bytes + 8), rd_f32(in_bytes + 12) };
      b3Quat rot = { { rd_f32(in_bytes + 16), rd_f32(in_bytes + 20), rd_f32(in_bytes + 24) }, rd_f32(in_bytes + 28) };
      b3Vec3 vel = { rd_f32(in_bytes + 32), rd_f32(in_bytes + 36), rd_f32(in_bytes + 40) };
      b3Vec3 avel = { rd_f32(in_bytes + 44), rd_f32(in_bytes + 48), rd_f32(in_bytes + 52) };
      b3Body_SetTransform(slot->body_id, pos, rot);
      b3Body_SetLinearVelocity(slot->body_id, vel);
      b3Body_SetAngularVelocity(slot->body_id, avel);
      return 0;
    }

    case OP_APPLY_IMPULSE: {
      if (in_len < 16) return -2;
      uint32_t handle = rd_u32(in_bytes + 0);
      BodySlot3D *slot = find_body(st, handle);
      if (!slot || !b3Body_IsValid(slot->body_id)) return -4;
      b3Vec3 imp = { rd_f32(in_bytes + 4), rd_f32(in_bytes + 8), rd_f32(in_bytes + 12) };
      b3Body_ApplyLinearImpulseToCenter(slot->body_id, imp, true);
      return 0;
    }

    case OP_STEP_AND_SYNC: {
      if (in_len < 12 || out_cap < 20) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      float dt = rd_f32(in_bytes + 4);
      uint32_t substeps = rd_u32(in_bytes + 8);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;
      b3WorldId world_id = st->worlds[wid - 1].world_id;

      b3World_Step(world_id, dt, substeps > 0 ? (int)substeps : 4);

      /* Header (20 bytes) + Body records (56 bytes each) + Event pairs (16 bytes each) */
      size_t cursor = 20;
      uint32_t body_count = 0;
      for (int i = 0; i < MAX_BODIES; i++) {
        BodySlot3D *s = &st->bodies[i];
        if (!s->active || s->world_slot != wid - 1) continue;
        if (cursor + 56 > out_cap) break;
        b3Pos pos = b3Body_GetPosition(s->body_id);
        b3Quat rot = b3Body_GetRotation(s->body_id);
        b3Vec3 vel = b3Body_GetLinearVelocity(s->body_id);
        b3Vec3 avel = b3Body_GetAngularVelocity(s->body_id);
        wr_u32(out_bytes + cursor + 0, s->handle);
        wr_f32(out_bytes + cursor + 4, (float)pos.x);
        wr_f32(out_bytes + cursor + 8, (float)pos.y);
        wr_f32(out_bytes + cursor + 12, (float)pos.z);
        wr_f32(out_bytes + cursor + 16, rot.v.x);
        wr_f32(out_bytes + cursor + 20, rot.v.y);
        wr_f32(out_bytes + cursor + 24, rot.v.z);
        wr_f32(out_bytes + cursor + 28, rot.s);
        wr_f32(out_bytes + cursor + 32, vel.x);
        wr_f32(out_bytes + cursor + 36, vel.y);
        wr_f32(out_bytes + cursor + 40, vel.z);
        wr_f32(out_bytes + cursor + 44, avel.x);
        wr_f32(out_bytes + cursor + 48, avel.y);
        wr_f32(out_bytes + cursor + 52, avel.z);
        cursor += 56;
        body_count++;
      }

      b3ContactEvents ce = b3World_GetContactEvents(world_id);
      uint32_t cb_count = 0;
      for (int i = 0; i < ce.beginCount; i++) {
        if (cursor + 16 > out_cap) break;
        BodySlot3D *a = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(ce.beginEvents[i].shapeIdA));
        BodySlot3D *b = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(ce.beginEvents[i].shapeIdB));
        if (!a || !b) continue;
        wr_f64(out_bytes + cursor + 0, (double)a->entity_id);
        wr_f64(out_bytes + cursor + 8, (double)b->entity_id);
        cursor += 16;
        cb_count++;
      }

      uint32_t ce_count = 0;
      for (int i = 0; i < ce.endCount; i++) {
        if (cursor + 16 > out_cap) break;
        if (!b3Shape_IsValid(ce.endEvents[i].shapeIdA) || !b3Shape_IsValid(ce.endEvents[i].shapeIdB)) continue;
        BodySlot3D *a = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(ce.endEvents[i].shapeIdA));
        BodySlot3D *b = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(ce.endEvents[i].shapeIdB));
        if (!a || !b) continue;
        wr_f64(out_bytes + cursor + 0, (double)a->entity_id);
        wr_f64(out_bytes + cursor + 8, (double)b->entity_id);
        cursor += 16;
        ce_count++;
      }

      b3SensorEvents se = b3World_GetSensorEvents(world_id);
      uint32_t sb_count = 0;
      for (int i = 0; i < se.beginCount; i++) {
        if (cursor + 16 > out_cap) break;
        BodySlot3D *a = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(se.beginEvents[i].sensorShapeId));
        BodySlot3D *b = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(se.beginEvents[i].visitorShapeId));
        if (!a || !b) continue;
        wr_f64(out_bytes + cursor + 0, (double)a->entity_id);
        wr_f64(out_bytes + cursor + 8, (double)b->entity_id);
        cursor += 16;
        sb_count++;
      }

      uint32_t se_count = 0;
      for (int i = 0; i < se.endCount; i++) {
        if (cursor + 16 > out_cap) break;
        if (!b3Shape_IsValid(se.endEvents[i].sensorShapeId) || !b3Shape_IsValid(se.endEvents[i].visitorShapeId)) continue;
        BodySlot3D *a = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(se.endEvents[i].sensorShapeId));
        BodySlot3D *b = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(se.endEvents[i].visitorShapeId));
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
      /* 32 bytes in: u32 wid, 3 origin, 3 translation, u32 mask */
      if (in_len < 32 || out_cap < 40) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;
      b3Pos origin = { rd_f32(in_bytes + 4), rd_f32(in_bytes + 8), rd_f32(in_bytes + 12) };
      b3Vec3 translation = { rd_f32(in_bytes + 16), rd_f32(in_bytes + 20), rd_f32(in_bytes + 24) };
      uint32_t mask_bits = rd_u32(in_bytes + 28);
      b3QueryFilter filter = b3DefaultQueryFilter();
      filter.maskBits = (uint64_t)mask_bits;
      b3RayResult res = b3World_CastRayClosest(st->worlds[wid - 1].world_id, origin, translation, filter);
      if (!res.hit || !b3Shape_IsValid(res.shapeId)) {
        wr_u32(out_bytes + 0, 0);
        *out_len = 4;
        return 0;
      }
      BodySlot3D *slot = (BodySlot3D *)b3Body_GetUserData(b3Shape_GetBody(res.shapeId));
      wr_u32(out_bytes + 0, 1);
      wr_f64(out_bytes + 4, slot ? (double)slot->entity_id : 0.0);
      wr_f32(out_bytes + 12, (float)res.point.x);
      wr_f32(out_bytes + 16, (float)res.point.y);
      wr_f32(out_bytes + 20, (float)res.point.z);
      wr_f32(out_bytes + 24, res.normal.x);
      wr_f32(out_bytes + 28, res.normal.y);
      wr_f32(out_bytes + 32, res.normal.z);
      wr_f32(out_bytes + 36, res.fraction);
      *out_len = 40;
      return 0;
    }

    case OP_OVERLAP_POINT: {
      if (in_len < 20 || out_cap < 4) return -2;
      uint32_t wid = rd_u32(in_bytes + 0);
      if (wid == 0 || wid > MAX_WORLDS || !st->worlds[wid - 1].active) return -4;
      float px = rd_f32(in_bytes + 4);
      float py = rd_f32(in_bytes + 8);
      float pz = rd_f32(in_bytes + 12);
      uint32_t mask_bits = rd_u32(in_bytes + 16);
      uint64_t hits[64];
      OverlapPoint3DCtx ctx = {
        .point = { px, py, pz },
        .entities = hits,
        .count = 0,
        .cap = 64
      };
      b3AABB aabb = {
        { px - 0.001f, py - 0.001f, pz - 0.001f },
        { px + 0.001f, py + 0.001f, pz + 0.001f }
      };
      b3QueryFilter filter = b3DefaultQueryFilter();
      filter.maskBits = (uint64_t)mask_bits;
      b3World_OverlapAABB(st->worlds[wid - 1].world_id, aabb, filter, overlap_point_cb, &ctx);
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

static void physics3d_shutdown(void *user_data) {
  Physics3DState *st = (Physics3DState *)user_data;
  if (!st) return;
  for (int i = 0; i < MAX_WORLDS; i++) {
    if (st->worlds[i].active) {
      b3DestroyWorld(st->worlds[i].world_id);
      st->worlds[i].active = false;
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
  if (api->register_js_addon("physics3d", physics3d_invoke, physics3d_shutdown, st) != 0) {
    free(st);
    return -3;
  }
  if (api->register_capability) {
    api->register_capability(PARTS_AND_PATTERNS_CAP_PHYSICS3D, (void *)physics3d_invoke);
  }
  return 0;
}
