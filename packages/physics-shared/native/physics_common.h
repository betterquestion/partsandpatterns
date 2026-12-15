#ifndef PARTS_AND_PATTERNS_PHYSICS_COMMON_H
#define PARTS_AND_PATTERNS_PHYSICS_COMMON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define PARTS_AND_PATTERNS_PLUGIN_EXPORT __declspec(dllexport)
#else
#define PARTS_AND_PATTERNS_PLUGIN_EXPORT __attribute__((visibility("default")))
#endif

enum PhysicsOp {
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
  OP_READ_PENDING_STEP = 11,
  OP_BATCH_STEP = 12,
  OP_BATCH_COMMANDS = 13,
  OP_SET_GRAVITY = 14,
  OP_APPLY_FORCE = 15,
  OP_APPLY_FORCE_AT_POINT = 16,
  OP_APPLY_IMPULSE_AT_POINT = 17,
  OP_APPLY_TORQUE = 18,
  OP_APPLY_ANGULAR_IMPULSE = 19,
  OP_SET_BODY_AWAKE = 20,
  OP_SET_BODY_ENABLED = 21,
  OP_RAYCAST_ALL = 22,
  OP_OVERLAP_AABB = 23,
  OP_SHAPE_CAST = 24,
  OP_CLEAR_BODY_SHAPES = 25,
  OP_ADD_SHAPE = 26,
  OP_CREATE_JOINT = 27,
  OP_DESTROY_JOINT = 28,
  OP_MOVE_CHARACTER = 29
};

enum PhysicsBatchCmd {
  BATCH_CMD_CREATE_BODY = 1,
  BATCH_CMD_DESTROY_BODY = 2,
  BATCH_CMD_UPDATE_BODY = 3,
  BATCH_CMD_SET_BODY_STATE = 4,
  BATCH_CMD_APPLY_IMPULSE = 5,
  BATCH_CMD_APPLY_IMPULSE_CREATED = 6
};

#define PHYSICS_MAX_WORLDS 16u
#define PHYSICS_WORLD_INDEX_BITS 4u
#define PHYSICS_WORLD_INDEX_MASK 0xFu
#define PHYSICS_WORLD_GEN_MAX 0x0FFFFFFFu

#define PHYSICS_MAX_BODIES 4096u
#define PHYSICS_BODY_INDEX_BITS 12u
#define PHYSICS_BODY_INDEX_MASK 0xFFFu
#define PHYSICS_BODY_GEN_MAX 0x000FFFFFu

#define PHYSICS_INVALID_INDEX 0xFFFFFFFFu

#define PHYSICS_BATCH_HEADER_BYTES 20u

#define ERR_UNKNOWN_OP -1
#define ERR_INVALID_ARGS -2
#define ERR_CAPACITY_EXCEEDED -3
#define ERR_INVALID_HANDLE -4
#define ERR_BUFFER_TOO_SMALL -5
#define ERR_OUT_OF_MEMORY -6

typedef struct PhysicsActivePair {
  uint32_t handle_a;
  uint32_t handle_b;
  uint64_t entity_a;
  uint64_t entity_b;
} PhysicsActivePair;

typedef struct PhysicsPendingEntityPair {
  uint64_t entity_a;
  uint64_t entity_b;
} PhysicsPendingEntityPair;

typedef struct PhysicsBodyMeta {
  bool active;
  uint32_t world_slot;
  uint32_t generation;
  uint32_t handle;
  uint64_t entity_id;
  uint32_t body_type; /* 0=static, 1=kinematic, 2=dynamic */
  uint32_t next_free;
  uint32_t prev_in_world;
  uint32_t next_in_world;
} PhysicsBodyMeta;

typedef struct PhysicsWorldMeta {
  bool active;
  uint32_t generation;
  uint32_t handle;
  uint32_t body_head;
  uint32_t body_count;
  uint32_t next_free;
  PhysicsActivePair *active_contacts;
  size_t active_contact_count;
  size_t active_contact_cap;
  PhysicsActivePair *active_sensors;
  size_t active_sensor_count;
  size_t active_sensor_cap;
  PhysicsPendingEntityPair *pending_contact_ends;
  size_t pending_contact_end_count;
  size_t pending_contact_end_cap;
  PhysicsPendingEntityPair *pending_sensor_ends;
  size_t pending_sensor_end_count;
  size_t pending_sensor_end_cap;
  uint8_t *pending_step_buf;
  size_t pending_step_len;
  size_t pending_step_cap;
  uint32_t *batch_created_handles;
  size_t batch_created_cap;
} PhysicsWorldMeta;

typedef struct PhysicsSlotPool {
  PhysicsWorldMeta worlds[PHYSICS_MAX_WORLDS];
  PhysicsBodyMeta bodies[PHYSICS_MAX_BODIES];
  uint32_t free_world_head;
  uint32_t free_world_count;
  uint32_t free_body_head;
  uint32_t free_body_count;
} PhysicsSlotPool;

typedef struct PhysicsBatchLayout {
  size_t create_payload_bytes;
  size_t update_payload_bytes;
  size_t set_state_payload_bytes;
  size_t impulse_payload_bytes;
  size_t impulse_created_payload_bytes;
} PhysicsBatchLayout;

typedef bool (*PhysicsBodyValidFn)(void *ctx, uint32_t slot_idx);

static inline uint32_t physics_rd_u32(const uint8_t *p) {
  uint32_t v = 0;
  memcpy(&v, p, 4);
  return v;
}

static inline float physics_rd_f32(const uint8_t *p) {
  float v = 0.0f;
  memcpy(&v, p, 4);
  return v;
}

static inline double physics_rd_f64(const uint8_t *p) {
  double v = 0.0;
  memcpy(&v, p, 8);
  return v;
}

static inline void physics_wr_u32(uint8_t *p, uint32_t v) {
  memcpy(p, &v, 4);
}

static inline void physics_wr_f32(uint8_t *p, float v) {
  memcpy(p, &v, 4);
}

static inline void physics_wr_f64(uint8_t *p, double v) {
  memcpy(p, &v, 8);
}

static inline void physics_pool_init(PhysicsSlotPool *pool) {
  memset(pool, 0, sizeof(*pool));
  for (uint32_t i = 0; i < PHYSICS_MAX_WORLDS; i++) {
    pool->worlds[i].body_head = PHYSICS_INVALID_INDEX;
    pool->worlds[i].next_free = (i + 1u < PHYSICS_MAX_WORLDS) ? (i + 1u) : PHYSICS_INVALID_INDEX;
  }
  pool->free_world_head = 0u;
  pool->free_world_count = PHYSICS_MAX_WORLDS;

  for (uint32_t i = 0; i < PHYSICS_MAX_BODIES; i++) {
    pool->bodies[i].next_free = (i + 1u < PHYSICS_MAX_BODIES) ? (i + 1u) : PHYSICS_INVALID_INDEX;
    pool->bodies[i].prev_in_world = PHYSICS_INVALID_INDEX;
    pool->bodies[i].next_in_world = PHYSICS_INVALID_INDEX;
  }
  pool->free_body_head = 0u;
  pool->free_body_count = PHYSICS_MAX_BODIES;
}

static inline PhysicsWorldMeta *physics_pool_alloc_world(PhysicsSlotPool *pool, uint32_t *out_world_idx) {
  if (pool->free_world_head == PHYSICS_INVALID_INDEX) {
    return NULL;
  }
  uint32_t idx = pool->free_world_head;
  PhysicsWorldMeta *w = &pool->worlds[idx];
  pool->free_world_head = w->next_free;
  pool->free_world_count--;

  uint32_t gen = w->generation + 1u;
  if (gen == 0u || gen > PHYSICS_WORLD_GEN_MAX) {
    gen = 1u;
  }
  w->generation = gen;
  w->active = true;
  w->handle = (gen << PHYSICS_WORLD_INDEX_BITS) | (idx & PHYSICS_WORLD_INDEX_MASK);
  w->body_head = PHYSICS_INVALID_INDEX;
  w->body_count = 0u;
  w->next_free = PHYSICS_INVALID_INDEX;
  w->pending_step_len = 0u;

  if (out_world_idx) {
    *out_world_idx = idx;
  }
  return w;
}

static inline PhysicsWorldMeta *physics_pool_find_world(
  PhysicsSlotPool *pool,
  uint32_t handle,
  uint32_t *out_world_idx
) {
  if (handle == 0u) return NULL;
  uint32_t idx = handle & PHYSICS_WORLD_INDEX_MASK;
  if (idx >= PHYSICS_MAX_WORLDS) return NULL;
  PhysicsWorldMeta *w = &pool->worlds[idx];
  if (!w->active || w->handle != handle) return NULL;
  if (out_world_idx) {
    *out_world_idx = idx;
  }
  return w;
}

static inline PhysicsBodyMeta *physics_pool_alloc_body(
  PhysicsSlotPool *pool,
  uint32_t world_idx,
  uint64_t entity_id,
  uint32_t body_type,
  uint32_t *out_slot_idx
) {
  if (pool->free_body_head == PHYSICS_INVALID_INDEX || world_idx >= PHYSICS_MAX_WORLDS) {
    return NULL;
  }
  PhysicsWorldMeta *w = &pool->worlds[world_idx];
  if (!w->active) return NULL;

  uint32_t idx = pool->free_body_head;
  PhysicsBodyMeta *b = &pool->bodies[idx];
  pool->free_body_head = b->next_free;
  pool->free_body_count--;

  uint32_t gen = b->generation + 1u;
  if (gen == 0u || gen > PHYSICS_BODY_GEN_MAX) {
    gen = 1u;
  }
  b->generation = gen;
  b->active = true;
  b->world_slot = world_idx;
  b->handle = (gen << PHYSICS_BODY_INDEX_BITS) | (idx & PHYSICS_BODY_INDEX_MASK);
  b->entity_id = entity_id;
  b->body_type = body_type;
  b->next_free = PHYSICS_INVALID_INDEX;

  /* Link at head of world's intrusive doubly-linked list (O(1)). */
  uint32_t old_head = w->body_head;
  b->prev_in_world = PHYSICS_INVALID_INDEX;
  b->next_in_world = old_head;
  if (old_head != PHYSICS_INVALID_INDEX) {
    pool->bodies[old_head].prev_in_world = idx;
  }
  w->body_head = idx;
  w->body_count++;

  if (out_slot_idx) {
    *out_slot_idx = idx;
  }
  return b;
}

static inline PhysicsBodyMeta *physics_pool_find_body(
  PhysicsSlotPool *pool,
  uint32_t handle,
  uint32_t *out_slot_idx
) {
  if (handle == 0u) return NULL;
  uint32_t idx = handle & PHYSICS_BODY_INDEX_MASK;
  if (idx >= PHYSICS_MAX_BODIES) return NULL;
  PhysicsBodyMeta *b = &pool->bodies[idx];
  if (!b->active || b->handle != handle) return NULL;
  if (out_slot_idx) {
    *out_slot_idx = idx;
  }
  return b;
}

static inline void physics_pool_free_body(PhysicsSlotPool *pool, uint32_t slot_idx) {
  if (slot_idx >= PHYSICS_MAX_BODIES) return;
  PhysicsBodyMeta *b = &pool->bodies[slot_idx];
  if (!b->active) return;

  if (b->world_slot < PHYSICS_MAX_WORLDS) {
    PhysicsWorldMeta *w = &pool->worlds[b->world_slot];
    uint32_t prev = b->prev_in_world;
    uint32_t next = b->next_in_world;
    if (prev != PHYSICS_INVALID_INDEX) {
      pool->bodies[prev].next_in_world = next;
    } else if (w->body_head == slot_idx) {
      w->body_head = next;
    }
    if (next != PHYSICS_INVALID_INDEX) {
      pool->bodies[next].prev_in_world = prev;
    }
    if (w->body_count > 0u) {
      w->body_count--;
    }
  }

  b->active = false;
  b->handle = 0u;
  b->entity_id = 0u;
  b->prev_in_world = PHYSICS_INVALID_INDEX;
  b->next_in_world = PHYSICS_INVALID_INDEX;
  // Retire exhausted slots so an old handle cannot become valid again.
  if (b->generation == PHYSICS_BODY_GEN_MAX) return;
  b->next_free = pool->free_body_head;
  pool->free_body_head = slot_idx;
  pool->free_body_count++;
}

static inline void physics_free_world_buffers(PhysicsWorldMeta *w) {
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

  free(w->batch_created_handles);
  w->batch_created_handles = NULL;
  w->batch_created_cap = 0;
}

static inline void physics_pool_release_world(PhysicsSlotPool *pool, uint32_t world_idx) {
  if (world_idx >= PHYSICS_MAX_WORLDS) return;
  PhysicsWorldMeta *w = &pool->worlds[world_idx];
  if (!w->active) return;

  while (w->body_head != PHYSICS_INVALID_INDEX) {
    physics_pool_free_body(pool, w->body_head);
  }

  physics_free_world_buffers(w);
  w->active = false;
  w->handle = 0u;
  if (w->generation == PHYSICS_WORLD_GEN_MAX) return;
  w->next_free = pool->free_world_head;
  pool->free_world_head = world_idx;
  pool->free_world_count++;
}

static inline bool physics_active_pair_push(
  PhysicsActivePair **arr,
  size_t *count,
  size_t *cap,
  uint32_t ha,
  uint32_t hb,
  uint64_t ea,
  uint64_t eb,
  bool ordered
) {
  for (size_t i = 0; i < *count; i++) {
    PhysicsActivePair *p = &(*arr)[i];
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
    PhysicsActivePair *next = (PhysicsActivePair *)realloc(*arr, new_cap * sizeof(PhysicsActivePair));
    if (!next) return false;
    *arr = next;
    *cap = new_cap;
  }
  (*arr)[(*count)++] = (PhysicsActivePair){ ha, hb, ea, eb };
  return true;
}

static inline bool physics_active_pair_remove(
  PhysicsActivePair *arr,
  size_t *count,
  uint32_t ha,
  uint32_t hb,
  bool ordered
) {
  for (size_t i = 0; i < *count; i++) {
    PhysicsActivePair *p = &arr[i];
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

static inline bool physics_pending_end_push(
  PhysicsPendingEntityPair **arr,
  size_t *count,
  size_t *cap,
  uint64_t ea,
  uint64_t eb
) {
  if (*count == *cap) {
    size_t new_cap = *cap == 0 ? 16 : (*cap * 2);
    PhysicsPendingEntityPair *next = (PhysicsPendingEntityPair *)realloc(
      *arr,
      new_cap * sizeof(PhysicsPendingEntityPair)
    );
    if (!next) return false;
    *arr = next;
    *cap = new_cap;
  }
  (*arr)[(*count)++] = (PhysicsPendingEntityPair){ ea, eb };
  return true;
}

static inline bool physics_flush_body_pairs(PhysicsWorldMeta *w, uint32_t handle) {
  bool ok = true;
  size_t i = 0;
  while (i < w->active_contact_count) {
    PhysicsActivePair p = w->active_contacts[i];
    if (p.handle_a == handle || p.handle_b == handle) {
      if (!physics_pending_end_push(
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
    PhysicsActivePair p = w->active_sensors[i];
    if (p.handle_a == handle || p.handle_b == handle) {
      if (!physics_pending_end_push(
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

static inline bool physics_ensure_created_handles(PhysicsWorldMeta *w, size_t needed) {
  if (needed <= w->batch_created_cap) return true;
  size_t next_cap = w->batch_created_cap == 0 ? 16 : w->batch_created_cap;
  while (next_cap < needed) next_cap *= 2;
  uint32_t *next = (uint32_t *)realloc(w->batch_created_handles, next_cap * sizeof(uint32_t));
  if (!next) return false;
  w->batch_created_handles = next;
  w->batch_created_cap = next_cap;
  return true;
}

static inline uint8_t *physics_prepare_step_output(
  PhysicsWorldMeta *w,
  size_t required,
  uint8_t *out_bytes,
  size_t out_cap,
  bool *out_overflow
) {
  bool overflow = required > out_cap;
  *out_overflow = overflow;
  if (!overflow) {
    return out_bytes;
  }
  if (required > w->pending_step_cap) {
    uint8_t *next = (uint8_t *)realloc(w->pending_step_buf, required);
    if (!next) return NULL;
    w->pending_step_buf = next;
    w->pending_step_cap = required;
  }
  return w->pending_step_buf;
}

static inline int physics_finalize_step_output(
  PhysicsWorldMeta *w,
  bool overflow,
  size_t written,
  uint8_t *out_bytes,
  size_t *out_len
) {
  if (overflow) {
    w->pending_step_len = written;
    physics_wr_u32(out_bytes + 0, (uint32_t)written);
    *out_len = 0;
    return ERR_BUFFER_TOO_SMALL;
  }
  *out_len = written;
  return 0;
}

static inline int physics_handle_read_pending_step(
  PhysicsSlotPool *pool,
  const uint8_t *in_bytes,
  size_t in_len,
  uint8_t *out_bytes,
  size_t out_cap,
  size_t *out_len
) {
  if (in_len < 4 || out_cap < 4) return ERR_INVALID_ARGS;
  uint32_t world_handle = physics_rd_u32(in_bytes + 0);
  PhysicsWorldMeta *w = physics_pool_find_world(pool, world_handle, NULL);
  if (!w || w->pending_step_len == 0) return ERR_INVALID_HANDLE;
  if (out_cap < w->pending_step_len) {
    physics_wr_u32(out_bytes + 0, (uint32_t)w->pending_step_len);
    return ERR_BUFFER_TOO_SMALL;
  }
  memcpy(out_bytes, w->pending_step_buf, w->pending_step_len);
  *out_len = w->pending_step_len;
  w->pending_step_len = 0;
  return 0;
}

/* Pre-validate an entire command batch atomically before mutating world state. */
static inline int physics_validate_batch(
  PhysicsSlotPool *pool,
  uint32_t world_idx,
  const uint8_t *in_bytes,
  size_t in_len,
  const PhysicsBatchLayout *layout,
  PhysicsBodyValidFn is_body_valid,
  void *body_valid_ctx,
  uint32_t *out_cmd_count,
  uint32_t *out_create_count,
  size_t *out_total_bytes
) {
  if (in_len < PHYSICS_BATCH_HEADER_BYTES) return ERR_INVALID_ARGS;
  uint32_t total_bytes = physics_rd_u32(in_bytes + 12);
  uint32_t cmd_count = physics_rd_u32(in_bytes + 16);
  if (total_bytes < PHYSICS_BATCH_HEADER_BYTES || total_bytes > in_len) {
    return ERR_INVALID_ARGS;
  }

  uint8_t destroyed_bits[PHYSICS_MAX_BODIES / 8u];
  memset(destroyed_bits, 0, sizeof(destroyed_bits));

  uint32_t sim_free = pool->free_body_count;
  uint32_t sim_creates = 0u;
  size_t cursor = PHYSICS_BATCH_HEADER_BYTES;

  for (uint32_t i = 0; i < cmd_count; i++) {
    if (cursor + 4u > total_bytes) return ERR_INVALID_ARGS;
    uint32_t kind = physics_rd_u32(in_bytes + cursor);
    cursor += 4u;

    switch (kind) {
      case BATCH_CMD_CREATE_BODY: {
        if (cursor + layout->create_payload_bytes > total_bytes) return ERR_INVALID_ARGS;
        if (sim_free == 0u) return ERR_CAPACITY_EXCEEDED;
        sim_free--;
        sim_creates++;
        cursor += layout->create_payload_bytes;
        break;
      }

      case BATCH_CMD_DESTROY_BODY: {
        if (cursor + 4u > total_bytes) return ERR_INVALID_ARGS;
        uint32_t handle = physics_rd_u32(in_bytes + cursor);
        cursor += 4u;
        uint32_t slot_idx = 0u;
        PhysicsBodyMeta *b = physics_pool_find_body(pool, handle, &slot_idx);
        if (b) {
          if (b->world_slot != world_idx) return ERR_INVALID_HANDLE;
          uint8_t mask = (uint8_t)(1u << (slot_idx & 7u));
          if ((destroyed_bits[slot_idx >> 3u] & mask) == 0u) {
            destroyed_bits[slot_idx >> 3u] |= mask;
            if (b->generation < PHYSICS_BODY_GEN_MAX) sim_free++;
          }
        }
        break;
      }

      case BATCH_CMD_UPDATE_BODY: {
        if (cursor + layout->update_payload_bytes > total_bytes) return ERR_INVALID_ARGS;
        uint32_t handle = physics_rd_u32(in_bytes + cursor);
        uint32_t slot_idx = 0u;
        PhysicsBodyMeta *b = physics_pool_find_body(pool, handle, &slot_idx);
        if (!b || b->world_slot != world_idx) return ERR_INVALID_HANDLE;
        if ((destroyed_bits[slot_idx >> 3u] & (uint8_t)(1u << (slot_idx & 7u))) != 0u) {
          return ERR_INVALID_HANDLE;
        }
        if (!is_body_valid(body_valid_ctx, slot_idx)) return ERR_INVALID_HANDLE;
        cursor += layout->update_payload_bytes;
        break;
      }

      case BATCH_CMD_SET_BODY_STATE: {
        if (cursor + layout->set_state_payload_bytes > total_bytes) return ERR_INVALID_ARGS;
        uint32_t handle = physics_rd_u32(in_bytes + cursor);
        uint32_t slot_idx = 0u;
        PhysicsBodyMeta *b = physics_pool_find_body(pool, handle, &slot_idx);
        if (!b || b->world_slot != world_idx) return ERR_INVALID_HANDLE;
        if ((destroyed_bits[slot_idx >> 3u] & (uint8_t)(1u << (slot_idx & 7u))) != 0u) {
          return ERR_INVALID_HANDLE;
        }
        if (!is_body_valid(body_valid_ctx, slot_idx)) return ERR_INVALID_HANDLE;
        cursor += layout->set_state_payload_bytes;
        break;
      }

      case BATCH_CMD_APPLY_IMPULSE: {
        if (cursor + layout->impulse_payload_bytes > total_bytes) return ERR_INVALID_ARGS;
        uint32_t handle = physics_rd_u32(in_bytes + cursor);
        uint32_t slot_idx = 0u;
        PhysicsBodyMeta *b = physics_pool_find_body(pool, handle, &slot_idx);
        if (!b || b->world_slot != world_idx) return ERR_INVALID_HANDLE;
        if ((destroyed_bits[slot_idx >> 3u] & (uint8_t)(1u << (slot_idx & 7u))) != 0u) {
          return ERR_INVALID_HANDLE;
        }
        if (!is_body_valid(body_valid_ctx, slot_idx)) return ERR_INVALID_HANDLE;
        cursor += layout->impulse_payload_bytes;
        break;
      }

      case BATCH_CMD_APPLY_IMPULSE_CREATED: {
        if (cursor + layout->impulse_created_payload_bytes > total_bytes) return ERR_INVALID_ARGS;
        uint32_t create_idx = physics_rd_u32(in_bytes + cursor);
        if (create_idx >= sim_creates) return ERR_INVALID_ARGS;
        cursor += layout->impulse_created_payload_bytes;
        break;
      }

      default:
        return ERR_INVALID_ARGS;
    }
  }

  if (cursor != total_bytes) return ERR_INVALID_ARGS;

  PhysicsWorldMeta *w = &pool->worlds[world_idx];
  if (!physics_ensure_created_handles(w, sim_creates)) {
    return ERR_OUT_OF_MEMORY;
  }

  *out_cmd_count = cmd_count;
  *out_create_count = sim_creates;
  *out_total_bytes = total_bytes;
  return 0;
}

#endif
