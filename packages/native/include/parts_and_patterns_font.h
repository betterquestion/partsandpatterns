#ifndef PARTS_AND_PATTERNS_FONT_H
#define PARTS_AND_PATTERNS_FONT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum PartsAndPatternsFontStyle {
  PP_FONT_STYLE_NORMAL = 0,
  PP_FONT_STYLE_BOLD = 1 << 0,
  PP_FONT_STYLE_ITALIC = 1 << 1,
  PP_FONT_STYLE_UNDERLINE = 1 << 2,
  PP_FONT_STYLE_STRIKETHROUGH = 1 << 3
} PartsAndPatternsFontStyle;

typedef enum PartsAndPatternsTextAlign {
  PP_TEXT_ALIGN_LEFT = 0,
  PP_TEXT_ALIGN_CENTER = 1,
  PP_TEXT_ALIGN_RIGHT = 2
} PartsAndPatternsTextAlign;

typedef struct PartsAndPatternsFontInfo {
  char family_name[128];
  char style_name[64];
  bool has_harfbuzz;
} PartsAndPatternsFontInfo;

typedef struct PartsAndPatternsFontMetrics {
  float ascent;
  float descent;
  float height;
  float line_skip;
} PartsAndPatternsFontMetrics;

typedef struct PartsAndPatternsTextMeasure {
  float width;
  float height;
  float ascent;
  float descent;
  float line_skip;
} PartsAndPatternsTextMeasure;

typedef struct PartsAndPatternsTextRaster {
  uint32_t width;
  uint32_t height;
  float logical_width;
  float logical_height;
  uint8_t *pixels;
  size_t pixel_bytes;
} PartsAndPatternsTextRaster;

bool parts_and_patterns_font_init(void);
void parts_and_patterns_font_shutdown(void);
bool parts_and_patterns_font_is_available(void);
bool parts_and_patterns_font_has_harfbuzz(void);

bool parts_and_patterns_font_load(
  uint32_t font_id,
  const uint8_t *bytes,
  size_t len,
  PartsAndPatternsFontInfo *out_info,
  char *err_buf,
  size_t err_buf_size
);

bool parts_and_patterns_font_free(uint32_t font_id);

bool parts_and_patterns_font_get_metrics(
  uint32_t font_id,
  float font_size,
  float dpi_scale,
  uint32_t style,
  PartsAndPatternsFontMetrics *out_metrics
);

bool parts_and_patterns_font_measure_text(
  uint32_t font_id,
  const char *utf8,
  float font_size,
  float dpi_scale,
  uint32_t style,
  float wrap_width,
  PartsAndPatternsTextMeasure *out_measure
);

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
);

void parts_and_patterns_text_raster_free(PartsAndPatternsTextRaster *raster);

#ifdef __cplusplus
}
#endif

#endif
