import { defineAssetType } from "../assets/index.ts";
import type { Handle } from "../ecs/index.ts";
import type { Color } from "../math/index.ts";
import type { TextureData } from "../render/index.ts";

export interface FontData {
  readonly bytes: Uint8Array,
  readonly familyName?: string,
  readonly styleName?: string
}

export const Font = defineAssetType<FontData>("Font");

export type UiFontStyle = "normal" | "bold" | "italic" | "bold-italic";
export type UiVerticalAlign = "top" | "center" | "bottom";

export function fontStyleToFlags(style: UiFontStyle): number {
  switch(style) {
    case "bold": return 1;
    case "italic": return 2;
    case "bold-italic": return 3;
    default: return 0;
  }
}

export function textAlignToNative(align: "left" | "center" | "right"): number {
  switch(align) {
    case "center": return 1;
    case "right": return 2;
    default: return 0;
  }
}

export type UiTextMeasurer = (
  text: string,
  fontSize: number,
  wrap: boolean,
  maxWidth: number | undefined,
  fontHandle: Handle<FontData>,
  fontStyle: UiFontStyle
) => { width: number, height: number };

// Compact 5x7 ASCII bitmap font (printable characters 32..126)
// Each glyph is 7 rows of 5-bit masks (MSB = leftmost pixel).
const GLYPH_ROWS: Record<number, readonly number[]> = {
  32: [0, 0, 0, 0, 0, 0, 0], // ' '
  33: [4, 4, 4, 4, 4, 0, 4], // '!'
  34: [10, 10, 0, 0, 0, 0, 0], // '"'
  35: [10, 31, 10, 10, 31, 10, 0], // '#'
  36: [4, 15, 20, 14, 5, 30, 4], // '$'
  37: [25, 26, 4, 4, 11, 19, 0], // '%'
  38: [12, 18, 20, 8, 21, 18, 13], // '&'
  39: [4, 4, 0, 0, 0, 0, 0], // '''
  40: [2, 4, 8, 8, 8, 4, 2], // '('
  41: [8, 4, 2, 2, 2, 4, 8], // ')'
  42: [0, 4, 21, 14, 21, 4, 0], // '*'
  43: [0, 4, 4, 31, 4, 4, 0], // '+'
  44: [0, 0, 0, 0, 0, 4, 8], // ','
  45: [0, 0, 0, 31, 0, 0, 0], // '-'
  46: [0, 0, 0, 0, 0, 0, 4], // '.'
  47: [1, 2, 2, 4, 8, 8, 16], // '/'
  48: [14, 17, 19, 21, 25, 17, 14], // '0'
  49: [4, 12, 4, 4, 4, 4, 14], // '1'
  50: [14, 17, 1, 6, 8, 16, 31], // '2'
  51: [14, 17, 1, 6, 1, 17, 14], // '3'
  52: [2, 6, 10, 18, 31, 2, 2], // '4'
  53: [31, 16, 30, 1, 1, 17, 14], // '5'
  54: [6, 8, 16, 30, 17, 17, 14], // '6'
  55: [31, 1, 2, 4, 8, 8, 8], // '7'
  56: [14, 17, 17, 14, 17, 17, 14], // '8'
  57: [14, 17, 17, 15, 1, 2, 12], // '9'
  58: [0, 0, 4, 0, 0, 4, 0], // ':'
  59: [0, 0, 4, 0, 0, 4, 8], // ';'
  60: [2, 4, 8, 16, 8, 4, 2], // '<'
  61: [0, 0, 31, 0, 31, 0, 0], // '='
  62: [8, 4, 2, 1, 2, 4, 8], // '>'
  63: [14, 17, 1, 2, 4, 0, 4], // '?'
  64: [14, 17, 23, 21, 23, 16, 14], // '@'
  65: [14, 17, 17, 31, 17, 17, 17], // 'A'
  66: [30, 17, 17, 30, 17, 17, 30], // 'B'
  67: [14, 17, 16, 16, 16, 17, 14], // 'C'
  68: [30, 17, 17, 17, 17, 17, 30], // 'D'
  69: [31, 16, 16, 30, 16, 16, 31], // 'E'
  70: [31, 16, 16, 30, 16, 16, 16], // 'F'
  71: [14, 17, 16, 23, 17, 17, 15], // 'G'
  72: [17, 17, 17, 31, 17, 17, 17], // 'H'
  73: [14, 4, 4, 4, 4, 4, 14], // 'I'
  74: [7, 2, 2, 2, 2, 18, 12], // 'J'
  75: [17, 18, 20, 24, 20, 18, 17], // 'K'
  76: [16, 16, 16, 16, 16, 16, 31], // 'L'
  77: [17, 27, 21, 21, 17, 17, 17], // 'M'
  78: [17, 25, 21, 19, 17, 17, 17], // 'N'
  79: [14, 17, 17, 17, 17, 17, 14], // 'O'
  80: [30, 17, 17, 30, 16, 16, 16], // 'P'
  81: [14, 17, 17, 17, 21, 18, 13], // 'Q'
  82: [30, 17, 17, 30, 20, 18, 17], // 'R'
  83: [15, 16, 16, 14, 1, 1, 30], // 'S'
  84: [31, 4, 4, 4, 4, 4, 4], // 'T'
  85: [17, 17, 17, 17, 17, 17, 14], // 'U'
  86: [17, 17, 17, 17, 17, 10, 4], // 'V'
  87: [17, 17, 17, 21, 21, 27, 17], // 'W'
  88: [17, 17, 10, 4, 10, 17, 17], // 'X'
  89: [17, 17, 10, 4, 4, 4, 4], // 'Y'
  90: [31, 1, 2, 4, 8, 16, 31], // 'Z'
  91: [14, 8, 8, 8, 8, 8, 14], // '['
  92: [16, 8, 8, 4, 2, 2, 1], // '\'
  93: [14, 2, 2, 2, 2, 2, 14], // ']'
  94: [4, 10, 17, 0, 0, 0, 0], // '^'
  95: [0, 0, 0, 0, 0, 0, 31], // '_'
  96: [8, 4, 0, 0, 0, 0, 0], // '`'
  97: [0, 0, 14, 1, 15, 17, 15], // 'a'
  98: [16, 16, 30, 17, 17, 17, 30], // 'b'
  99: [0, 0, 14, 16, 16, 16, 14], // 'c'
  100: [1, 1, 15, 17, 17, 17, 15], // 'd'
  101: [0, 0, 14, 17, 31, 16, 14], // 'e'
  102: [6, 8, 30, 8, 8, 8, 8], // 'f'
  103: [0, 0, 15, 17, 15, 1, 14], // 'g'
  104: [16, 16, 30, 17, 17, 17, 17], // 'h'
  105: [4, 0, 12, 4, 4, 4, 14], // 'i'
  106: [2, 0, 6, 2, 2, 18, 12], // 'j'
  107: [16, 16, 18, 20, 24, 20, 18], // 'k'
  108: [12, 4, 4, 4, 4, 4, 14], // 'l'
  109: [0, 0, 26, 21, 21, 21, 17], // 'm'
  110: [0, 0, 30, 17, 17, 17, 17], // 'n'
  111: [0, 0, 14, 17, 17, 17, 14], // 'o'
  112: [0, 0, 30, 17, 30, 16, 16], // 'p'
  113: [0, 0, 15, 17, 15, 1, 1], // 'q'
  114: [0, 0, 22, 24, 16, 16, 16], // 'r'
  115: [0, 0, 15, 16, 14, 1, 30], // 's'
  116: [8, 8, 30, 8, 8, 9, 6], // 't'
  117: [0, 0, 17, 17, 17, 17, 15], // 'u'
  118: [0, 0, 17, 17, 17, 10, 4], // 'v'
  119: [0, 0, 17, 17, 21, 21, 10], // 'w'
  120: [0, 0, 17, 10, 4, 10, 17], // 'x'
  121: [0, 0, 17, 17, 15, 1, 14], // 'y'
  122: [0, 0, 31, 2, 4, 8, 31], // 'z'
  123: [2, 4, 4, 8, 4, 4, 2], // '{'
  124: [4, 4, 4, 4, 4, 4, 4], // '|'
  125: [8, 4, 4, 2, 4, 4, 8], // '}'
  126: [0, 0, 10, 21, 0, 0, 0] // '~'
};

export const FONT_CELL_W = 6;
export const FONT_CELL_H = 8;
export const FONT_ATLAS_COLS = 16;
export const FONT_ATLAS_ROWS = 6;
export const FONT_ATLAS_W = FONT_ATLAS_COLS * FONT_CELL_W; // 96
export const FONT_ATLAS_H = FONT_ATLAS_ROWS * FONT_CELL_H; // 48
export const BUILTIN_FONT_TEX_ID = 0xfffffffd;

let cachedAtlas: TextureData | null = null;

/** Build the crisp 96x48 RGBA8 bitmap font atlas for printable ASCII 32..126. */
export function getBuiltinFontAtlas(): TextureData {
  if(cachedAtlas) return cachedAtlas;
  const pixels = new Uint8Array(FONT_ATLAS_W * FONT_ATLAS_H * 4);
  for(let code = 32; code <= 126; code++) {
    const idx = code - 32;
    const col = idx % FONT_ATLAS_COLS;
    const row = Math.floor(idx / FONT_ATLAS_COLS);
    const ox = col * FONT_CELL_W;
    const oy = row * FONT_CELL_H;
    const rows = GLYPH_ROWS[code] ?? GLYPH_ROWS[63]!;
    for(let gy = 0; gy < 7; gy++) {
      const mask = rows[gy]!;
      for(let gx = 0; gx < 5; gx++) {
        if((mask & (1 << (4 - gx))) !== 0) {
          const px = ox + gx;
          const py = oy + gy;
          const off = (py * FONT_ATLAS_W + px) * 4;
          pixels[off] = 255;
          pixels[off + 1] = 255;
          pixels[off + 2] = 255;
          pixels[off + 3] = 255;
        }
      }
    }
  }
  cachedAtlas = { width: FONT_ATLAS_W, height: FONT_ATLAS_H, pixels };
  return cachedAtlas;
}

export interface UiClipRect {
  readonly x: number,
  readonly y: number,
  readonly width: number,
  readonly height: number
}

function wrapParagraph(para: string, maxCols: number, out: string[]): void {
  const len = para.length;
  if(len === 0) {
    out.push("");
    return;
  }
  if(len <= maxCols) {
    out.push(para);
    return;
  }

  let i = 0;
  while(i < len) {
    if(len - i <= maxCols) {
      out.push(para.slice(i));
      break;
    }

    let breakAt = -1;
    for(let j = i + maxCols; j > i; j--) {
      const ch = para.charCodeAt(j);
      if(ch === 32 || ch === 9) {
        breakAt = j;
        break;
      }
    }

    if(breakAt > i) {
      let lineEnd = breakAt;
      while(lineEnd > i) {
        const ch = para.charCodeAt(lineEnd - 1);
        if(ch !== 32 && ch !== 9) break;
        lineEnd--;
      }
      if(lineEnd > i) {
        out.push(para.slice(i, lineEnd));
      } else {
        out.push(para.slice(i, breakAt));
      }
      i = breakAt + 1;
      while(i < len) {
        const ch = para.charCodeAt(i);
        if(ch !== 32 && ch !== 9) break;
        i++;
      }
    } else {
      out.push(para.slice(i, i + maxCols));
      i += maxCols;
    }
  }
}

export function layoutUiTextLines(
  text: string,
  fontSize: number,
  wrap = false,
  maxWidth?: number
): string[] {
  const scale = Math.max(1, fontSize / 8);
  const charW = FONT_CELL_W * scale;
  const shouldWrap = wrap && maxWidth !== undefined && Number.isFinite(maxWidth);
  const maxCols = shouldWrap ? Math.max(1, Math.floor(Math.max(0, maxWidth) / charW)) : 0;

  const paragraphs = text.split("\n");
  if(!shouldWrap) return paragraphs;

  const lines: string[] = [];
  for(let i = 0; i < paragraphs.length; i++) {
    wrapParagraph(paragraphs[i]!, maxCols, lines);
  }
  return lines;
}

export function measureUiText(
  text: string,
  fontSize: number,
  wrap = false,
  maxWidth?: number
): { width: number, height: number } {
  const scale = Math.max(1, fontSize / 8);
  const charW = FONT_CELL_W * scale;
  const lineH = FONT_CELL_H * scale * 1.25;
  const len = text.length;
  if(len === 0) {
    return { width: 0, height: lineH };
  }

  const shouldWrap = wrap && maxWidth !== undefined && Number.isFinite(maxWidth);
  if(!shouldWrap) {
    let maxCols = 0;
    let curCols = 0;
    let lineCount = 1;
    for(let i = 0; i < len; i++) {
      if(text.charCodeAt(i) === 10) {
        if(curCols > maxCols) maxCols = curCols;
        curCols = 0;
        lineCount++;
      } else {
        curCols++;
      }
    }
    if(curCols > maxCols) maxCols = curCols;
    return {
      width: maxCols * charW,
      height: lineCount * lineH
    };
  }

  const lines = layoutUiTextLines(text, fontSize, true, maxWidth);
  let maxCols = 0;
  for(let i = 0; i < lines.length; i++) {
    const l = lines[i]!.length;
    if(l > maxCols) maxCols = l;
  }
  return {
    width: maxCols * charW,
    height: lines.length * lineH
  };
}

export function pushUiQuadRGBA(
  out: number[],
  x: number,
  y: number,
  w: number,
  h: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  r: number,
  g: number,
  b: number,
  a: number,
  clip?: UiClipRect
): void {
  if(w <= 0 || h <= 0) return;
  let x0 = x;
  let y0 = y;
  let x1 = x + w;
  let y1 = y + h;
  let cu0 = u0;
  let cv0 = v0;
  let cu1 = u1;
  let cv1 = v1;

  if(clip !== undefined) {
    if(clip.width <= 0 || clip.height <= 0) return;
    const cx0 = Math.max(x0, clip.x);
    const cy0 = Math.max(y0, clip.y);
    const cx1 = Math.min(x1, clip.x + clip.width);
    const cy1 = Math.min(y1, clip.y + clip.height);
    if(cx1 <= cx0 || cy1 <= cy0) return;
    if(cx0 !== x0 || cy0 !== y0 || cx1 !== x1 || cy1 !== y1) {
      const invW = 1 / w;
      const invH = 1 / h;
      const du = u1 - u0;
      const dv = v1 - v0;
      cu0 = u0 + du * ((cx0 - x0) * invW);
      cu1 = u0 + du * ((cx1 - x0) * invW);
      cv0 = v0 + dv * ((cy0 - y0) * invH);
      cv1 = v0 + dv * ((cy1 - y0) * invH);
      x0 = cx0;
      y0 = cy0;
      x1 = cx1;
      y1 = cy1;
    }
  }

  // Triangle 1 + Triangle 2
  out.push(
    x0, y0, cu0, cv0, r, g, b, a,
    x1, y0, cu1, cv0, r, g, b, a,
    x1, y1, cu1, cv1, r, g, b, a,
    x0, y0, cu0, cv0, r, g, b, a,
    x1, y1, cu1, cv1, r, g, b, a,
    x0, y1, cu0, cv1, r, g, b, a
  );
}

export function pushUiQuad(
  out: number[],
  x: number,
  y: number,
  w: number,
  h: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  c: Color,
  clip?: UiClipRect
): void {
  pushUiQuadRGBA(out, x, y, w, h, u0, v0, u1, v1, c.r, c.g, c.b, c.a, clip);
}

export function emitUiTextQuadsRGBA(
  out: number[],
  text: string,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  fontSize: number,
  align: "left" | "center" | "right",
  r: number,
  g: number,
  b: number,
  a: number,
  wrap = false,
  clip?: UiClipRect,
  verticalAlign: UiVerticalAlign = "center"
): void {
  const len = text.length;
  if(len === 0) return;
  if(clip !== undefined && (clip.width <= 0 || clip.height <= 0)) return;
  const scale = Math.max(1, fontSize / 8);
  const charW = FONT_CELL_W * scale;
  const charH = FONT_CELL_H * scale;
  const lineH = charH * 1.25;

  // Fast path for unwrapped single-line text (avoids split() allocation)
  const firstNl = text.indexOf("\n");
  if(!wrap && firstNl === -1) {
    let startY = boxY;
    if(verticalAlign === "center") startY = boxY + Math.max(0, (boxH - lineH) * 0.5);
    else if(verticalAlign === "bottom") startY = boxY + Math.max(0, boxH - lineH);
    const lineW = len * charW;
    let cursorX = boxX;
    if(align === "center") cursorX = boxX + (boxW - lineW) * 0.5;
    else if(align === "right") cursorX = boxX + (boxW - lineW);

    for(let ci = 0; ci < len; ci++) {
      let code = text.charCodeAt(ci);
      if(code < 32 || code > 126) code = 63;
      if(code !== 32) {
        const idx = code - 32;
        const col = idx & 15;
        const row = idx >> 4;
        const u0 = (col * FONT_CELL_W) / FONT_ATLAS_W;
        const v0 = (row * FONT_CELL_H) / FONT_ATLAS_H;
        const u1 = ((col + 1) * FONT_CELL_W) / FONT_ATLAS_W;
        const v1 = ((row + 1) * FONT_CELL_H) / FONT_ATLAS_H;
        pushUiQuadRGBA(out, cursorX, startY, charW, charH, u0, v0, u1, v1, r, g, b, a, clip);
      }
      cursorX += charW;
    }
    return;
  }

  const lines = layoutUiTextLines(text, fontSize, wrap, wrap ? boxW : undefined);
  const totalH = lines.length * lineH;
  let startY = boxY;
  if(verticalAlign === "center") startY = boxY + Math.max(0, (boxH - totalH) * 0.5);
  else if(verticalAlign === "bottom") startY = boxY + Math.max(0, boxH - totalH);

  for(let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    const lineW = line.length * charW;
    let cursorX = boxX;
    if(align === "center") cursorX = boxX + (boxW - lineW) * 0.5;
    else if(align === "right") cursorX = boxX + (boxW - lineW);
    const cursorY = startY + li * lineH;

    for(let ci = 0; ci < line.length; ci++) {
      let code = line.charCodeAt(ci);
      if(code < 32 || code > 126) code = 63;
      if(code !== 32) {
        const idx = code - 32;
        const col = idx & 15;
        const row = idx >> 4;
        const u0 = (col * FONT_CELL_W) / FONT_ATLAS_W;
        const v0 = (row * FONT_CELL_H) / FONT_ATLAS_H;
        const u1 = ((col + 1) * FONT_CELL_W) / FONT_ATLAS_W;
        const v1 = ((row + 1) * FONT_CELL_H) / FONT_ATLAS_H;
        pushUiQuadRGBA(out, cursorX, cursorY, charW, charH, u0, v0, u1, v1, r, g, b, a, clip);
      }
      cursorX += charW;
    }
  }
}

export function emitUiTextQuads(
  out: number[],
  text: string,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  fontSize: number,
  align: "left" | "center" | "right",
  color: Color,
  wrap = false,
  clip?: UiClipRect
): void {
  emitUiTextQuadsRGBA(out, text, boxX, boxY, boxW, boxH, fontSize, align, color.r, color.g, color.b, color.a, wrap, clip);
}
