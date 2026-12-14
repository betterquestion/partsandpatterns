#pragma once
#include <SDL3/SDL_gpu.h>

#define PP_MAX_PASSES 160
typedef struct PPQueries PPQueries;
PPQueries *pp_queries_create(SDL_GPUCommandBuffer *cmd, Uint32 capacity);
void pp_queries_reset(PPQueries *q, SDL_GPUCommandBuffer *cmd, Uint32 capacity);
void pp_queries_stamp(PPQueries *q, SDL_GPUCommandBuffer *cmd, Uint32 index);
bool pp_queries_read(PPQueries *q, Uint32 pairs, double *ms);
void pp_queries_destroy(PPQueries *q);
