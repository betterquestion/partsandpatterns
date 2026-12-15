import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
import { InputFeature } from "../src/input/index.ts";
import { Color } from "../src/math/index.ts";
import {
  createHeadlessPlatform,
  MemoryFilesystem,
  PlatformResource,
  type NativeHostFontBinding,
  type NativeHostGlobal
} from "../src/platform/index.ts";
import {
  HeadlessRenderBackend,
  RenderBackendResource,
  RenderFeature
} from "../src/render/index.ts";
import { TransformFeature } from "../src/transform/index.ts";
import {
  BackgroundColor,
  BUILTIN_FONT_TEX_ID,
  ComputedLayout,
  Font,
  UiDefaultFont,
  UiFeature,
  UiNode,
  UiText
} from "../src/ui/index.ts";

async function withMockNativeFont<T>(
  mock: NativeHostFontBinding,
  fn: () => Promise<T> | T
): Promise<T> {
  const g = globalThis as { __partsAndPatternsHost?: NativeHostGlobal };
  const prev = g.__partsAndPatternsHost;
  g.__partsAndPatternsHost = {
    ...(prev ?? ({ abiVersion: 1, jsRuntime: "test", fs: {} as never, sumFloat32Buffer: () => 0 } as NativeHostGlobal)),
    font: mock
  };
  try {
    return await fn();
  } finally {
    if(prev === undefined) delete g.__partsAndPatternsHost;
    else g.__partsAndPatternsHost = prev;
  }
}

describe("partsandpatterns/ui SDL3_ttf font & typography", () => {
  test("loads Font assets, measures/renders via native font binding, caches text textures, and cleans up on unload/destroy", async () => {
    const loadedFonts = new Map<number, Uint8Array>();
    let measureCalls = 0;
    let renderCalls = 0;
    const renderHistory: Array<{
      fontId: number,
      text: string,
      fontSize: number,
      dpiScale: number,
      style: number,
      align: number,
      wrapWidth: number
    }> = [];

    const mockFont: NativeHostFontBinding = {
      isAvailable: () => true,
      hasHarfBuzz: () => true,
      loadFont(fontId, bytes) {
        loadedFonts.set(fontId, new Uint8Array(bytes));
        return { familyName: "MockSans", styleName: "Regular", hasHarfBuzz: true };
      },
      freeFont(fontId) {
        return loadedFonts.delete(fontId);
      },
      getMetrics(_fontId, fontSize) {
        return { ascent: fontSize * 0.8, descent: -fontSize * 0.2, height: fontSize, lineSkip: fontSize * 1.2 };
      },
      measureText(fontId, text, fontSize, _dpiScale, style = 0, wrapWidth = 0) {
        if(!loadedFonts.has(fontId)) return null;
        measureCalls++;
        const charW = fontSize * (style & 1 ? 0.65 : 0.6);
        const rawW = text.length * charW;
        const w = wrapWidth && wrapWidth > 0 ? Math.min(rawW, wrapWidth) : rawW;
        const lines = wrapWidth && wrapWidth > 0 ? Math.max(1, Math.ceil(rawW / wrapWidth)) : 1;
        return {
          width: w,
          height: lines * fontSize * 1.2,
          ascent: fontSize * 0.8,
          descent: -fontSize * 0.2,
          lineSkip: fontSize * 1.2
        };
      },
      renderText(fontId, text, fontSize, dpiScale = 1, style = 0, align = 0, wrapWidth = 0) {
        if(!loadedFonts.has(fontId)) throw new Error("unknown fontId");
        renderCalls++;
        renderHistory.push({ fontId, text, fontSize, dpiScale, style, align, wrapWidth });
        const logicalW = Math.max(1, Math.round(text.length * fontSize * 0.6));
        const logicalH = Math.max(1, Math.round(fontSize * 1.2));
        const w = Math.max(1, Math.round(logicalW * dpiScale));
        const h = Math.max(1, Math.round(logicalH * dpiScale));
        const pixels = new Uint8Array(w * h * 4);
        pixels.fill(255);
        return { width: w, height: h, logicalWidth: logicalW, logicalHeight: logicalH, pixels };
      }
    };

    const fs = new MemoryFilesystem({
      "fonts/ui.ttf": new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x4f, 0x54, 0x54, 0x4f])
    });

    await withMockNativeFont(mockFont, async () => {
      const platform = createHeadlessPlatform({ width: 800, height: 600, dpiScale: 2, fs });
      const backend = new HeadlessRenderBackend();
      const game = createGame();
      game.insertResource(PlatformResource, platform);
      game.insertResource(RenderBackendResource, backend);
      game
        .use(AssetFeature)
        .use(TransformFeature)
        .use(InputFeature)
        .use(RenderFeature)
        .use(UiFeature);
      game.start();

      const assets = game.world.getResource(AssetServer)!;
      const fontHandle = assets.load(Font, "fonts/ui.ttf");
      await new Promise(resolvePromise => setTimeout(resolvePromise, 5));

      const defaultFont = game.world.getResource(UiDefaultFont)!;
      defaultFont.font = fontHandle;

      const label = game.world.spawn(
        UiNode({ width: 200, height: 80 }),
        BackgroundColor({ color: new Color(0.1, 0.1, 0.1, 1) }),
        UiText({
          text: "Café naïve",
          fontSize: 24,
          fontStyle: "bold",
          align: "center",
          verticalAlign: "bottom",
          wrap: true,
          color: new Color(1, 0.9, 0.5, 1)
        })
      );

      const autoLabel = game.world.spawn(
        UiNode(),
        UiText({ text: "Auto-sized", fontSize: 18 })
      );

      // Frame 1: uploads font, measures, rasterizes at dpiScale = 2, uploads text texture.
      game.frame(1 / 60);
      expect(loadedFonts.has(fontHandle)).toBe(true);
      expect(measureCalls).toBeGreaterThan(0);
      expect(renderCalls).toBe(2);
      const cafeCall = renderHistory.find(r => r.text === "Café naïve");
      expect(cafeCall).toEqual({
        fontId: fontHandle,
        text: "Café naïve",
        fontSize: 24,
        dpiScale: 2,
        style: 1, // bold
        align: 1, // center
        wrapWidth: 200
      });

      const lastFrame = backend.lastPacket!;
      const textBatches = lastFrame.uiBatches.filter(b => b.textureId !== 0 && b.textureId !== BUILTIN_FONT_TEX_ID);
      expect(textBatches.length).toBe(2);
      const cafeBatch = textBatches[0]!;
      const textTexId = cafeBatch.textureId;
      // Single quad (6 vertices * 8 floats = 48 floats)
      expect(cafeBatch.vertices.length).toBe(48);
      // Vertical align "bottom": y1 should equal box bottom (80)
      const y1 = cafeBatch.vertices[2 * 8 + 1]!;
      expect(y1).toBeCloseTo(80, 1);

      // Auto-sized label should get its intrinsic dimensions from measureText
      const autoLayout = game.world.get(autoLabel, ComputedLayout)!;
      expect(autoLayout.width).toBeCloseTo("Auto-sized".length * 18 * 0.6, 1);

      // Frame 2: unchanged UI reuses cached texture with 0 extra rasterizations.
      const prevRenderCalls = renderCalls;
      game.frame(1 / 60);
      expect(renderCalls).toBe(prevRenderCalls);

      // Unloading the font frees native font and evicts cached GPU text texture.
      assets.ensureStore(Font).remove(fontHandle);
      game.frame(1 / 60);
      expect(loadedFonts.has(fontHandle)).toBe(false);
      // Falls back cleanly to built-in bitmap atlas when font is unloaded.
      const fallbackBatches = backend.lastPacket!.uiBatches.filter(b => b.textureId === BUILTIN_FONT_TEX_ID);
      expect(fallbackBatches.length).toBeGreaterThanOrEqual(1);
      expect(backend.uploadedTextures.has(textTexId as never)).toBe(false);

      // ComputedLayout still valid
      const layout = game.world.get(label, ComputedLayout)!;
      expect(layout.width).toBe(200);
      expect(layout.height).toBe(80);

      game.destroy();
    });
  });

  test("native host SDL3_ttf loads real TTF font with HarfBuzz shaping, Unicode, wrapping, and HiDPI", () => {
    const hostBin = resolve(import.meta.dir, "../../native/dist/partsandpatterns-host");
    const fontCandidates = [
      "/usr/share/fonts/adwaita-sans-fonts/AdwaitaSans-Regular.ttf",
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
      "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf",
      "/usr/share/fonts/google-carlito-fonts/Carlito-Regular.ttf"
    ];
    const fontPath = fontCandidates.find(p => existsSync(p));
    if(!existsSync(hostBin) || !fontPath) {
      return;
    }

    const fontBytes = readFileSync(fontPath);
    const fontB64 = fontBytes.toString("base64");
    const script = `
      const b64 = ${JSON.stringify(fontB64)};
      const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
      const lookup = new Uint8Array(256);
      for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
      const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
      const out = new Uint8Array((b64.length * 3) / 4 - pad);
      let o = 0;
      for (let i = 0; i < b64.length; i += 4) {
        const a = lookup[b64.charCodeAt(i)];
        const b = lookup[b64.charCodeAt(i + 1)];
        const c = lookup[b64.charCodeAt(i + 2)];
        const d = lookup[b64.charCodeAt(i + 3)];
        out[o++] = (a << 2) | (b >> 4);
        if (o < out.length) out[o++] = ((b & 15) << 4) | (c >> 2);
        if (o < out.length) out[o++] = ((c & 3) << 6) | d;
      }

      const f = __partsAndPatternsHost.font;
      if (!f || !f.isAvailable() || !f.hasHarfBuzz()) throw new Error("SDL3_ttf / HarfBuzz unavailable");
      const info = f.loadFont(1, out);
      const m1 = f.measureText(1, "Hello Café naïve — fi fl AV", 24, 1, 0, 0);
      const mWrap = f.measureText(1, "The quick brown fox jumps over the lazy dog", 20, 1, 0, 120);
      const r1 = f.renderText(1, "Hello Café!", 24, 1, 0, 0, 0);
      const r2 = f.renderText(1, "Hello Café!", 24, 2, 1, 1, 0);
      let nonZero = 0;
      for (let i = 3; i < r1.pixels.length; i += 4) if (r1.pixels[i] > 0) nonZero++;
      const freed = f.freeFont(1);
      const freedAgain = f.freeFont(1);
      console.log(JSON.stringify({
        familyName: info.familyName,
        hasHarfBuzz: info.hasHarfBuzz,
        m1,
        mWrap,
        r1: { w: r1.width, h: r1.height, lw: r1.logicalWidth, lh: r1.logicalHeight, nonZero },
        r2: { w: r2.width, h: r2.height, lw: r2.logicalWidth, lh: r2.logicalHeight },
        freed,
        freedAgain
      }));
    `;

    const tmpDir = mkdtempSync(join(tmpdir(), "pp-font-test-"));
    const scriptPath = join(tmpDir, "test-font.js");
    writeFileSync(scriptPath, script, "utf8");
    const res = spawnSync(hostBin, ["--run", scriptPath], { encoding: "utf8" });
    rmSync(tmpDir, { recursive: true, force: true });
    if(res.status !== 0) {
      throw new Error(`native host failed (${res.status}): ${res.stderr}`);
    }
    const parsed = JSON.parse(res.stdout.trim()) as {
      familyName: string,
      hasHarfBuzz: boolean,
      m1: { width: number, height: number },
      mWrap: { width: number, height: number },
      r1: { w: number, h: number, lw: number, lh: number, nonZero: number },
      r2: { w: number, h: number, lw: number, lh: number },
      freed: boolean,
      freedAgain: boolean
    };

    expect(parsed.familyName.length).toBeGreaterThan(0);
    expect(parsed.hasHarfBuzz).toBe(true);
    expect(parsed.m1.width).toBeGreaterThan(100);
    expect(parsed.m1.height).toBeGreaterThan(16);
    expect(parsed.mWrap.width).toBeLessThanOrEqual(125);
    expect(parsed.mWrap.height).toBeGreaterThan(parsed.m1.height * 1.5);
    expect(parsed.r1.w).toBeGreaterThan(50);
    expect(parsed.r1.h).toBeGreaterThan(16);
    expect(parsed.r1.nonZero).toBeGreaterThan(100);
    // HiDPI 2x renders ~2x physical pixels while keeping similar logical dimensions
    expect(parsed.r2.w).toBeGreaterThan(parsed.r1.w * 1.6);
    expect(parsed.r2.h).toBeGreaterThan(parsed.r1.h * 1.6);
    expect(parsed.freed).toBe(true);
    expect(parsed.freedAgain).toBe(false);
  });
});
