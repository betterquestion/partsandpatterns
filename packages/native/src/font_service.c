#include "parts_and_patterns_font.h"

#include <SDL3/SDL.h>
#include <SDL3_ttf/SDL_ttf.h>

#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_FONT_SLOTS 64
#define MAX_SIZED_FACES 16
#define MAX_FONT_BYTES (64u * 1024u * 1024u)
#define MIN_FONT_SIZE 1.0f
#define MAX_FONT_SIZE 512.0f
#define MIN_DPI_SCALE 0.5f
#define MAX_DPI_SCALE 4.0f
#define MAX_RASTER_DIM 8192u

typedef struct SizedFaceEntry {
  bool used;
  int pixel_size_tenths;
  uint32_t style;
  uint64_t last_used;
  TTF_Font *font;
} SizedFaceEntry;

typedef struct FontSlot {
  bool used;
  uint32_t font_id;
  uint8_t *bytes;
  size_t byte_len;
  char family_name[128];
  char style_name[64];
  SizedFaceEntry faces[MAX_SIZED_FACES];
} FontSlot;

static bool g_font_ready = false;
static uint64_t g_face_clock = 0;
static FontSlot g_fonts[MAX_FONT_SLOTS];

static void set_err(char *buf, size_t size, const char *msg) {
  if (!buf || size == 0) return;
  snprintf(buf, size, "%s", msg ? msg : "unknown font error");
}

static float clamp_font_size(float s) {
  if (!isfinite(s) || s < MIN_FONT_SIZE) return MIN_FONT_SIZE;
  if (s > MAX_FONT_SIZE) return MAX_FONT_SIZE;
  return s;
}

static float clamp_dpi_scale(float d) {
  if (!isfinite(d) || d <= 0.0f) return 1.0f;
  if (d < MIN_DPI_SCALE) return MIN_DPI_SCALE;
  if (d > MAX_DPI_SCALE) return MAX_DPI_SCALE;
  return d;
}

static uint32_t sanitize_style(uint32_t style) {
  return style & (PP_FONT_STYLE_BOLD | PP_FONT_STYLE_ITALIC | PP_FONT_STYLE_UNDERLINE | PP_FONT_STYLE_STRIKETHROUGH);
}

static TTF_FontStyleFlags to_ttf_style(uint32_t style) {
  TTF_FontStyleFlags out = TTF_STYLE_NORMAL;
  if (style & PP_FONT_STYLE_BOLD) out |= TTF_STYLE_BOLD;
  if (style & PP_FONT_STYLE_ITALIC) out |= TTF_STYLE_ITALIC;
  if (style & PP_FONT_STYLE_UNDERLINE) out |= TTF_STYLE_UNDERLINE;
  if (style & PP_FONT_STYLE_STRIKETHROUGH) out |= TTF_STYLE_STRIKETHROUGH;
  return out;
}

static TTF_HorizontalAlignment to_ttf_align(PartsAndPatternsTextAlign align) {
  switch (align) {
    case PP_TEXT_ALIGN_CENTER: return TTF_HORIZONTAL_ALIGN_CENTER;
    case PP_TEXT_ALIGN_RIGHT: return TTF_HORIZONTAL_ALIGN_RIGHT;
    case PP_TEXT_ALIGN_LEFT:
    default:
      return TTF_HORIZONTAL_ALIGN_LEFT;
  }
}

static FontSlot *find_font_slot(uint32_t font_id) {
  if (font_id == 0) return NULL;
  for (int i = 0; i < MAX_FONT_SLOTS; i++) {
    if (g_fonts[i].used && g_fonts[i].font_id == font_id) {
      return &g_fonts[i];
    }
  }
  return NULL;
}

static void release_font_slot(FontSlot *slot) {
  if (!slot || !slot->used) return;
  for (int i = 0; i < MAX_SIZED_FACES; i++) {
    if (slot->faces[i].used && slot->faces[i].font) {
      TTF_CloseFont(slot->faces[i].font);
    }
    slot->faces[i].used = false;
    slot->faces[i].font = NULL;
  }
  free(slot->bytes);
  memset(slot, 0, sizeof(*slot));
}

static TTF_Font *get_or_open_face(FontSlot *slot, float font_size, float dpi_scale, uint32_t style) {
  if (!slot || !slot->used || !slot->bytes || slot->byte_len == 0) return NULL;
  float fs = clamp_font_size(font_size);
  float dpi = clamp_dpi_scale(dpi_scale);
  float phys_px = fs * dpi;
  if (phys_px < 1.0f) phys_px = 1.0f;
  if (phys_px > 1024.0f) phys_px = 1024.0f;

  int key_tenths = (int)lroundf(phys_px * 10.0f);
  if (key_tenths < 10) key_tenths = 10;
  uint32_t clean_style = sanitize_style(style);

  int empty_idx = -1;
  int lru_idx = 0;
  uint64_t lru_clock = UINT64_MAX;

  for (int i = 0; i < MAX_SIZED_FACES; i++) {
    SizedFaceEntry *e = &slot->faces[i];
    if (e->used) {
      if (e->pixel_size_tenths == key_tenths && e->style == clean_style && e->font) {
        e->last_used = ++g_face_clock;
        return e->font;
      }
      if (e->last_used < lru_clock) {
        lru_clock = e->last_used;
        lru_idx = i;
      }
    } else if (empty_idx < 0) {
      empty_idx = i;
    }
  }

  SDL_IOStream *io = SDL_IOFromConstMem(slot->bytes, slot->byte_len);
  if (!io) return NULL;

  float pt_size = (float)key_tenths / 10.0f;
  TTF_Font *face = TTF_OpenFontIO(io, true, pt_size);
  if (!face) return NULL;

  TTF_SetFontKerning(face, true);
  TTF_SetFontHinting(face, TTF_HINTING_NORMAL);
  TTF_SetFontStyle(face, to_ttf_style(clean_style));

  int target = empty_idx >= 0 ? empty_idx : lru_idx;
  if (slot->faces[target].used && slot->faces[target].font) {
    TTF_CloseFont(slot->faces[target].font);
  }
  slot->faces[target].used = true;
  slot->faces[target].pixel_size_tenths = key_tenths;
  slot->faces[target].style = clean_style;
  slot->faces[target].last_used = ++g_face_clock;
  slot->faces[target].font = face;
  return face;
}

bool parts_and_patterns_font_init(void) {
  if (g_font_ready) return true;
  if (!TTF_Init()) {
    return false;
  }
  memset(g_fonts, 0, sizeof(g_fonts));
  g_face_clock = 0;
  g_font_ready = true;
  return true;
}

void parts_and_patterns_font_shutdown(void) {
  if (!g_font_ready) return;
  for (int i = 0; i < MAX_FONT_SLOTS; i++) {
    if (g_fonts[i].used) {
      release_font_slot(&g_fonts[i]);
    }
  }
  TTF_Quit();
  g_font_ready = false;
  g_face_clock = 0;
}

bool parts_and_patterns_font_is_available(void) {
  return g_font_ready || parts_and_patterns_font_init();
}

bool parts_and_patterns_font_has_harfbuzz(void) {
  int hb_major = 0, hb_minor = 0, hb_micro = 0;
  TTF_GetHarfBuzzVersion(&hb_major, &hb_minor, &hb_micro);
  return hb_major > 0;
}

bool parts_and_patterns_font_load(
  uint32_t font_id,
  const uint8_t *bytes,
  size_t len,
  PartsAndPatternsFontInfo *out_info,
  char *err_buf,
  size_t err_buf_size
) {
  if (out_info) memset(out_info, 0, sizeof(*out_info));
  if (font_id == 0) {
    set_err(err_buf, err_buf_size, "fontId must be non-zero");
    return false;
  }
  if (!bytes || len == 0 || len > MAX_FONT_BYTES) {
    set_err(err_buf, err_buf_size, "font data is empty or exceeds size limit");
    return false;
  }
  if (!parts_and_patterns_font_is_available()) {
    set_err(err_buf, err_buf_size, "SDL3_ttf failed to initialize");
    return false;
  }

  // Validate bytes with a probe face before mutating any existing slot.
  SDL_IOStream *probe_io = SDL_IOFromConstMem(bytes, len);
  if (!probe_io) {
    set_err(err_buf, err_buf_size, SDL_GetError());
    return false;
  }
  TTF_Font *probe = TTF_OpenFontIO(probe_io, true, 16.0f);
  if (!probe) {
    set_err(err_buf, err_buf_size, SDL_GetError());
    return false;
  }

  char family[128] = {0};
  char style[64] = {0};
  const char *fam = TTF_GetFontFamilyName(probe);
  const char *sty = TTF_GetFontStyleName(probe);
  if (fam) snprintf(family, sizeof(family), "%s", fam);
  if (sty) snprintf(style, sizeof(style), "%s", sty);
  TTF_CloseFont(probe);

  uint8_t *copy = (uint8_t *)malloc(len);
  if (!copy) {
    set_err(err_buf, err_buf_size, "out of memory copying font bytes");
    return false;
  }
  memcpy(copy, bytes, len);

  FontSlot *slot = find_font_slot(font_id);
  if (slot) {
    release_font_slot(slot);
  } else {
    for (int i = 0; i < MAX_FONT_SLOTS; i++) {
      if (!g_fonts[i].used) {
        slot = &g_fonts[i];
        break;
      }
    }
  }
  if (!slot) {
    free(copy);
    set_err(err_buf, err_buf_size, "maximum loaded fonts reached");
    return false;
  }

  slot->used = true;
  slot->font_id = font_id;
  slot->bytes = copy;
  slot->byte_len = len;
  snprintf(slot->family_name, sizeof(slot->family_name), "%s", family);
  snprintf(slot->style_name, sizeof(slot->style_name), "%s", style);

  if (out_info) {
    snprintf(out_info->family_name, sizeof(out_info->family_name), "%s", slot->family_name);
    snprintf(out_info->style_name, sizeof(out_info->style_name), "%s", slot->style_name);
    out_info->has_harfbuzz = parts_and_patterns_font_has_harfbuzz();
  }
  return true;
}

bool parts_and_patterns_font_free(uint32_t font_id) {
  FontSlot *slot = find_font_slot(font_id);
  if (!slot) return false;
  release_font_slot(slot);
  return true;
}

bool parts_and_patterns_font_get_metrics(
  uint32_t font_id,
  float font_size,
  float dpi_scale,
  uint32_t style,
  PartsAndPatternsFontMetrics *out_metrics
) {
  if (!out_metrics) return false;
  memset(out_metrics, 0, sizeof(*out_metrics));
  FontSlot *slot = find_font_slot(font_id);
  if (!slot) return false;
  float dpi = clamp_dpi_scale(dpi_scale);
  TTF_Font *face = get_or_open_face(slot, font_size, dpi, style);
  if (!face) return false;

  float inv_dpi = 1.0f / dpi;
  out_metrics->ascent = (float)TTF_GetFontAscent(face) * inv_dpi;
  out_metrics->descent = (float)TTF_GetFontDescent(face) * inv_dpi;
  out_metrics->height = (float)TTF_GetFontHeight(face) * inv_dpi;
  out_metrics->line_skip = (float)TTF_GetFontLineSkip(face) * inv_dpi;
  return true;
}

bool parts_and_patterns_font_measure_text(
  uint32_t font_id,
  const char *utf8,
  float font_size,
  float dpi_scale,
  uint32_t style,
  float wrap_width,
  PartsAndPatternsTextMeasure *out_measure
) {
  if (!out_measure || !utf8) return false;
  memset(out_measure, 0, sizeof(*out_measure));
  FontSlot *slot = find_font_slot(font_id);
  if (!slot) return false;
  float dpi = clamp_dpi_scale(dpi_scale);
  TTF_Font *face = get_or_open_face(slot, font_size, dpi, style);
  if (!face) return false;

  float inv_dpi = 1.0f / dpi;
  out_measure->ascent = (float)TTF_GetFontAscent(face) * inv_dpi;
  out_measure->descent = (float)TTF_GetFontDescent(face) * inv_dpi;
  out_measure->line_skip = (float)TTF_GetFontLineSkip(face) * inv_dpi;

  size_t len = strlen(utf8);
  if (len == 0) {
    out_measure->width = 0.0f;
    out_measure->height = (float)TTF_GetFontHeight(face) * inv_dpi;
    return true;
  }

  int w = 0, h = 0;
  bool ok = false;
  if (isfinite(wrap_width) && wrap_width > 0.0f) {
    int phys_wrap = (int)ceilf(wrap_width * dpi);
    if (phys_wrap < 1) phys_wrap = 1;
    ok = TTF_GetStringSizeWrapped(face, utf8, len, phys_wrap, &w, &h);
  } else if (strchr(utf8, '\n') != NULL) {
    // Pass wrap_width = 0 so SDL3_ttf handles explicit newlines without word-wrapping.
    ok = TTF_GetStringSizeWrapped(face, utf8, len, 0, &w, &h);
  } else {
    ok = TTF_GetStringSize(face, utf8, len, &w, &h);
  }
  if (!ok) return false;

  out_measure->width = (float)w * inv_dpi;
  out_measure->height = (float)h * inv_dpi;
  return true;
}

bool parts_and_patterns_font_render_text(
  uint32_t font_id,
  const char *utf8,
  float font_size,
  float dpi_scale,
  uint32_t style,
  PartsAndPatternsTextAlign align,
  float wrap_width,
  PartsAndPatternsTextRaster *out_raster,
  char *err_buf,
  size_t err_buf_size
) {
  if (!out_raster) {
    set_err(err_buf, err_buf_size, "null raster output");
    return false;
  }
  memset(out_raster, 0, sizeof(*out_raster));
  if (!utf8 || utf8[0] == '\0') {
    return true;
  }
  FontSlot *slot = find_font_slot(font_id);
  if (!slot) {
    set_err(err_buf, err_buf_size, "unknown fontId");
    return false;
  }

  float dpi = clamp_dpi_scale(dpi_scale);
  TTF_Font *face = get_or_open_face(slot, font_size, dpi, style);
  if (!face) {
    set_err(err_buf, err_buf_size, SDL_GetError());
    return false;
  }

  TTF_SetFontWrapAlignment(face, to_ttf_align(align));

  SDL_Color white = { 255, 255, 255, 255 };
  size_t len = strlen(utf8);
  SDL_Surface *surf = NULL;
  if (isfinite(wrap_width) && wrap_width > 0.0f) {
    int phys_wrap = (int)ceilf(wrap_width * dpi);
    if (phys_wrap < 1) phys_wrap = 1;
    surf = TTF_RenderText_Blended_Wrapped(face, utf8, len, white, phys_wrap);
  } else if (strchr(utf8, '\n') != NULL) {
    surf = TTF_RenderText_Blended_Wrapped(face, utf8, len, white, 0);
  } else {
    surf = TTF_RenderText_Blended(face, utf8, len, white);
  }
  if (!surf) {
    set_err(err_buf, err_buf_size, SDL_GetError());
    return false;
  }

  SDL_Surface *rgba = SDL_ConvertSurface(surf, SDL_PIXELFORMAT_RGBA32);
  SDL_DestroySurface(surf);
  if (!rgba) {
    set_err(err_buf, err_buf_size, SDL_GetError());
    return false;
  }

  if (rgba->w <= 0 || rgba->h <= 0 || (uint32_t)rgba->w > MAX_RASTER_DIM || (uint32_t)rgba->h > MAX_RASTER_DIM) {
    SDL_DestroySurface(rgba);
    set_err(err_buf, err_buf_size, "rendered text surface exceeds maximum dimensions");
    return false;
  }

  uint32_t w = (uint32_t)rgba->w;
  uint32_t h = (uint32_t)rgba->h;
  size_t row_bytes = (size_t)w * 4u;
  size_t total_bytes = row_bytes * (size_t)h;
  uint8_t *packed = (uint8_t *)malloc(total_bytes);
  if (!packed) {
    SDL_DestroySurface(rgba);
    set_err(err_buf, err_buf_size, "out of memory allocating text bitmap");
    return false;
  }
  for (uint32_t y = 0; y < h; y++) {
    memcpy(packed + (size_t)y * row_bytes, (const uint8_t *)rgba->pixels + (size_t)y * (size_t)rgba->pitch, row_bytes);
  }
  SDL_DestroySurface(rgba);

  out_raster->width = w;
  out_raster->height = h;
  out_raster->logical_width = (float)w / dpi;
  out_raster->logical_height = (float)h / dpi;
  out_raster->pixels = packed;
  out_raster->pixel_bytes = total_bytes;
  return true;
}

void parts_and_patterns_text_raster_free(PartsAndPatternsTextRaster *raster) {
  if (!raster) return;
  free(raster->pixels);
  memset(raster, 0, sizeof(*raster));
}
