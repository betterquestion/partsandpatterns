import { emit, Feature, PostUpdate, PreUpdate, system, type Game } from "../app/index.ts";
import { AssetServer } from "../assets/index.ts";
import { AssetUploads } from "../assets/uploads.ts";
import { defineResource, mut, query, type Entity, type Handle, type World } from "../ecs/index.ts";
import { InputFeature, Keyboard, Mouse, MouseButton, ScanCode } from "../input/index.ts";
import { getNativeHostGlobal, PlatformResource, type NativeHostFontBinding } from "../platform/index.ts";
import {
  RenderBackendResource,
  RenderFeature,
  UiOverlaySourceResource,
  type RenderBackend,
  type TextureData,
  type UiOverlaySource,
  type UiQuadBatch
} from "../render/index.ts";
import { ChildOf } from "../transform/index.ts";
import {
  BackgroundColor,
  Border,
  Click,
  ComputedLayout,
  FocusChanged,
  Interaction,
  PointerEnter,
  PointerLeave,
  UiImage,
  UiNode,
  UiText,
  type UiEdges,
  type UiOverflow,
  type UiTextAlign
} from "./components.ts";
import {
  BUILTIN_FONT_TEX_ID,
  emitUiTextQuadsRGBA,
  Font,
  fontStyleToFlags,
  getBuiltinFontAtlas,
  measureUiText,
  pushUiQuadRGBA,
  textAlignToNative,
  type FontData,
  type UiClipRect,
  type UiFontStyle,
  type UiVerticalAlign
} from "./font.ts";
import { computeUiTreeLayout } from "./layout.ts";

export {
  BackgroundColor,
  Border,
  Click,
  ComputedLayout,
  FocusChanged,
  Interaction,
  PointerEnter,
  PointerLeave,
  uiEdges,
  UiImage,
  UiNode,
  UiText,
  type UiAlign,
  type UiDisplay,
  type UiEdges,
  type UiFlexDirection,
  type UiFocusEvent,
  type UiInteractionState,
  type UiJustify,
  type UiOverflow,
  type UiPointerEvent,
  type UiPositionType,
  type UiTextAlign,
  type UiVal
} from "./components.ts";
export {
  BUILTIN_FONT_TEX_ID,
  Font,
  fontStyleToFlags,
  getBuiltinFontAtlas,
  layoutUiTextLines,
  measureUiText,
  textAlignToNative,
  type FontData,
  type UiClipRect,
  type UiFontStyle,
  type UiVerticalAlign
} from "./font.ts";
export { computeUiTreeLayout } from "./layout.ts";

export interface UiFocusStateData {
  focused: Entity | null,
  hovered: Entity | null,
  pressed: Entity | null,
  paintOrder: Entity[]
}

export const UiFocusState = defineResource<UiFocusStateData>("UiFocusState", () => ({
  focused: null,
  hovered: null,
  pressed: null,
  paintOrder: []
}));
export type UiFocusState = Readonly<UiFocusStateData>;

export interface UiDefaultFontData {
  font: Handle<FontData>
}

export const UiDefaultFont = defineResource<UiDefaultFontData>("UiDefaultFont", () => ({
  font: 0 as Handle<FontData>
}));
export type UiDefaultFont = Readonly<UiDefaultFontData>;

class UiBatchBuffer implements UiOverlaySource {
  private batches: UiQuadBatch[] = [];

  setBatches(next: UiQuadBatch[]): void {
    this.batches = next;
  }

  drainBatches(): UiQuadBatch[] {
    const out = this.batches;
    this.batches = [];
    return out;
  }
}

// Focus ring color: Color.hex(0x38bdf8) -> sRGB (56/255, 189/255, 248/255)
const FOCUS_R = 56 / 255;
const FOCUS_G = 189 / 255;
const FOCUS_B = 248 / 255;
const FOCUS_A = 1;

interface CachedUiEntity {
  parent: Entity | -1,
  nodeTick: number,
  textTick: number,
  hasText: boolean,
  measuredW: number,
  measuredH: number,
  // Cached layout + visual state for incremental geometry rebuild
  lx: number,
  ly: number,
  lw: number,
  lh: number,
  clipX: number,
  clipY: number,
  clipW: number,
  clipH: number,
  selfClip: boolean,
  visible: boolean,
  padL: number,
  padT: number,
  padR: number,
  padB: number,
  bgR: number,
  bgG: number,
  bgB: number,
  bgA: number,
  imgTex: number,
  imgR: number,
  imgG: number,
  imgB: number,
  imgA: number,
  borderW: number,
  borderR: number,
  borderG: number,
  borderB: number,
  borderA: number,
  focused: boolean,
  text: string,
  fontHandle: number,
  resolvedFontId: number,
  fontSize: number,
  fontStyle: UiFontStyle,
  textAlign: UiTextAlign,
  verticalAlign: UiVerticalAlign,
  textWrap: boolean,
  textTexId: number,
  textR: number,
  textG: number,
  textB: number,
  textA: number,
  // Cached per-entity vertex arrays
  bgVerts: number[] | null,
  imgVerts: number[] | null,
  overlaySolidVerts: number[] | null,
  textVerts: number[] | null
}

const TEXT_TEX_ID_BASE = 0xe0000001;
const MAX_CACHED_TEXT_TEXTURES = 192;

interface CachedTextTexture {
  readonly key: string,
  readonly texId: number,
  readonly logicalWidth: number,
  readonly logicalHeight: number,
  lastUsedFrame: number
}

interface LayoutSnap {
  x: number,
  y: number,
  width: number,
  height: number,
  clipX: number,
  clipY: number,
  clipWidth: number,
  clipHeight: number,
  visible: boolean,
  focusable: boolean
}

function intersectUiClip(a: UiClipRect, x: number, y: number, w: number, h: number): UiClipRect {
  const x0 = Math.max(a.x, x);
  const y0 = Math.max(a.y, y);
  const x1 = Math.min(a.x + a.width, x + w);
  const y1 = Math.min(a.y + a.height, y + h);
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

function pointInLayout(
  px: number,
  py: number,
  x: number,
  y: number,
  w: number,
  h: number,
  clipX: number,
  clipY: number,
  clipW: number,
  clipH: number
): boolean {
  if(w <= 0 || h <= 0 || clipW <= 0 || clipH <= 0) return false;
  if(px < clipX || py < clipY || px > clipX + clipW || py > clipY + clipH) return false;
  return px >= x && py >= y && px <= x + w && py <= y + h;
}

export class UiFeature extends Feature {
  static override readonly requires = [InputFeature, RenderFeature];
  build(game: Game): void {
    game.addEvent(PointerEnter);
    game.addEvent(PointerLeave);
    game.addEvent(Click);
    game.addEvent(FocusChanged);

    if(!game.world.hasResource(UiFocusState)) {
      game.insertResource(UiFocusState);
    }
    if(!game.world.hasResource(UiDefaultFont)) {
      game.insertResource(UiDefaultFont);
    }

    const assets = game.world.getResource(AssetServer);
    if(assets) {
      assets.registerLoader(Font, async (path, fs) => ({
        bytes: await fs.readAssetBytes(path)
      }));
    }

    const batchBuffer = new UiBatchBuffer();
    game.insertResource(UiOverlaySourceResource, batchBuffer);

    let uploadedBackend: RenderBackend | null = null;
    const loadedFontIds = new Set<number>();
    let fontGeneration = 0;

    // GPU text-texture cache for SDL3_ttf rasterized text (LRU eviction + cleanup)
    const textTexCache = new Map<string, CachedTextTexture>();
    let nextTextTexId = TEXT_TEX_ID_BASE;
    let frameCounter = 0;

    function clearTextTexCache(backendToClean: RenderBackend | null): void {
      if(backendToClean) {
        for(const item of textTexCache.values()) {
          backendToClean.deleteTexture?.(item.texId as Handle<TextureData>);
        }
      }
      textTexCache.clear();
    }

    function evictFontTextTextures(fontId: number): void {
      const prefix = `${fontId}|`;
      for(const [k, item] of textTexCache) {
        if(k.startsWith(prefix)) {
          uploadedBackend?.deleteTexture?.(item.texId as Handle<TextureData>);
          textTexCache.delete(k);
        }
      }
    }

    const fontStore = assets?.ensureStore(Font);
    const fontUploads = fontStore
      ? new AssetUploads<FontData, NativeHostFontBinding>(
        fontStore,
        (fontBinding, handle, data) => {
          try {
            fontBinding.loadFont(handle, data.bytes);
            loadedFontIds.add(handle);
            fontGeneration++;
            return true;
          } catch {
            loadedFontIds.delete(handle);
            return false;
          }
        },
        (fontBinding, handle) => {
          fontBinding.freeFont(handle);
          loadedFontIds.delete(handle);
          evictFontTextTextures(handle);
          fontGeneration++;
        }
      )
      : null;

    game.onDestroy(() => {
      clearTextTexCache(uploadedBackend);
      fontUploads?.destroy();
      loadedFontIds.clear();
    });

    // Reusable hit-testing scratch structures (avoids per-frame allocations)
    const byEntity = new Map<Entity, LayoutSnap>();
    const snapPool: LayoutSnap[] = [];
    const ordered: Entity[] = [];
    const orderedSet = new Set<Entity>();
    const focusables: Entity[] = [];

    // Layout and geometry cache state (per-game closure)
    type EcsArchetype = ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A : never;
    const scratchLoc: { arch: EcsArchetype | undefined, row: number } = { arch: undefined, row: -1 };
    const entityCache = new Map<Entity, CachedUiEntity>();
    let cachedEntities: Entity[] = [];
    let cachedPaintOrder: Entity[] = [];
    let cachedBatches: UiQuadBatch[] = [];
    let lastVw = -1;
    let lastVh = -1;
    let lastDpiScale = -1;
    let lastDefaultFont = 0;
    let lastFontGen = -1;

    // 1. Interaction, hit-testing, and keyboard Tab/Enter focus navigation in PreUpdate
    game.addSystem(
      PreUpdate,
      system(
        {
          mouse: Mouse,
          kb: Keyboard,
          focusState: mut(UiFocusState),
          onEnter: emit(PointerEnter),
          onLeave: emit(PointerLeave),
          onClick: emit(Click),
          onFocus: emit(FocusChanged),
          interactables: query({
            inter: mut(Interaction),
            layout: ComputedLayout
          })
        },
        ({ mouse, kb, focusState, onEnter, onLeave, onClick, onFocus, interactables }) => {
          // Fast path when no interactable UI entities exist
          if(interactables.count() === 0) {
            if(focusState.hovered !== null) {
              onLeave.send({ entity: focusState.hovered, x: mouse.x, y: mouse.y });
              focusState.hovered = null;
            }
            if(focusState.pressed !== null) {
              focusState.pressed = null;
            }
            if(focusState.focused !== null) {
              const prev = focusState.focused;
              focusState.focused = null;
              onFocus.send({ previous: prev, current: null });
            }
            return;
          }

          const px = mouse.x;
          const py = mouse.y;
          const leftDown = mouse.down(MouseButton.Left);
          const leftJustPressed = mouse.justPressed(MouseButton.Left);
          const leftJustReleased = mouse.justReleased(MouseButton.Left);

          // Gather interactable entities in paint order (reuse scratch snaps; query cursors are reused across iterations)
          byEntity.clear();
          let poolIdx = 0;
          for(const [entity, { inter, layout }] of interactables) {
            let snap = snapPool[poolIdx];
            if(!snap) {
              snap = {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                clipX: 0,
                clipY: 0,
                clipWidth: 0,
                clipHeight: 0,
                visible: false,
                focusable: false
              };
              snapPool.push(snap);
            }
            poolIdx++;
            snap.x = layout.x;
            snap.y = layout.y;
            snap.width = layout.width;
            snap.height = layout.height;
            snap.clipX = layout.clipX;
            snap.clipY = layout.clipY;
            snap.clipWidth = layout.clipWidth;
            snap.clipHeight = layout.clipHeight;
            snap.visible = layout.visible;
            snap.focusable = inter.focusable;
            byEntity.set(entity, snap);
          }

          // Invalidate stale focus/press references (despawned, hidden, or no longer focusable)
          if(focusState.focused !== null) {
            const focusedSnap = byEntity.get(focusState.focused);
            if(!focusedSnap || !focusedSnap.visible || !focusedSnap.focusable) {
              const prev = focusState.focused;
              focusState.focused = null;
              onFocus.send({ previous: prev, current: null });
            }
          }
          if(focusState.pressed !== null) {
            const pressedSnap = byEntity.get(focusState.pressed);
            if(!pressedSnap || !pressedSnap.visible) {
              focusState.pressed = null;
            }
          }

          ordered.length = 0;
          orderedSet.clear();
          for(let i = 0; i < focusState.paintOrder.length; i++) {
            const e = focusState.paintOrder[i]!;
            if(byEntity.has(e) && !orderedSet.has(e)) {
              ordered.push(e);
              orderedSet.add(e);
            }
          }
          for(const e of byEntity.keys()) {
            if(!orderedSet.has(e)) {
              ordered.push(e);
              orderedSet.add(e);
            }
          }

          // Topmost hit-test (reverse paint order)
          let hit: Entity | null = null;
          for(let i = ordered.length - 1; i >= 0; i--) {
            const e = ordered[i]!;
            const snap = byEntity.get(e)!;
            if(!snap.visible) continue;
            if(pointInLayout(
              px,
              py,
              snap.x,
              snap.y,
              snap.width,
              snap.height,
              snap.clipX,
              snap.clipY,
              snap.clipWidth,
              snap.clipHeight
            )) {
              hit = e;
              break;
            }
          }

          // Hover enter / leave transitions
          const prevHover = focusState.hovered;
          if(hit !== prevHover) {
            if(prevHover !== null) onLeave.send({ entity: prevHover, x: px, y: py });
            if(hit !== null) onEnter.send({ entity: hit, x: px, y: py });
            focusState.hovered = hit;
          }

          // Press / Click transitions
          if(leftJustPressed) {
            focusState.pressed = hit;
            if(hit !== null) {
              const snap = byEntity.get(hit);
              if(snap && snap.focusable && focusState.focused !== hit) {
                const prev = focusState.focused;
                focusState.focused = hit;
                onFocus.send({ previous: prev, current: hit });
              }
            } else if(focusState.focused !== null) {
              const prev = focusState.focused;
              focusState.focused = null;
              onFocus.send({ previous: prev, current: null });
            }
          }

          if(leftJustReleased) {
            if(focusState.pressed !== null && focusState.pressed === hit) {
              onClick.send({ entity: hit, x: px, y: py });
            }
            focusState.pressed = null;
          } else if(!leftDown) {
            focusState.pressed = null;
          }

          // Keyboard Tab / Shift+Tab focus cycling + Enter/Space activation
          focusables.length = 0;
          for(let i = 0; i < ordered.length; i++) {
            const e = ordered[i]!;
            const snap = byEntity.get(e)!;
            if(snap.visible && snap.focusable) focusables.push(e);
          }

          if(focusables.length > 0 && kb.justPressed(ScanCode.Tab)) {
            const shift = kb.down(ScanCode.ShiftLeft) || kb.down(ScanCode.ShiftRight);
            const curIdx = focusState.focused !== null ? focusables.indexOf(focusState.focused) : -1;
            const nextIdx = curIdx === -1
              ? (shift ? focusables.length - 1 : 0)
              : (curIdx + (shift ? -1 : 1) + focusables.length) % focusables.length;
            const nextEntity = focusables[nextIdx]!;
            if(nextEntity !== focusState.focused) {
              const prev = focusState.focused;
              focusState.focused = nextEntity;
              onFocus.send({ previous: prev, current: nextEntity });
            }
          }

          if(focusState.focused !== null && (kb.justPressed(ScanCode.Enter) || kb.justPressed(ScanCode.Space))) {
            const snap = byEntity.get(focusState.focused);
            if(snap && snap.visible && snap.focusable) {
              onClick.send({
                entity: focusState.focused,
                x: snap.x + snap.width * 0.5,
                y: snap.y + snap.height * 0.5
              });
            }
          }

          // Sync Interaction component states via live query iteration
          for(const [entity, { inter }] of interactables) {
            const nextFocused = focusState.focused === entity;
            const nextState = (focusState.pressed === entity && hit === entity)
              ? "pressed"
              : (hit === entity ? "hovered" : "none");
            if(inter.focused !== nextFocused) inter.focused = nextFocused;
            if(inter.state !== nextState) inter.state = nextState;
          }
        }
      ).named("UiFeature::interaction")
    );

    // 2. Flexbox layout + cached UI render batch emission in PostUpdate
    game.addSystem(
      PostUpdate,
      system(
        {
          platform: PlatformResource,
          backend: RenderBackendResource,
          focusState: mut(UiFocusState),
          defaultFontState: UiDefaultFont,
          nodes: query({ node: UiNode, layout: mut(ComputedLayout) })
        },
        ({ platform, backend, focusState, defaultFontState, nodes }) => {
          frameCounter++;
          const nativeFont = getNativeHostGlobal()?.font;
          if(nativeFont && fontUploads && nativeFont.isAvailable()) {
            fontUploads.sync(nativeFont);
          }

          const entities: Entity[] = [];
          for(const [entity] of nodes) {
            entities.push(entity);
          }
          if(entities.length === 0) {
            if(cachedEntities.length > 0) {
              cachedEntities = [];
              cachedPaintOrder = [];
              cachedBatches = [];
              entityCache.clear();
            }
            focusState.paintOrder = [];
            batchBuffer.setBatches([]);
            return;
          }

          const vw = Math.max(1, platform.windowing.width);
          const vh = Math.max(1, platform.windowing.height);
          const dpiScale = platform.presentation.dpiScale > 0 ? platform.presentation.dpiScale : 1;
          const defaultFontHandle = defaultFontState.font;

          function resolveFontId(fontHandle: number): number {
            if(!nativeFont) return 0;
            const effective = fontHandle !== 0 ? fontHandle : defaultFontHandle;
            return effective !== 0 && loadedFontIds.has(effective) ? effective : 0;
          }

          function measureText(
            text: string,
            fontSize: number,
            wrap: boolean,
            maxWidth: number | undefined,
            fontHandle: Handle<FontData>,
            fontStyle: UiFontStyle
          ): { width: number, height: number } {
            const fid = resolveFontId(fontHandle);
            if(fid !== 0 && nativeFont) {
              const wrapW = wrap && maxWidth !== undefined && Number.isFinite(maxWidth) ? Math.max(1, maxWidth) : 0;
              const m = nativeFont.measureText(fid, text, fontSize, dpiScale, fontStyleToFlags(fontStyle), wrapW);
              if(m) return { width: m.width, height: m.height };
            }
            return measureUiText(text, fontSize, wrap, maxWidth);
          }

          // Determine if layout inputs changed since last frame
          const envChanged =
            dpiScale !== lastDpiScale ||
            defaultFontHandle !== lastDefaultFont ||
            fontGeneration !== lastFontGen;
          let layoutDirty = vw !== lastVw || vh !== lastVh || envChanged || entities.length !== cachedEntities.length;
          if(!layoutDirty) {
            for(let i = 0; i < entities.length; i++) {
              if(entities[i] !== cachedEntities[i]) {
                layoutDirty = true;
                break;
              }
            }
          }

          for(let i = 0; i < entities.length; i++) {
            const entity = entities[i]!;
            if(!game.world._locateEntity(entity, scratchLoc) || !scratchLoc.arch) continue;
            const arch = scratchLoc.arch;
            const row = scratchLoc.row;

            const parents = game.world.targets(entity, ChildOf);
            const parent: Entity | -1 = parents.length > 0 ? parents[0]! : -1;
            const nodeTick = arch.changedTicks.get(UiNode.id)![row]!;
            const textTicks = arch.changedTicks.get(UiText.id);
            const hasText = textTicks !== undefined;
            const textTick = hasText ? textTicks[row]! : -1;

            let entry = entityCache.get(entity);
            if(!entry) {
              entry = {
                parent,
                nodeTick,
                textTick: -2,
                hasText,
                measuredW: -1,
                measuredH: -1,
                lx: Number.NaN,
                ly: Number.NaN,
                lw: -1,
                lh: -1,
                clipX: Number.NaN,
                clipY: Number.NaN,
                clipW: -1,
                clipH: -1,
                selfClip: false,
                visible: false,
                padL: 0,
                padT: 0,
                padR: 0,
                padB: 0,
                bgR: 0,
                bgG: 0,
                bgB: 0,
                bgA: 0,
                imgTex: 0,
                imgR: 0,
                imgG: 0,
                imgB: 0,
                imgA: 0,
                borderW: 0,
                borderR: 0,
                borderG: 0,
                borderB: 0,
                borderA: 0,
                focused: false,
                text: "",
                fontHandle: 0,
                resolvedFontId: 0,
                fontSize: 0,
                fontStyle: "normal",
                textAlign: "left",
                verticalAlign: "center",
                textWrap: false,
                textTexId: BUILTIN_FONT_TEX_ID,
                textR: 0,
                textG: 0,
                textB: 0,
                textA: 0,
                bgVerts: null,
                imgVerts: null,
                overlaySolidVerts: null,
                textVerts: null
              };
              entityCache.set(entity, entry);
              layoutDirty = true;
            } else {
              if(entry.parent !== parent || entry.nodeTick !== nodeTick || entry.hasText !== hasText) {
                entry.parent = parent;
                entry.nodeTick = nodeTick;
                entry.hasText = hasText;
                layoutDirty = true;
              }
            }

            if(hasText && (entry.textTick !== textTick || envChanged)) {
              entry.textTick = textTick;
              const textCols = arch.columns.get(UiText.id)!;
              const txt = (textCols.text as string[])[row]!;
              const fontHandle = (textCols.font as Float64Array)[row]!;
              const fontSize = (textCols.fontSize as Float32Array)[row]!;
              const fontStyle = (textCols.fontStyle as UiFontStyle[])[row]!;
              const wrap = (textCols.wrap as Uint8Array)[row]! !== 0;
              const resolvedFontId = resolveFontId(fontHandle);
              if(
                txt !== entry.text ||
                fontHandle !== entry.fontHandle ||
                resolvedFontId !== entry.resolvedFontId ||
                fontSize !== entry.fontSize ||
                fontStyle !== entry.fontStyle ||
                wrap !== entry.textWrap ||
                envChanged ||
                entry.measuredW < 0
              ) {
                if(wrap || entry.textWrap) {
                  entry.measuredW = -1;
                  entry.measuredH = -1;
                  layoutDirty = true;
                } else {
                  const m = txt.length > 0
                    ? measureText(txt, fontSize, false, undefined, fontHandle as Handle<FontData>, fontStyle)
                    : { width: 0, height: 0 };
                  if(m.width !== entry.measuredW || m.height !== entry.measuredH) {
                    entry.measuredW = m.width;
                    entry.measuredH = m.height;
                    layoutDirty = true;
                  }
                }
              }
            }
          }

          if(layoutDirty) {
            // Prune despawned entities from cache if entity set shrank or changed
            if(entityCache.size > entities.length) {
              const live = new Set<Entity>(entities);
              for(const key of entityCache.keys()) {
                if(!live.has(key)) entityCache.delete(key);
              }
            }
            cachedPaintOrder = computeUiTreeLayout(game.world, entities, vw, vh, measureText);
            cachedEntities = entities;
            lastVw = vw;
            lastVh = vh;
            lastDpiScale = dpiScale;
            lastDefaultFont = defaultFontHandle;
            lastFontGen = fontGeneration;
          }

          focusState.paintOrder = cachedPaintOrder;

          const activeBackend = game.world.getResource(RenderBackendResource) ?? backend;
          if(uploadedBackend !== activeBackend) {
            clearTextTexCache(uploadedBackend);
            activeBackend.uploadTexture(BUILTIN_FONT_TEX_ID as Handle<TextureData>, getBuiltinFontAtlas());
            uploadedBackend = activeBackend;
          }

          // Check per-entity visual changes and rebuild only dirty entity geometry
          let batchesDirty = layoutDirty;
          const paintOrder = cachedPaintOrder;

          for(let i = 0; i < paintOrder.length; i++) {
            const entity = paintOrder[i]!;
            const entry = entityCache.get(entity);
            if(!entry || !game.world._locateEntity(entity, scratchLoc) || !scratchLoc.arch) continue;
            const arch = scratchLoc.arch;
            const row = scratchLoc.row;

            const layoutCols = arch.columns.get(ComputedLayout.id);
            if(!layoutCols) continue;
            const visible = (layoutCols.visible as Uint8Array)[row]! !== 0;
            const lx = (layoutCols.x as Float32Array)[row]!;
            const ly = (layoutCols.y as Float32Array)[row]!;
            const lw = (layoutCols.width as Float32Array)[row]!;
            const lh = (layoutCols.height as Float32Array)[row]!;
            const clipX = (layoutCols.clipX as Float32Array)[row]!;
            const clipY = (layoutCols.clipY as Float32Array)[row]!;
            const clipW = (layoutCols.clipWidth as Float32Array)[row]!;
            const clipH = (layoutCols.clipHeight as Float32Array)[row]!;

            const layoutChanged = visible !== entry.visible ||
              lx !== entry.lx || ly !== entry.ly || lw !== entry.lw || lh !== entry.lh ||
              clipX !== entry.clipX || clipY !== entry.clipY || clipW !== entry.clipW || clipH !== entry.clipH;

            if(!visible || lw <= 0 || lh <= 0 || clipW <= 0 || clipH <= 0) {
              if(layoutChanged) {
                entry.visible = visible;
                entry.lx = lx;
                entry.ly = ly;
                entry.lw = lw;
                entry.lh = lh;
                entry.clipX = clipX;
                entry.clipY = clipY;
                entry.clipW = clipW;
                entry.clipH = clipH;
                entry.bgVerts = null;
                entry.imgVerts = null;
                entry.overlaySolidVerts = null;
                entry.textVerts = null;
                batchesDirty = true;
              }
              continue;
            }

            const nodeClip: UiClipRect = { x: clipX, y: clipY, width: clipW, height: clipH };

            // Read BackgroundColor
            const bgCols = arch.columns.get(BackgroundColor.id);
            let bgR = 0, bgG = 0, bgB = 0, bgA = 0;
            if(bgCols) {
              const cBuf = bgCols.color as Float32Array;
              const off = row * 4;
              bgR = cBuf[off]!;
              bgG = cBuf[off + 1]!;
              bgB = cBuf[off + 2]!;
              bgA = cBuf[off + 3]!;
            }
            const bgChanged = layoutChanged ||
              bgR !== entry.bgR || bgG !== entry.bgG || bgB !== entry.bgB || bgA !== entry.bgA;
            if(bgChanged) {
              entry.bgR = bgR;
              entry.bgG = bgG;
              entry.bgB = bgB;
              entry.bgA = bgA;
              if(bgA > 0) {
                const v: number[] = [];
                pushUiQuadRGBA(v, lx, ly, lw, lh, 0, 0, 1, 1, bgR, bgG, bgB, bgA, nodeClip);
                entry.bgVerts = v.length > 0 ? v : null;
              } else {
                entry.bgVerts = null;
              }
              batchesDirty = true;
            }

            // Read UiImage
            const imgCols = arch.columns.get(UiImage.id);
            let imgTex = 0, imgR = 0, imgG = 0, imgB = 0, imgA = 0;
            if(imgCols) {
              imgTex = (imgCols.texture as Float64Array)[row]!;
              const cBuf = imgCols.color as Float32Array;
              const off = row * 4;
              imgR = cBuf[off]!;
              imgG = cBuf[off + 1]!;
              imgB = cBuf[off + 2]!;
              imgA = cBuf[off + 3]!;
            }
            const imgChanged = layoutChanged ||
              imgTex !== entry.imgTex || imgR !== entry.imgR || imgG !== entry.imgG ||
              imgB !== entry.imgB || imgA !== entry.imgA;
            if(imgChanged) {
              entry.imgTex = imgTex;
              entry.imgR = imgR;
              entry.imgG = imgG;
              entry.imgB = imgB;
              entry.imgA = imgA;
              if(imgTex !== 0) {
                const v: number[] = [];
                pushUiQuadRGBA(v, lx, ly, lw, lh, 0, 0, 1, 1, imgR, imgG, imgB, imgA, nodeClip);
                entry.imgVerts = v.length > 0 ? v : null;
              } else {
                entry.imgVerts = null;
              }
              batchesDirty = true;
            }

            // Read Border + Interaction focus ring (both use texture 0 after UiImage)
            const borderCols = arch.columns.get(Border.id);
            let borderW = 0, borderR = 0, borderG = 0, borderB = 0, borderA = 0;
            if(borderCols) {
              borderW = (borderCols.width as Float32Array)[row]!;
              const cBuf = borderCols.color as Float32Array;
              const off = row * 4;
              borderR = cBuf[off]!;
              borderG = cBuf[off + 1]!;
              borderB = cBuf[off + 2]!;
              borderA = cBuf[off + 3]!;
            }
            const interCols = arch.columns.get(Interaction.id);
            const focused = interCols ? (interCols.focused as Uint8Array)[row]! !== 0 : false;
            const overlayChanged = layoutChanged ||
              borderW !== entry.borderW || borderR !== entry.borderR || borderG !== entry.borderG ||
              borderB !== entry.borderB || borderA !== entry.borderA || focused !== entry.focused;
            if(overlayChanged) {
              entry.borderW = borderW;
              entry.borderR = borderR;
              entry.borderG = borderG;
              entry.borderB = borderB;
              entry.borderA = borderA;
              entry.focused = focused;
              if((borderW > 0 && borderA > 0) || focused) {
                const v: number[] = [];
                if(borderW > 0 && borderA > 0) {
                  const bw = borderW;
                  pushUiQuadRGBA(v, lx, ly, lw, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                  pushUiQuadRGBA(v, lx, ly + lh - bw, lw, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                  pushUiQuadRGBA(v, lx, ly + bw, bw, Math.max(0, lh - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                  pushUiQuadRGBA(v, lx + lw - bw, ly + bw, bw, Math.max(0, lh - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                }
                if(focused) {
                  const fw = 2;
                  pushUiQuadRGBA(v, lx - fw, ly - fw, lw + fw * 2, fw, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A, nodeClip);
                  pushUiQuadRGBA(v, lx - fw, ly + lh, lw + fw * 2, fw, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A, nodeClip);
                  pushUiQuadRGBA(v, lx - fw, ly, fw, lh, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A, nodeClip);
                  pushUiQuadRGBA(v, lx + lw, ly, fw, lh, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A, nodeClip);
                }
                entry.overlaySolidVerts = v.length > 0 ? v : null;
              } else {
                entry.overlaySolidVerts = null;
              }
              batchesDirty = true;
            }

            // Read UiText + UiNode padding / overflow
            const textCols = arch.columns.get(UiText.id);
            let txt = "";
            let fontHandle = 0;
            let resolvedFontId = 0;
            let fontSize = 0;
            let fontStyle: UiFontStyle = "normal";
            let textAlign: UiTextAlign = "left";
            let verticalAlign: UiVerticalAlign = "center";
            let textWrap = false;
            let selfClip = false;
            let textR = 0, textG = 0, textB = 0, textA = 0;
            let padL = 0, padT = 0, padR = 0, padB = 0;
            if(textCols) {
              txt = (textCols.text as string[])[row]!;
              fontHandle = (textCols.font as Float64Array)[row]!;
              resolvedFontId = resolveFontId(fontHandle);
              fontSize = (textCols.fontSize as Float32Array)[row]!;
              fontStyle = (textCols.fontStyle as UiFontStyle[])[row]!;
              textAlign = (textCols.align as UiTextAlign[])[row]!;
              verticalAlign = (textCols.verticalAlign as UiVerticalAlign[])[row]!;
              textWrap = (textCols.wrap as Uint8Array)[row]! !== 0;
              const cBuf = textCols.color as Float32Array;
              const off = row * 4;
              textR = cBuf[off]!;
              textG = cBuf[off + 1]!;
              textB = cBuf[off + 2]!;
              textA = cBuf[off + 3]!;
              const nodeCols = arch.columns.get(UiNode.id);
              if(nodeCols) {
                const pad = (nodeCols.padding as UiEdges[])[row]!;
                padL = pad.left;
                padT = pad.top;
                padR = pad.right;
                padB = pad.bottom;
                selfClip = (nodeCols.overflow as UiOverflow[])[row]! === "clip";
              }
            }
            const textChanged = layoutChanged || envChanged ||
              txt !== entry.text || fontHandle !== entry.fontHandle || resolvedFontId !== entry.resolvedFontId ||
              fontSize !== entry.fontSize || fontStyle !== entry.fontStyle ||
              textAlign !== entry.textAlign || verticalAlign !== entry.verticalAlign ||
              textWrap !== entry.textWrap || selfClip !== entry.selfClip ||
              textR !== entry.textR || textG !== entry.textG || textB !== entry.textB || textA !== entry.textA ||
              padL !== entry.padL || padT !== entry.padT || padR !== entry.padR || padB !== entry.padB;
            if(textChanged) {
              entry.text = txt;
              entry.fontHandle = fontHandle;
              entry.resolvedFontId = resolvedFontId;
              entry.fontSize = fontSize;
              entry.fontStyle = fontStyle;
              entry.textAlign = textAlign;
              entry.verticalAlign = verticalAlign;
              entry.textWrap = textWrap;
              entry.selfClip = selfClip;
              entry.textR = textR;
              entry.textG = textG;
              entry.textB = textB;
              entry.textA = textA;
              entry.padL = padL;
              entry.padT = padT;
              entry.padR = padR;
              entry.padB = padB;
              if(txt.length > 0 && textA > 0) {
                const v: number[] = [];
                const textClip = selfClip ? intersectUiClip(nodeClip, lx, ly, lw, lh) : nodeClip;
                const innerX = lx + padL;
                const innerY = ly + padT;
                const innerW = Math.max(0, lw - padL - padR);
                const innerH = Math.max(0, lh - padT - padB);
                if(resolvedFontId !== 0 && nativeFont) {
                  const wrapW = textWrap ? Math.max(1, Math.floor(innerW)) : 0;
                  const cacheKey = `${resolvedFontId}|${Math.round(fontSize * 10)}|${Math.round(dpiScale * 100)}|${fontStyle}|${textAlign}|${wrapW}|${txt}`;
                  let cached = textTexCache.get(cacheKey);
                  if(!cached) {
                    const raster = nativeFont.renderText(
                      resolvedFontId,
                      txt,
                      fontSize,
                      dpiScale,
                      fontStyleToFlags(fontStyle),
                      textAlignToNative(textAlign),
                      wrapW
                    );
                    if(raster.width > 0 && raster.height > 0 && raster.pixels.length > 0) {
                      if(textTexCache.size >= MAX_CACHED_TEXT_TEXTURES) {
                        let oldestKey: string | null = null;
                        let oldestFrame = Infinity;
                        for(const [k, item] of textTexCache) {
                          if(item.lastUsedFrame < oldestFrame) {
                            oldestFrame = item.lastUsedFrame;
                            oldestKey = k;
                          }
                        }
                        if(oldestKey !== null) {
                          const evicted = textTexCache.get(oldestKey)!;
                          activeBackend.deleteTexture?.(evicted.texId as Handle<TextureData>);
                          textTexCache.delete(oldestKey);
                        }
                      }
                      const texId = nextTextTexId++;
                      if(nextTextTexId >= 0xeffffff0) nextTextTexId = TEXT_TEX_ID_BASE;
                      activeBackend.uploadTexture(texId as Handle<TextureData>, {
                        width: raster.width,
                        height: raster.height,
                        pixels: raster.pixels
                      });
                      cached = {
                        key: cacheKey,
                        texId,
                        logicalWidth: raster.logicalWidth,
                        logicalHeight: raster.logicalHeight,
                        lastUsedFrame: frameCounter
                      };
                      textTexCache.set(cacheKey, cached);
                    }
                  } else {
                    cached.lastUsedFrame = frameCounter;
                  }
                  if(cached) {
                    let qx = innerX;
                    if(textAlign === "center") qx = innerX + (innerW - cached.logicalWidth) * 0.5;
                    else if(textAlign === "right") qx = innerX + (innerW - cached.logicalWidth);
                    let qy = innerY;
                    if(verticalAlign === "center") qy = innerY + Math.max(0, (innerH - cached.logicalHeight) * 0.5);
                    else if(verticalAlign === "bottom") qy = innerY + Math.max(0, innerH - cached.logicalHeight);
                    pushUiQuadRGBA(
                      v,
                      qx,
                      qy,
                      cached.logicalWidth,
                      cached.logicalHeight,
                      0,
                      0,
                      1,
                      1,
                      textR,
                      textG,
                      textB,
                      textA,
                      textClip
                    );
                    entry.textTexId = cached.texId;
                  } else {
                    entry.textTexId = BUILTIN_FONT_TEX_ID;
                  }
                } else {
                  emitUiTextQuadsRGBA(
                    v,
                    txt,
                    innerX,
                    innerY,
                    innerW,
                    innerH,
                    fontSize,
                    textAlign,
                    textR,
                    textG,
                    textB,
                    textA,
                    textWrap,
                    textClip,
                    verticalAlign
                  );
                  entry.textTexId = BUILTIN_FONT_TEX_ID;
                }
                entry.textVerts = v.length > 0 ? v : null;
              } else {
                entry.textVerts = null;
                entry.textTexId = BUILTIN_FONT_TEX_ID;
              }
              batchesDirty = true;
            }

            if(layoutChanged) {
              entry.visible = visible;
              entry.lx = lx;
              entry.ly = ly;
              entry.lw = lw;
              entry.lh = lh;
              entry.clipX = clipX;
              entry.clipY = clipY;
              entry.clipW = clipW;
              entry.clipH = clipH;
            }
          }

          if(batchesDirty) {
            const batches: UiQuadBatch[] = [];
            let currentTexId = -1;
            let currentChunks: number[][] = [];
            let currentLen = 0;

            function flushBatch(): void {
              if(currentLen >= 24 && currentTexId >= 0) {
                const verts = new Float32Array(currentLen);
                let offset = 0;
                for(let c = 0; c < currentChunks.length; c++) {
                  const chunk = currentChunks[c]!;
                  verts.set(chunk, offset);
                  offset += chunk.length;
                }
                batches.push({ textureId: currentTexId, vertices: verts });
              }
              currentChunks = [];
              currentLen = 0;
              currentTexId = -1;
            }

            function appendVerts(texId: number, chunk: number[] | null): void {
              if(!chunk || chunk.length === 0) return;
              if(currentTexId !== texId) {
                flushBatch();
                currentTexId = texId;
              }
              currentChunks.push(chunk);
              currentLen += chunk.length;
            }

            for(let i = 0; i < paintOrder.length; i++) {
              const entry = entityCache.get(paintOrder[i]!);
              if(!entry || !entry.visible || entry.lw <= 0 || entry.lh <= 0 || entry.clipW <= 0 || entry.clipH <= 0) {
                continue;
              }
              appendVerts(0, entry.bgVerts);
              appendVerts(entry.imgTex, entry.imgVerts);
              appendVerts(0, entry.overlaySolidVerts);
              appendVerts(entry.textTexId, entry.textVerts);
            }

            flushBatch();
            cachedBatches = batches;
          }

          batchBuffer.setBatches(cachedBatches);
        }
      ).named("UiFeature::layoutAndRender")
    );
  }
}
