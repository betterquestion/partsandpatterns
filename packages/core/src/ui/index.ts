import { emit, Feature, PostUpdate, PreUpdate, system, type Game } from "../app/index.ts";
import { AssetServer } from "../assets/index.ts";
import { AssetUploads } from "../assets/uploads.ts";
import { defineResource, mut, query, type Entity, type Handle, type World } from "../ecs/index.ts";
import { InputFeature, Keyboard, Mouse, MouseButton, ScanCode, TextInput } from "../input/index.ts";
import type { Color } from "../math/index.ts";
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
  UiCheckbox,
  UiImage,
  UiInteractiveStyle,
  UiNode,
  UiProgressBar,
  UiScroll,
  UiScrollChanged,
  UiSlider,
  UiText,
  UiTextChanged,
  UiTextInput,
  UiTextSubmitted,
  UiToggle,
  UiToggleChanged,
  UiValueChanged,
  type UiEdges,
  type UiInteractionState,
  type UiOverflow,
  type UiProgressDirection,
  type UiScrollAxis,
  type UiSliderOrientation,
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
import {
  clampCaret,
  clampNumber,
  computeHorizontalScrollbar,
  computeVerticalScrollbar,
  deleteBackwardAtCaret,
  deleteForwardAtCaret,
  emitCheckboxQuads,
  emitProgressBarQuads,
  emitScrollbarQuads,
  emitSliderQuads,
  emitToggleQuads,
  getSelectedText,
  getSelectionRange,
  hitTestTextCaret,
  insertTextAtCaret,
  pointerToSliderValue,
  snapSliderValue,
  UiTheme,
  type PendingScrollbar
} from "./widgets.ts";

export {
  BackgroundColor,
  Border,
  Click,
  ComputedLayout,
  FocusChanged,
  Interaction,
  PointerEnter,
  PointerLeave,
  UiCheckbox,
  uiEdges,
  UiImage,
  UiInteractiveStyle,
  UiNode,
  UiProgressBar,
  UiScroll,
  UiScrollChanged,
  UiSlider,
  UiText,
  UiTextChanged,
  UiTextInput,
  UiTextSubmitted,
  UiToggle,
  UiToggleChanged,
  UiValueChanged,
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
  type UiProgressDirection,
  type UiScrollAxis,
  type UiScrollEvent,
  type UiSliderOrientation,
  type UiTextAlign,
  type UiTextEvent,
  type UiToggleEvent,
  type UiVal,
  type UiValueEvent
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
export { UiTheme, type UiThemeData } from "./widgets.ts";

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

interface CachedUiEntity {
  parent: Entity | -1,
  nodeTick: number,
  textTick: number,
  hasText: boolean,
  scrollX: number,
  scrollY: number,
  scrollAxis: UiScrollAxis | null,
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
  ringW: number,
  ringOff: number,
  ringR: number,
  ringG: number,
  ringB: number,
  ringA: number,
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
  textOffsetX: number,
  widgetSig: string,
  scrollbarSig: string,
  // Cached per-entity vertex arrays
  bgVerts: number[] | null,
  imgVerts: number[] | null,
  widgetVerts: number[] | null,
  overlaySolidVerts: number[] | null,
  textVerts: number[] | null,
  scrollbarVerts: number[] | null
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
  focusable: boolean,
  disabled: boolean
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

function pointInRect(px: number, py: number, x: number, y: number, w: number, h: number): boolean {
  return w > 0 && h > 0 && px >= x && py >= y && px <= x + w && py <= y + h;
}

function resolveStateColor(
  baseR: number,
  baseG: number,
  baseB: number,
  baseA: number,
  disabled: boolean,
  state: UiInteractionState,
  focused: boolean,
  disabledCol: Color | null,
  pressedCol: Color | null,
  hoveredCol: Color | null,
  focusedCol: Color | null
): [number, number, number, number] {
  const override = disabled
    ? disabledCol
    : state === "pressed"
      ? (pressedCol ?? hoveredCol)
      : state === "hovered"
        ? hoveredCol
        : focused
          ? focusedCol
          : null;
  if(override) return [override.r, override.g, override.b, override.a];
  return [baseR, baseG, baseB, baseA];
}

export class UiFeature extends Feature {
  static override readonly requires = [InputFeature, RenderFeature];
  build(game: Game): void {
    game.addEvent(PointerEnter);
    game.addEvent(PointerLeave);
    game.addEvent(Click);
    game.addEvent(FocusChanged);
    game.addEvent(UiScrollChanged);
    game.addEvent(UiTextChanged);
    game.addEvent(UiTextSubmitted);
    game.addEvent(UiValueChanged);
    game.addEvent(UiToggleChanged);

    if(!game.world.hasResource(UiFocusState)) {
      game.insertResource(UiFocusState);
    }
    if(!game.world.hasResource(UiDefaultFont)) {
      game.insertResource(UiDefaultFont);
    }
    if(!game.world.hasResource(UiTheme)) {
      game.insertResource(UiTheme);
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

    // Widget interaction drag state
    let activeSliderDrag: Entity | null = null;
    let activeTextSelectDrag: Entity | null = null;
    let activeScrollbarDrag: { entity: Entity, axis: "vertical" | "horizontal" } | null = null;
    let dragScrollState: {
      entity: Entity,
      startX: number,
      startY: number,
      lastX: number,
      lastY: number,
      active: boolean
    } | null = null;
    let uiOwnsTextInput = false;
    let caretResetFrame = 0;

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

    function resolveFontIdHelper(
      nativeFont: NativeHostFontBinding | undefined,
      fontHandle: number,
      defaultFontHandle: number
    ): number {
      if(!nativeFont) return 0;
      const effective = fontHandle !== 0 ? fontHandle : defaultFontHandle;
      return effective !== 0 && loadedFontIds.has(effective) ? effective : 0;
    }

    function measureTextHelper(
      nativeFont: NativeHostFontBinding | undefined,
      dpiScale: number,
      defaultFontHandle: number,
      text: string,
      fontSize: number,
      wrap: boolean,
      maxWidth: number | undefined,
      fontHandle: Handle<FontData>,
      fontStyle: UiFontStyle
    ): { width: number, height: number } {
      const fid = resolveFontIdHelper(nativeFont, fontHandle, defaultFontHandle);
      if(fid !== 0 && nativeFont) {
        const wrapW = wrap && maxWidth !== undefined && Number.isFinite(maxWidth) ? Math.max(1, maxWidth) : 0;
        const m = nativeFont.measureText(fid, text, fontSize, dpiScale, fontStyleToFlags(fontStyle), wrapW);
        if(m) return { width: m.width, height: m.height };
      }
      return measureUiText(text, fontSize, wrap, maxWidth);
    }

    function isEntityDisabled(world: World, entity: Entity, interDisabled: boolean): boolean {
      if(interDisabled) return true;
      const input = world.get(entity, UiTextInput);
      if(input && input.disabled) return true;
      const slider = world.get(entity, UiSlider);
      if(slider && slider.disabled) return true;
      const checkbox = world.get(entity, UiCheckbox);
      if(checkbox && checkbox.disabled) return true;
      const toggle = world.get(entity, UiToggle);
      if(toggle && toggle.disabled) return true;
      return false;
    }

    function getEntityPadding(world: World, entity: Entity): UiEdges {
      const node = world.get(entity, UiNode);
      return node ? node.padding : { top: 0, right: 0, bottom: 0, left: 0 };
    }

    // 1. Interaction, hit-testing, scroll, and interactive widget controls in PreUpdate
    game.addSystem(
      PreUpdate,
      system(
        {
          platform: PlatformResource,
          mouse: Mouse,
          kb: Keyboard,
          txt: mut(TextInput),
          focusState: mut(UiFocusState),
          defaultFontState: UiDefaultFont,
          onEnter: emit(PointerEnter),
          onLeave: emit(PointerLeave),
          onClick: emit(Click),
          onFocus: emit(FocusChanged),
          onScroll: emit(UiScrollChanged),
          onTextChange: emit(UiTextChanged),
          onTextSubmit: emit(UiTextSubmitted),
          onValueChange: emit(UiValueChanged),
          onToggleChange: emit(UiToggleChanged),
          interactables: query({
            inter: mut(Interaction),
            layout: ComputedLayout
          }),
          scrolls: query({
            scroll: mut(UiScroll),
            layout: ComputedLayout
          }),
          textInputs: query({
            input: mut(UiTextInput),
            layout: ComputedLayout
          }),
          sliders: query({
            slider: mut(UiSlider),
            layout: ComputedLayout
          }),
          checkboxes: query({
            checkbox: mut(UiCheckbox)
          }),
          toggles: query({
            toggle: mut(UiToggle)
          })
        },
        ({
          platform,
          mouse,
          kb,
          txt,
          focusState,
          defaultFontState,
          onEnter,
          onLeave,
          onClick,
          onFocus,
          onScroll,
          onTextChange,
          onTextSubmit,
          onValueChange,
          onToggleChange,
          interactables,
          scrolls,
          textInputs,
          sliders,
          checkboxes,
          toggles
        }) => {
          const px = mouse.x;
          const py = mouse.y;
          const leftDown = mouse.down(MouseButton.Left);
          const leftJustPressed = mouse.justPressed(MouseButton.Left);
          const leftJustReleased = mouse.justReleased(MouseButton.Left);

          // Helper maps for widgets this frame
          const scrollEntities: Entity[] = [];
          if(scrolls.count() > 0) {
            for(const { $entity: e } of scrolls) scrollEntities.push(e);
          }

          // Order scroll containers in paint order
          const orderedScrolls: Entity[] = [];
          if(scrollEntities.length > 0) {
            const scrollSet = new Set(scrollEntities);
            for(let i = 0; i < focusState.paintOrder.length; i++) {
              const e = focusState.paintOrder[i]!;
              if(scrollSet.has(e)) {
                orderedScrolls.push(e);
                scrollSet.delete(e);
              }
            }
            for(const e of scrollSet) orderedScrolls.push(e);
          }

          // 1a. Handle mouse wheel on topmost UiScroll under pointer
          if(orderedScrolls.length > 0 && (mouse.wheelX !== 0 || mouse.wheelY !== 0)) {
            for(let i = orderedScrolls.length - 1; i >= 0; i--) {
              const e = orderedScrolls[i]!;
              const layout = game.world.get(e, ComputedLayout);
              const sc = game.world.get(e, UiScroll);
              if(!layout || !sc || !layout.visible) continue;
              if(!pointInLayout(
                px, py,
                layout.x, layout.y, layout.width, layout.height,
                layout.clipX, layout.clipY, layout.clipWidth, layout.clipHeight
              )) continue;

              const allowX = sc.axis === "horizontal" || sc.axis === "both";
              const allowY = sc.axis === "vertical" || sc.axis === "both";
              let dx = allowX ? -mouse.wheelX * sc.wheelSpeed : 0;
              let dy = allowY ? -mouse.wheelY * sc.wheelSpeed : 0;
              if(allowX && (!allowY || kb.shift) && dx === 0 && mouse.wheelY !== 0) {
                dx = -mouse.wheelY * sc.wheelSpeed;
                if(kb.shift) dy = 0;
              }
              const nextX = clampNumber(sc.scrollX + dx, 0, sc.maxScrollX);
              const nextY = clampNumber(sc.scrollY + dy, 0, sc.maxScrollY);
              if(nextX !== sc.scrollX || nextY !== sc.scrollY) {
                sc.scrollX = nextX;
                sc.scrollY = nextY;
                onScroll.send({ entity: e, scrollX: nextX, scrollY: nextY });
                break;
              }
            }
          }

          // 1b. Handle scrollbar thumb drag start / move / release
          let consumedPressByScrollbar = false;
          if(leftJustPressed && orderedScrolls.length > 0) {
            for(let i = orderedScrolls.length - 1; i >= 0; i--) {
              const e = orderedScrolls[i]!;
              const layout = game.world.get(e, ComputedLayout);
              const sc = game.world.get(e, UiScroll);
              if(!layout || !sc || !layout.visible || !sc.showScrollbar) continue;
              if(!pointInLayout(
                px, py,
                layout.x, layout.y, layout.width, layout.height,
                layout.clipX, layout.clipY, layout.clipWidth, layout.clipHeight
              )) continue;

              const showV = (sc.axis === "vertical" || sc.axis === "both") && sc.maxScrollY > 0.5;
              const showH = (sc.axis === "horizontal" || sc.axis === "both") && sc.maxScrollX > 0.5;
              if(showV) {
                const vbar = computeVerticalScrollbar(
                  layout.x, layout.y, layout.width, layout.height,
                  sc.scrollbarWidth, sc.scrollY, sc.maxScrollY, sc.contentHeight, showH
                );
                if(vbar && pointInRect(px, py, vbar.trackX, vbar.trackY, vbar.trackW, vbar.trackH)) {
                  activeScrollbarDrag = { entity: e, axis: "vertical" };
                  consumedPressByScrollbar = true;
                  break;
                }
              }
              if(showH) {
                const hbar = computeHorizontalScrollbar(
                  layout.x, layout.y, layout.width, layout.height,
                  sc.scrollbarWidth, sc.scrollX, sc.maxScrollX, sc.contentWidth, showV
                );
                if(hbar && pointInRect(px, py, hbar.trackX, hbar.trackY, hbar.trackW, hbar.trackH)) {
                  activeScrollbarDrag = { entity: e, axis: "horizontal" };
                  consumedPressByScrollbar = true;
                  break;
                }
              }
            }
          }

          if(activeScrollbarDrag !== null) {
            if(!leftDown) {
              activeScrollbarDrag = null;
            } else {
              const sc = game.world.get(activeScrollbarDrag.entity, UiScroll);
              const layout = game.world.get(activeScrollbarDrag.entity, ComputedLayout);
              if(!sc || !layout || !layout.visible) {
                activeScrollbarDrag = null;
              } else if(activeScrollbarDrag.axis === "vertical") {
                const showH = (sc.axis === "horizontal" || sc.axis === "both") && sc.maxScrollX > 0.5;
                const vbar = computeVerticalScrollbar(
                  layout.x, layout.y, layout.width, layout.height,
                  sc.scrollbarWidth, sc.scrollY, sc.maxScrollY, sc.contentHeight, showH
                );
                if(vbar) {
                  const travel = Math.max(1, vbar.trackH - vbar.thumbH);
                  const t = clampNumber((py - vbar.trackY - vbar.thumbH * 0.5) / travel, 0, 1);
                  const nextY = t * sc.maxScrollY;
                  if(nextY !== sc.scrollY) {
                    sc.scrollY = nextY;
                    onScroll.send({ entity: activeScrollbarDrag.entity, scrollX: sc.scrollX, scrollY: nextY });
                  }
                }
              } else {
                const showV = (sc.axis === "vertical" || sc.axis === "both") && sc.maxScrollY > 0.5;
                const hbar = computeHorizontalScrollbar(
                  layout.x, layout.y, layout.width, layout.height,
                  sc.scrollbarWidth, sc.scrollX, sc.maxScrollX, sc.contentWidth, showV
                );
                if(hbar) {
                  const travel = Math.max(1, hbar.trackW - hbar.thumbW);
                  const t = clampNumber((px - hbar.trackX - hbar.thumbW * 0.5) / travel, 0, 1);
                  const nextX = t * sc.maxScrollX;
                  if(nextX !== sc.scrollX) {
                    sc.scrollX = nextX;
                    onScroll.send({ entity: activeScrollbarDrag.entity, scrollX: nextX, scrollY: sc.scrollY });
                  }
                }
              }
            }
          }

          // Fast path when no interactable UI entities exist
          if(interactables.count() === 0) {
            if(focusState.hovered !== null) {
              onLeave.send({ entity: focusState.hovered, x: px, y: py });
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
            if(uiOwnsTextInput) {
              txt.enabled = false;
              uiOwnsTextInput = false;
            }
            activeSliderDrag = null;
            activeTextSelectDrag = null;

            // Still allow content drag-to-scroll when there are no interactables
            if(leftJustPressed && !consumedPressByScrollbar && orderedScrolls.length > 0) {
              for(let i = orderedScrolls.length - 1; i >= 0; i--) {
                const e = orderedScrolls[i]!;
                const layout = game.world.get(e, ComputedLayout);
                const sc = game.world.get(e, UiScroll);
                if(!layout || !sc || !layout.visible || !sc.dragScroll) continue;
                if(sc.maxScrollX <= 0 && sc.maxScrollY <= 0) continue;
                if(pointInLayout(
                  px, py,
                  layout.x, layout.y, layout.width, layout.height,
                  layout.clipX, layout.clipY, layout.clipWidth, layout.clipHeight
                )) {
                  dragScrollState = { entity: e, startX: px, startY: py, lastX: px, lastY: py, active: false };
                  break;
                }
              }
            }
            if(dragScrollState !== null) {
              if(!leftDown) {
                dragScrollState = null;
              } else {
                const sc = game.world.get(dragScrollState.entity, UiScroll);
                if(!sc) {
                  dragScrollState = null;
                } else {
                  if(!dragScrollState.active && Math.hypot(px - dragScrollState.startX, py - dragScrollState.startY) >= 4) {
                    dragScrollState.active = true;
                  }
                  if(dragScrollState.active) {
                    const dx = px - dragScrollState.lastX;
                    const dy = py - dragScrollState.lastY;
                    const allowX = sc.axis === "horizontal" || sc.axis === "both";
                    const allowY = sc.axis === "vertical" || sc.axis === "both";
                    const nextX = allowX ? clampNumber(sc.scrollX - dx, 0, sc.maxScrollX) : sc.scrollX;
                    const nextY = allowY ? clampNumber(sc.scrollY - dy, 0, sc.maxScrollY) : sc.scrollY;
                    if(nextX !== sc.scrollX || nextY !== sc.scrollY) {
                      sc.scrollX = nextX;
                      sc.scrollY = nextY;
                      onScroll.send({ entity: dragScrollState.entity, scrollX: nextX, scrollY: nextY });
                    }
                  }
                  dragScrollState.lastX = px;
                  dragScrollState.lastY = py;
                }
              }
            }
            return;
          }

          // Gather interactable entities in paint order (reuse scratch snaps)
          byEntity.clear();
          let poolIdx = 0;
          for(const { $entity: entity, inter, layout } of interactables) {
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
                focusable: false,
                disabled: false
              };
              snapPool.push(snap);
            }
            poolIdx++;
            const disabled = isEntityDisabled(game.world, entity, inter.disabled);
            snap.x = layout.x;
            snap.y = layout.y;
            snap.width = layout.width;
            snap.height = layout.height;
            snap.clipX = layout.clipX;
            snap.clipY = layout.clipY;
            snap.clipWidth = layout.clipWidth;
            snap.clipHeight = layout.clipHeight;
            snap.visible = layout.visible;
            snap.focusable = inter.focusable && !disabled;
            snap.disabled = disabled;
            byEntity.set(entity, snap);
          }

          // Invalidate stale focus/press references
          if(focusState.focused !== null) {
            const focusedSnap = byEntity.get(focusState.focused);
            if(!focusedSnap || !focusedSnap.visible || !focusedSnap.focusable || focusedSnap.disabled) {
              const prev = focusState.focused;
              focusState.focused = null;
              onFocus.send({ previous: prev, current: null });
            }
          }
          if(focusState.pressed !== null) {
            const pressedSnap = byEntity.get(focusState.pressed);
            if(!pressedSnap || !pressedSnap.visible || pressedSnap.disabled) {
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
          if(!consumedPressByScrollbar && activeScrollbarDrag === null) {
            for(let i = ordered.length - 1; i >= 0; i--) {
              const e = ordered[i]!;
              const snap = byEntity.get(e)!;
              if(!snap.visible) continue;
              if(pointInLayout(
                px, py,
                snap.x, snap.y, snap.width, snap.height,
                snap.clipX, snap.clipY, snap.clipWidth, snap.clipHeight
              )) {
                hit = snap.disabled ? null : e;
                break;
              }
            }
          }

          // Hover enter / leave transitions
          const prevHover = focusState.hovered;
          if(hit !== prevHover) {
            if(prevHover !== null) onLeave.send({ entity: prevHover, x: px, y: py });
            if(hit !== null) onEnter.send({ entity: hit, x: px, y: py });
            focusState.hovered = hit;
          }

          const nativeFont = getNativeHostGlobal()?.font;
          const dpiScale = platform.presentation.dpiScale > 0 ? platform.presentation.dpiScale : 1;
          const defaultFontHandle = defaultFontState.font;

          function updateSliderFromPointer(entity: Entity): void {
            const slider = game.world.get(entity, UiSlider);
            const layout = game.world.get(entity, ComputedLayout);
            if(!slider || !layout || slider.disabled) return;
            const pad = getEntityPadding(game.world, entity);
            const innerX = layout.x + pad.left;
            const innerY = layout.y + pad.top;
            const innerW = Math.max(1, layout.width - pad.left - pad.right);
            const innerH = Math.max(1, layout.height - pad.top - pad.bottom);
            const next = pointerToSliderValue(
              px, py, innerX, innerY, innerW, innerH,
              slider.thumbSize, slider.orientation, slider.min, slider.max, slider.step
            );
            if(next !== slider.value) {
              slider.value = next;
              onValueChange.send({ entity, value: next });
            }
          }

          function caretFromPointer(
            entity: Entity,
            input: { readonly value: string, readonly password: boolean, readonly fontSize: number, readonly font: Handle<FontData> }
          ): number {
            const layout = game.world.get(entity, ComputedLayout);
            if(!layout) return input.value.length;
            const pad = getEntityPadding(game.world, entity);
            const display = input.password ? "*".repeat(input.value.length) : input.value;
            const localX = px - (layout.x + pad.left);
            return hitTestTextCaret(localX, display, prefix => measureTextHelper(
              nativeFont, dpiScale, defaultFontHandle,
              prefix, input.fontSize, false, undefined, input.font, "normal"
            ).width);
          }

          function triggerWidgetClick(entity: Entity): void {
            const cb = game.world.get(entity, UiCheckbox);
            if(cb && !cb.disabled) {
              cb.checked = !cb.checked;
              onToggleChange.send({ entity, checked: cb.checked });
              return;
            }
            const tg = game.world.get(entity, UiToggle);
            if(tg && !tg.disabled) {
              tg.checked = !tg.checked;
              onToggleChange.send({ entity, checked: tg.checked });
            }
          }

          // Press / Click transitions
          if(leftJustPressed && !consumedPressByScrollbar) {
            focusState.pressed = hit;
            if(hit !== null) {
              const snap = byEntity.get(hit);
              if(snap && snap.focusable && focusState.focused !== hit) {
                const prev = focusState.focused;
                focusState.focused = hit;
                onFocus.send({ previous: prev, current: hit });
              }
              if(game.world.has(hit, UiSlider)) {
                activeSliderDrag = hit;
                updateSliderFromPointer(hit);
              } else if(game.world.has(hit, UiTextInput)) {
                const input = game.world.get(hit, UiTextInput)!;
                if(!input.disabled) {
                  const idx = caretFromPointer(hit, input);
                  input.caretIndex = idx;
                  if(!kb.shift) input.selectionStart = idx;
                  activeTextSelectDrag = hit;
                  caretResetFrame = frameCounter;
                }
              }
            } else if(focusState.focused !== null) {
              const prev = focusState.focused;
              focusState.focused = null;
              onFocus.send({ previous: prev, current: null });
            }

            // Start potential content drag-to-scroll if not pressing a slider or text input
            if(activeSliderDrag === null && activeTextSelectDrag === null && orderedScrolls.length > 0) {
              for(let i = orderedScrolls.length - 1; i >= 0; i--) {
                const e = orderedScrolls[i]!;
                const layout = game.world.get(e, ComputedLayout);
                const sc = game.world.get(e, UiScroll);
                if(!layout || !sc || !layout.visible || !sc.dragScroll) continue;
                if(sc.maxScrollX <= 0 && sc.maxScrollY <= 0) continue;
                if(pointInLayout(
                  px, py,
                  layout.x, layout.y, layout.width, layout.height,
                  layout.clipX, layout.clipY, layout.clipWidth, layout.clipHeight
                )) {
                  dragScrollState = { entity: e, startX: px, startY: py, lastX: px, lastY: py, active: false };
                  break;
                }
              }
            }
          }

          // Ongoing drag-to-scroll
          if(dragScrollState !== null) {
            if(!leftDown) {
              dragScrollState = null;
            } else {
              const sc = game.world.get(dragScrollState.entity, UiScroll);
              if(!sc) {
                dragScrollState = null;
              } else {
                if(!dragScrollState.active && Math.hypot(px - dragScrollState.startX, py - dragScrollState.startY) >= 4) {
                  dragScrollState.active = true;
                  focusState.pressed = null;
                }
                if(dragScrollState.active) {
                  const dx = px - dragScrollState.lastX;
                  const dy = py - dragScrollState.lastY;
                  const allowX = sc.axis === "horizontal" || sc.axis === "both";
                  const allowY = sc.axis === "vertical" || sc.axis === "both";
                  const nextX = allowX ? clampNumber(sc.scrollX - dx, 0, sc.maxScrollX) : sc.scrollX;
                  const nextY = allowY ? clampNumber(sc.scrollY - dy, 0, sc.maxScrollY) : sc.scrollY;
                  if(nextX !== sc.scrollX || nextY !== sc.scrollY) {
                    sc.scrollX = nextX;
                    sc.scrollY = nextY;
                    onScroll.send({ entity: dragScrollState.entity, scrollX: nextX, scrollY: nextY });
                  }
                }
                dragScrollState.lastX = px;
                dragScrollState.lastY = py;
              }
            }
          }

          // Ongoing slider drag
          if(activeSliderDrag !== null) {
            if(!leftDown) {
              activeSliderDrag = null;
            } else {
              updateSliderFromPointer(activeSliderDrag);
            }
          }

          // Ongoing text input drag selection
          if(activeTextSelectDrag !== null) {
            if(!leftDown) {
              activeTextSelectDrag = null;
            } else {
              const input = game.world.get(activeTextSelectDrag, UiTextInput);
              if(!input || input.disabled) {
                activeTextSelectDrag = null;
              } else {
                input.caretIndex = caretFromPointer(activeTextSelectDrag, input);
              }
            }
          }

          if(leftJustReleased) {
            if(focusState.pressed !== null && focusState.pressed === hit) {
              onClick.send({ entity: hit, x: px, y: py });
              triggerWidgetClick(hit);
            }
            focusState.pressed = null;
          } else if(!leftDown) {
            focusState.pressed = null;
          }

          // Keyboard Tab / Shift+Tab focus cycling
          focusables.length = 0;
          for(let i = 0; i < ordered.length; i++) {
            const e = ordered[i]!;
            const snap = byEntity.get(e)!;
            if(snap.visible && snap.focusable && !snap.disabled) focusables.push(e);
          }

          if(focusables.length > 0 && kb.justPressed(ScanCode.Tab)) {
            const shift = kb.shift;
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

          // Sync SDL3 TextInput enable state with focused UiTextInput
          const focusedEntity = focusState.focused;
          const focusedInput = focusedEntity !== null ? game.world.get(focusedEntity, UiTextInput) : undefined;
          const shouldEnableTextInput = focusedInput !== undefined && !focusedInput.disabled && !focusedInput.readOnly;
          if(shouldEnableTextInput) {
            if(!txt.enabled) {
              txt.enabled = true;
              uiOwnsTextInput = true;
            }
          } else if(uiOwnsTextInput) {
            txt.enabled = false;
            uiOwnsTextInput = false;
          }

          // Keyboard interaction for focused widget
          if(focusedEntity !== null) {
            const snap = byEntity.get(focusedEntity);
            if(snap && snap.visible && snap.focusable && !snap.disabled) {
              if(focusedInput !== undefined) {
                // UiTextInput keyboard & clipboard handling
                const len = focusedInput.value.length;
                focusedInput.caretIndex = clampCaret(focusedInput.caretIndex, len);
                focusedInput.selectionStart = clampCaret(focusedInput.selectionStart, len);
                const accel = kb.ctrl || kb.meta;

                if(accel && kb.justPressed(ScanCode.KeyA)) {
                  focusedInput.selectionStart = 0;
                  focusedInput.caretIndex = len;
                  caretResetFrame = frameCounter;
                } else if(accel && kb.justPressed(ScanCode.KeyC)) {
                  if(!focusedInput.password) {
                    const selected = getSelectedText(
                      focusedInput.value,
                      focusedInput.caretIndex,
                      focusedInput.selectionStart
                    );
                    if(selected.length > 0) platform.setClipboardText?.(selected);
                  }
                } else if(accel && kb.justPressed(ScanCode.KeyX)) {
                  if(!focusedInput.password) {
                    const selected = getSelectedText(
                      focusedInput.value,
                      focusedInput.caretIndex,
                      focusedInput.selectionStart
                    );
                    if(selected.length > 0) platform.setClipboardText?.(selected);
                  }
                  if(!focusedInput.readOnly) {
                    const [s, e] = getSelectionRange(
                      focusedInput.caretIndex,
                      focusedInput.selectionStart,
                      focusedInput.value.length
                    );
                    if(s !== e) {
                      const res = deleteBackwardAtCaret(
                        focusedInput.value,
                        focusedInput.caretIndex,
                        focusedInput.selectionStart
                      );
                      focusedInput.value = res.value;
                      focusedInput.caretIndex = res.caretIndex;
                      focusedInput.selectionStart = res.selectionStart;
                      if(res.changed) onTextChange.send({ entity: focusedEntity, value: res.value });
                      caretResetFrame = frameCounter;
                    }
                  }
                } else if(accel && kb.justPressed(ScanCode.KeyV)) {
                  if(!focusedInput.readOnly) {
                    const clip = platform.getClipboardText?.() ?? "";
                    if(clip.length > 0) {
                      const res = insertTextAtCaret(
                        focusedInput.value,
                        focusedInput.caretIndex,
                        focusedInput.selectionStart,
                        clip,
                        focusedInput.maxLength
                      );
                      focusedInput.value = res.value;
                      focusedInput.caretIndex = res.caretIndex;
                      focusedInput.selectionStart = res.selectionStart;
                      if(res.changed) onTextChange.send({ entity: focusedEntity, value: res.value });
                      caretResetFrame = frameCounter;
                    }
                  }
                }

                // Navigation keys
                if(kb.justPressed(ScanCode.ArrowLeft)) {
                  const [s, e] = getSelectionRange(
                    focusedInput.caretIndex,
                    focusedInput.selectionStart,
                    focusedInput.value.length
                  );
                  if(!kb.shift && s !== e) {
                    focusedInput.caretIndex = s;
                    focusedInput.selectionStart = s;
                  } else {
                    focusedInput.caretIndex = clampCaret(focusedInput.caretIndex - 1, focusedInput.value.length);
                    if(!kb.shift) focusedInput.selectionStart = focusedInput.caretIndex;
                  }
                  caretResetFrame = frameCounter;
                }
                if(kb.justPressed(ScanCode.ArrowRight)) {
                  const [s, e] = getSelectionRange(
                    focusedInput.caretIndex,
                    focusedInput.selectionStart,
                    focusedInput.value.length
                  );
                  if(!kb.shift && s !== e) {
                    focusedInput.caretIndex = e;
                    focusedInput.selectionStart = e;
                  } else {
                    focusedInput.caretIndex = clampCaret(focusedInput.caretIndex + 1, focusedInput.value.length);
                    if(!kb.shift) focusedInput.selectionStart = focusedInput.caretIndex;
                  }
                  caretResetFrame = frameCounter;
                }
                if(kb.justPressed(ScanCode.Home)) {
                  focusedInput.caretIndex = 0;
                  if(!kb.shift) focusedInput.selectionStart = 0;
                  caretResetFrame = frameCounter;
                }
                if(kb.justPressed(ScanCode.End)) {
                  focusedInput.caretIndex = focusedInput.value.length;
                  if(!kb.shift) focusedInput.selectionStart = focusedInput.value.length;
                  caretResetFrame = frameCounter;
                }

                // Deletion & SDL3 text insertion
                if(!focusedInput.readOnly) {
                  if(kb.justPressed(ScanCode.Backspace)) {
                    const res = deleteBackwardAtCaret(
                      focusedInput.value,
                      focusedInput.caretIndex,
                      focusedInput.selectionStart
                    );
                    focusedInput.value = res.value;
                    focusedInput.caretIndex = res.caretIndex;
                    focusedInput.selectionStart = res.selectionStart;
                    if(res.changed) onTextChange.send({ entity: focusedEntity, value: res.value });
                    caretResetFrame = frameCounter;
                  }
                  if(kb.justPressed(ScanCode.Delete)) {
                    const res = deleteForwardAtCaret(
                      focusedInput.value,
                      focusedInput.caretIndex,
                      focusedInput.selectionStart
                    );
                    focusedInput.value = res.value;
                    focusedInput.caretIndex = res.caretIndex;
                    focusedInput.selectionStart = res.selectionStart;
                    if(res.changed) onTextChange.send({ entity: focusedEntity, value: res.value });
                    caretResetFrame = frameCounter;
                  }
                  if(txt.text.length > 0 && !accel) {
                    const res = insertTextAtCaret(
                      focusedInput.value,
                      focusedInput.caretIndex,
                      focusedInput.selectionStart,
                      txt.text,
                      focusedInput.maxLength
                    );
                    focusedInput.value = res.value;
                    focusedInput.caretIndex = res.caretIndex;
                    focusedInput.selectionStart = res.selectionStart;
                    if(res.changed) onTextChange.send({ entity: focusedEntity, value: res.value });
                    caretResetFrame = frameCounter;
                  }
                }

                if(kb.justPressed(ScanCode.Enter) || kb.justPressed(ScanCode.NumpadEnter)) {
                  onTextSubmit.send({ entity: focusedEntity, value: focusedInput.value });
                }
              } else {
                // Non-text-input focused widgets
                const focusedSlider = game.world.get(focusedEntity, UiSlider);
                if(focusedSlider && !focusedSlider.disabled) {
                  const deltaStep = focusedSlider.step > 0
                    ? focusedSlider.step
                    : (focusedSlider.max - focusedSlider.min) * 0.05;
                  let nextVal = focusedSlider.value;
                  if(kb.justPressed(ScanCode.ArrowLeft) || kb.justPressed(ScanCode.ArrowDown)) {
                    nextVal = snapSliderValue(
                      focusedSlider.value - deltaStep,
                      focusedSlider.min,
                      focusedSlider.max,
                      focusedSlider.step
                    );
                  } else if(kb.justPressed(ScanCode.ArrowRight) || kb.justPressed(ScanCode.ArrowUp)) {
                    nextVal = snapSliderValue(
                      focusedSlider.value + deltaStep,
                      focusedSlider.min,
                      focusedSlider.max,
                      focusedSlider.step
                    );
                  } else if(kb.justPressed(ScanCode.Home)) {
                    nextVal = focusedSlider.min;
                  } else if(kb.justPressed(ScanCode.End)) {
                    nextVal = focusedSlider.max;
                  }
                  if(nextVal !== focusedSlider.value) {
                    focusedSlider.value = nextVal;
                    onValueChange.send({ entity: focusedEntity, value: nextVal });
                  }
                }

                if(kb.justPressed(ScanCode.Enter) || kb.justPressed(ScanCode.Space)) {
                  onClick.send({
                    entity: focusedEntity,
                    x: snap.x + snap.width * 0.5,
                    y: snap.y + snap.height * 0.5
                  });
                  triggerWidgetClick(focusedEntity);
                }
              }
            }
          }

          // Keep query references live for ECS scheduler tracking
          void textInputs.count();
          void sliders.count();
          void checkboxes.count();
          void toggles.count();

          // Sync Interaction component states via live query iteration
          for(const { $entity: entity, inter } of interactables) {
            const snap = byEntity.get(entity);
            const disabled = snap ? snap.disabled : inter.disabled;
            const nextFocused = !disabled && focusState.focused === entity;
            const isActiveSlider = activeSliderDrag === entity;
            const nextState: UiInteractionState = disabled
              ? "none"
              : (isActiveSlider || (focusState.pressed === entity && hit === entity))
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
          theme: UiTheme,
          nodes: query({ node: UiNode, layout: mut(ComputedLayout) })
        },
        ({ platform, backend, focusState, defaultFontState, theme, nodes }) => {
          frameCounter++;
          const nativeFont = getNativeHostGlobal()?.font;
          if(nativeFont && fontUploads && nativeFont.isAvailable()) {
            fontUploads.sync(nativeFont);
          }

          const entities: Entity[] = [];
          for(const { $entity: entity } of nodes) {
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
            return resolveFontIdHelper(nativeFont, fontHandle, defaultFontHandle);
          }

          function measureText(
            text: string,
            fontSize: number,
            wrap: boolean,
            maxWidth: number | undefined,
            fontHandle: Handle<FontData>,
            fontStyle: UiFontStyle
          ): { width: number, height: number } {
            return measureTextHelper(
              nativeFont, dpiScale, defaultFontHandle,
              text, fontSize, wrap, maxWidth, fontHandle, fontStyle
            );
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

            const scrollCols = arch.columns.get(UiScroll.id);
            const curScrollX = scrollCols ? (scrollCols.scrollX as Float32Array)[row]! : 0;
            const curScrollY = scrollCols ? (scrollCols.scrollY as Float32Array)[row]! : 0;
            const curScrollAxis: UiScrollAxis | null = scrollCols ? (scrollCols.axis as UiScrollAxis[])[row]! : null;

            let entry = entityCache.get(entity);
            if(!entry) {
              entry = {
                parent,
                nodeTick,
                textTick: -2,
                hasText,
                scrollX: curScrollX,
                scrollY: curScrollY,
                scrollAxis: curScrollAxis,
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
                ringW: 0,
                ringOff: 0,
                ringR: 0,
                ringG: 0,
                ringB: 0,
                ringA: 0,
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
                textOffsetX: 0,
                widgetSig: "",
                scrollbarSig: "",
                bgVerts: null,
                imgVerts: null,
                widgetVerts: null,
                overlaySolidVerts: null,
                textVerts: null,
                scrollbarVerts: null
              };
              entityCache.set(entity, entry);
              layoutDirty = true;
            } else {
              if(
                entry.parent !== parent ||
                entry.nodeTick !== nodeTick ||
                entry.hasText !== hasText ||
                entry.scrollX !== curScrollX ||
                entry.scrollY !== curScrollY ||
                entry.scrollAxis !== curScrollAxis
              ) {
                entry.parent = parent;
                entry.nodeTick = nodeTick;
                entry.hasText = hasText;
                entry.scrollX = curScrollX;
                entry.scrollY = curScrollY;
                entry.scrollAxis = curScrollAxis;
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

            // Sync clamped scrollX/scrollY back into cache so next frame doesn't think scroll changed
            for(let i = 0; i < entities.length; i++) {
              const e = entities[i]!;
              const ent = entityCache.get(e);
              if(!ent || !game.world._locateEntity(e, scratchLoc) || !scratchLoc.arch) continue;
              const sc = scratchLoc.arch.columns.get(UiScroll.id);
              if(sc) {
                ent.scrollX = (sc.scrollX as Float32Array)[scratchLoc.row]!;
                ent.scrollY = (sc.scrollY as Float32Array)[scratchLoc.row]!;
              }
            }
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
                entry.widgetVerts = null;
                entry.overlaySolidVerts = null;
                entry.textVerts = null;
                entry.scrollbarVerts = null;
                batchesDirty = true;
              }
              continue;
            }

            const nodeClip: UiClipRect = { x: clipX, y: clipY, width: clipW, height: clipH };
            const nodeCols = arch.columns.get(UiNode.id);
            let padL = 0, padT = 0, padR = 0, padB = 0;
            let selfClip = false;
            if(nodeCols) {
              const pad = (nodeCols.padding as UiEdges[])[row]!;
              padL = pad.left;
              padT = pad.top;
              padR = pad.right;
              padB = pad.bottom;
              selfClip = (nodeCols.overflow as UiOverflow[])[row]! === "clip";
            }
            const innerX = lx + padL;
            const innerY = ly + padT;
            const innerW = Math.max(0, lw - padL - padR);
            const innerH = Math.max(0, lh - padT - padB);

            // Read Interaction & UiInteractiveStyle
            const interCols = arch.columns.get(Interaction.id);
            const interState: UiInteractionState = interCols
              ? (interCols.state as UiInteractionState[])[row]!
              : "none";
            const focused = interCols ? (interCols.focused as Uint8Array)[row]! !== 0 : false;
            const interDisabled = interCols ? (interCols.disabled as Uint8Array)[row]! !== 0 : false;
            const disabled = isEntityDisabled(game.world, entity, interDisabled);
            const styleCols = arch.columns.get(UiInteractiveStyle.id);

            // Read BackgroundColor (with state overrides)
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
            if(styleCols) {
              [bgR, bgG, bgB, bgA] = resolveStateColor(
                bgR, bgG, bgB, bgA,
                disabled, interState, focused,
                (styleCols.disabledBackground as Array<Color | null>)[row]!,
                (styleCols.pressedBackground as Array<Color | null>)[row]!,
                (styleCols.hoverBackground as Array<Color | null>)[row]!,
                (styleCols.focusedBackground as Array<Color | null>)[row]!
              );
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

            // Read Widgets (UiProgressBar, UiSlider, UiCheckbox, UiToggle, UiTextInput selection & caret)
            const progressCols = arch.columns.get(UiProgressBar.id);
            const sliderCols = arch.columns.get(UiSlider.id);
            const checkboxCols = arch.columns.get(UiCheckbox.id);
            const toggleCols = arch.columns.get(UiToggle.id);
            const inputCols = arch.columns.get(UiTextInput.id);

            let textOffsetX = 0;
            if(checkboxCols) {
              textOffsetX = (checkboxCols.boxSize as Float32Array)[row]! + 8;
            } else if(toggleCols) {
              textOffsetX = (toggleCols.trackWidth as Float32Array)[row]! + 8;
            }

            // Compute widget signature to skip rebuilding unchanged widget quads
            let widgetSig = "";
            const caretVisible = focused && ((Math.floor((frameCounter - caretResetFrame) / 30) & 1) === 0);
            if(progressCols) {
              const pv = (progressCols.value as Float32Array)[row]!;
              const pmin = (progressCols.min as Float32Array)[row]!;
              const pmax = (progressCols.max as Float32Array)[row]!;
              const pdir = (progressCols.direction as UiProgressDirection[])[row]!;
              const tc = progressCols.trackColor as Float32Array;
              const fc = progressCols.fillColor as Float32Array;
              const o = row * 4;
              widgetSig += `P:${pv},${pmin},${pmax},${pdir},${tc[o]},${tc[o + 1]},${tc[o + 2]},${tc[o + 3]},${fc[o]},${fc[o + 1]},${fc[o + 2]},${fc[o + 3]};`;
            }
            if(sliderCols) {
              const sv = (sliderCols.value as Float32Array)[row]!;
              const smin = (sliderCols.min as Float32Array)[row]!;
              const smax = (sliderCols.max as Float32Array)[row]!;
              const sor = (sliderCols.orientation as UiSliderOrientation[])[row]!;
              const sth = (sliderCols.trackThickness as Float32Array)[row]!;
              const stb = (sliderCols.thumbSize as Float32Array)[row]!;
              widgetSig += `S:${sv},${smin},${smax},${sor},${sth},${stb},${interState},${disabled};`;
            }
            if(checkboxCols) {
              const ck = (checkboxCols.checked as Uint8Array)[row]!;
              const bs = (checkboxCols.boxSize as Float32Array)[row]!;
              const bw = (checkboxCols.borderWidth as Float32Array)[row]!;
              widgetSig += `C:${ck},${bs},${bw},${disabled};`;
            }
            if(toggleCols) {
              const tk = (toggleCols.checked as Uint8Array)[row]!;
              const tw = (toggleCols.trackWidth as Float32Array)[row]!;
              const th = (toggleCols.trackHeight as Float32Array)[row]!;
              widgetSig += `T:${tk},${tw},${th},${disabled};`;
            }
            if(inputCols) {
              const val = (inputCols.value as string[])[row]!;
              const ci = (inputCols.caretIndex as Int32Array)[row]!;
              const ss = (inputCols.selectionStart as Int32Array)[row]!;
              const pw = (inputCols.password as Uint8Array)[row]!;
              const fs = (inputCols.fontSize as Float32Array)[row]!;
              widgetSig += `I:${val.length},${ci},${ss},${pw},${fs},${focused ? 1 : 0},${caretVisible ? 1 : 0};`;
            }

            if(layoutChanged || widgetSig !== entry.widgetSig || padL !== entry.padL || padT !== entry.padT || padR !== entry.padR || padB !== entry.padB) {
              entry.widgetSig = widgetSig;
              if(widgetSig.length > 0) {
                const v: number[] = [];
                const widgetClip = selfClip ? intersectUiClip(nodeClip, lx, ly, lw, lh) : nodeClip;
                if(progressCols) {
                  const o = row * 4;
                  const tc = progressCols.trackColor as Float32Array;
                  const fc = progressCols.fillColor as Float32Array;
                  emitProgressBarQuads(
                    v, innerX, innerY, innerW, innerH,
                    (progressCols.value as Float32Array)[row]!,
                    (progressCols.min as Float32Array)[row]!,
                    (progressCols.max as Float32Array)[row]!,
                    (progressCols.direction as UiProgressDirection[])[row]!,
                    tc[o]!, tc[o + 1]!, tc[o + 2]!, tc[o + 3]!,
                    fc[o]!, fc[o + 1]!, fc[o + 2]!, fc[o + 3]!,
                    widgetClip
                  );
                }
                if(sliderCols) {
                  const o = row * 4;
                  const tc = sliderCols.trackColor as Float32Array;
                  const fc = sliderCols.fillColor as Float32Array;
                  const thc = interState === "pressed"
                    ? (sliderCols.thumbPressedColor as Float32Array)
                    : interState === "hovered"
                      ? (sliderCols.thumbHoverColor as Float32Array)
                      : (sliderCols.thumbColor as Float32Array);
                  const alphaMul = disabled ? 0.45 : 1;
                  emitSliderQuads(
                    v, innerX, innerY, innerW, innerH,
                    (sliderCols.value as Float32Array)[row]!,
                    (sliderCols.min as Float32Array)[row]!,
                    (sliderCols.max as Float32Array)[row]!,
                    (sliderCols.orientation as UiSliderOrientation[])[row]!,
                    (sliderCols.trackThickness as Float32Array)[row]!,
                    (sliderCols.thumbSize as Float32Array)[row]!,
                    tc[o]!, tc[o + 1]!, tc[o + 2]!, tc[o + 3]! * alphaMul,
                    fc[o]!, fc[o + 1]!, fc[o + 2]!, fc[o + 3]! * alphaMul,
                    thc[o]!, thc[o + 1]!, thc[o + 2]!, thc[o + 3]! * alphaMul,
                    widgetClip
                  );
                }
                if(checkboxCols) {
                  const o = row * 4;
                  const bc = checkboxCols.boxColor as Float32Array;
                  const cc = checkboxCols.checkedColor as Float32Array;
                  const mc = checkboxCols.checkColor as Float32Array;
                  const bdc = checkboxCols.borderColor as Float32Array;
                  const alphaMul = disabled ? 0.45 : 1;
                  emitCheckboxQuads(
                    v, innerX, innerY, innerH,
                    (checkboxCols.boxSize as Float32Array)[row]!,
                    (checkboxCols.checked as Uint8Array)[row]! !== 0,
                    bc[o]!, bc[o + 1]!, bc[o + 2]!, bc[o + 3]! * alphaMul,
                    cc[o]!, cc[o + 1]!, cc[o + 2]!, cc[o + 3]! * alphaMul,
                    mc[o]!, mc[o + 1]!, mc[o + 2]!, mc[o + 3]! * alphaMul,
                    (checkboxCols.borderWidth as Float32Array)[row]!,
                    bdc[o]!, bdc[o + 1]!, bdc[o + 2]!, bdc[o + 3]! * alphaMul,
                    widgetClip
                  );
                }
                if(toggleCols) {
                  const o = row * 4;
                  const ofc = toggleCols.offColor as Float32Array;
                  const onc = toggleCols.onColor as Float32Array;
                  const kc = toggleCols.knobColor as Float32Array;
                  const alphaMul = disabled ? 0.45 : 1;
                  emitToggleQuads(
                    v, innerX, innerY, innerH,
                    (toggleCols.trackWidth as Float32Array)[row]!,
                    (toggleCols.trackHeight as Float32Array)[row]!,
                    (toggleCols.checked as Uint8Array)[row]! !== 0,
                    ofc[o]!, ofc[o + 1]!, ofc[o + 2]!, ofc[o + 3]! * alphaMul,
                    onc[o]!, onc[o + 1]!, onc[o + 2]!, onc[o + 3]! * alphaMul,
                    kc[o]!, kc[o + 1]!, kc[o + 2]!, kc[o + 3]! * alphaMul,
                    widgetClip
                  );
                }
                if(inputCols && focused) {
                  const val = (inputCols.value as string[])[row]!;
                  const pw = (inputCols.password as Uint8Array)[row]! !== 0;
                  const display = pw ? "*".repeat(val.length) : val;
                  const iFont = (inputCols.font as Float64Array)[row]! as Handle<FontData>;
                  const iFontSize = (inputCols.fontSize as Float32Array)[row]!;
                  const ci = clampCaret((inputCols.caretIndex as Int32Array)[row]!, display.length);
                  const ss = clampCaret((inputCols.selectionStart as Int32Array)[row]!, display.length);
                  const caretH = Math.min(innerH, Math.ceil(iFontSize * 1.15));
                  const caretY = innerY + Math.max(0, (innerH - caretH) * 0.5);
                  const o = row * 4;
                  if(ci !== ss) {
                    const [s0, s1] = getSelectionRange(ci, ss, display.length);
                    const x0 = s0 > 0 ? measureText(display.slice(0, s0), iFontSize, false, undefined, iFont, "normal").width : 0;
                    const x1 = s1 > 0 ? measureText(display.slice(0, s1), iFontSize, false, undefined, iFont, "normal").width : 0;
                    const selC = inputCols.selectionColor as Float32Array;
                    pushUiQuadRGBA(
                      v, innerX + x0, caretY, Math.max(1, x1 - x0), caretH,
                      0, 0, 1, 1,
                      selC[o]!, selC[o + 1]!, selC[o + 2]!, selC[o + 3]!,
                      widgetClip
                    );
                  }
                  if(caretVisible) {
                    const cx = ci > 0 ? measureText(display.slice(0, ci), iFontSize, false, undefined, iFont, "normal").width : 0;
                    const carC = inputCols.caretColor as Float32Array;
                    pushUiQuadRGBA(
                      v, innerX + cx, caretY, 2, caretH,
                      0, 0, 1, 1,
                      carC[o]!, carC[o + 1]!, carC[o + 2]!, carC[o + 3]!,
                      widgetClip
                    );
                  }
                }
                entry.widgetVerts = v.length > 0 ? v : null;
              } else {
                entry.widgetVerts = null;
              }
              batchesDirty = true;
            }

            // Read Border + customizable Focus Ring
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
            if(styleCols) {
              [borderR, borderG, borderB, borderA] = resolveStateColor(
                borderR, borderG, borderB, borderA,
                disabled, interState, focused,
                (styleCols.disabledBorderColor as Array<Color | null>)[row]!,
                (styleCols.pressedBorderColor as Array<Color | null>)[row]!,
                (styleCols.hoverBorderColor as Array<Color | null>)[row]!,
                (styleCols.focusedBorderColor as Array<Color | null>)[row]!
              );
            }

            const styleRingW = styleCols ? (styleCols.focusRingWidth as Float32Array)[row]! : -1;
            const ringW = styleRingW >= 0 ? styleRingW : theme.focusRingWidth;
            const ringOff = styleCols ? (styleCols.focusRingOffset as Float32Array)[row]! : theme.focusRingOffset;
            const ringColor = (styleCols ? (styleCols.focusRingColor as Array<Color | null>)[row]! : null) ?? theme.focusRingColor;
            const ringR = ringColor.r, ringG = ringColor.g, ringB = ringColor.b, ringA = ringColor.a;

            const overlayChanged = layoutChanged ||
              borderW !== entry.borderW || borderR !== entry.borderR || borderG !== entry.borderG ||
              borderB !== entry.borderB || borderA !== entry.borderA ||
              focused !== entry.focused || ringW !== entry.ringW || ringOff !== entry.ringOff ||
              ringR !== entry.ringR || ringG !== entry.ringG || ringB !== entry.ringB || ringA !== entry.ringA;
            if(overlayChanged) {
              entry.borderW = borderW;
              entry.borderR = borderR;
              entry.borderG = borderG;
              entry.borderB = borderB;
              entry.borderA = borderA;
              entry.focused = focused;
              entry.ringW = ringW;
              entry.ringOff = ringOff;
              entry.ringR = ringR;
              entry.ringG = ringG;
              entry.ringB = ringB;
              entry.ringA = ringA;
              const drawFocusRing = focused && ringW > 0 && ringA > 0;
              if((borderW > 0 && borderA > 0) || drawFocusRing) {
                const v: number[] = [];
                if(borderW > 0 && borderA > 0) {
                  const bw = borderW;
                  pushUiQuadRGBA(v, lx, ly, lw, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                  pushUiQuadRGBA(v, lx, ly + lh - bw, lw, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                  pushUiQuadRGBA(v, lx, ly + bw, bw, Math.max(0, lh - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                  pushUiQuadRGBA(v, lx + lw - bw, ly + bw, bw, Math.max(0, lh - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA, nodeClip);
                }
                if(drawFocusRing) {
                  const fw = ringW;
                  const rx = lx - ringOff;
                  const ry = ly - ringOff;
                  const rw = lw + ringOff * 2;
                  const rh = lh + ringOff * 2;
                  pushUiQuadRGBA(v, rx - fw, ry - fw, rw + fw * 2, fw, 0, 0, 1, 1, ringR, ringG, ringB, ringA, nodeClip);
                  pushUiQuadRGBA(v, rx - fw, ry + rh, rw + fw * 2, fw, 0, 0, 1, 1, ringR, ringG, ringB, ringA, nodeClip);
                  pushUiQuadRGBA(v, rx - fw, ry, fw, rh, 0, 0, 1, 1, ringR, ringG, ringB, ringA, nodeClip);
                  pushUiQuadRGBA(v, rx + rw, ry, fw, rh, 0, 0, 1, 1, ringR, ringG, ringB, ringA, nodeClip);
                }
                entry.overlaySolidVerts = v.length > 0 ? v : null;
              } else {
                entry.overlaySolidVerts = null;
              }
              batchesDirty = true;
            }

            // Read UiText OR UiTextInput display text
            const textCols = arch.columns.get(UiText.id);
            let txt = "";
            let fontHandle = 0;
            let resolvedFontId = 0;
            let fontSize = 0;
            let fontStyle: UiFontStyle = "normal";
            let textAlign: UiTextAlign = "left";
            let verticalAlign: UiVerticalAlign = "center";
            let textWrap = false;
            let textR = 0, textG = 0, textB = 0, textA = 0;
            if(inputCols) {
              const rawVal = (inputCols.value as string[])[row]!;
              const ph = (inputCols.placeholder as string[])[row]!;
              const pw = (inputCols.password as Uint8Array)[row]! !== 0;
              const showingPlaceholder = rawVal.length === 0;
              txt = showingPlaceholder ? ph : (pw ? "*".repeat(rawVal.length) : rawVal);
              fontHandle = (inputCols.font as Float64Array)[row]!;
              resolvedFontId = resolveFontId(fontHandle);
              fontSize = (inputCols.fontSize as Float32Array)[row]!;
              const cBuf = (showingPlaceholder ? inputCols.placeholderColor : inputCols.color) as Float32Array;
              const off = row * 4;
              textR = cBuf[off]!;
              textG = cBuf[off + 1]!;
              textB = cBuf[off + 2]!;
              textA = cBuf[off + 3]! * (disabled ? 0.5 : 1);
              selfClip = true;
            } else if(textCols) {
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
              if(styleCols) {
                [textR, textG, textB, textA] = resolveStateColor(
                  textR, textG, textB, textA,
                  disabled, interState, focused,
                  (styleCols.disabledTextColor as Array<Color | null>)[row]!,
                  (styleCols.pressedTextColor as Array<Color | null>)[row]!,
                  (styleCols.hoverTextColor as Array<Color | null>)[row]!,
                  (styleCols.focusedTextColor as Array<Color | null>)[row]!
                );
              }
            }
            const textChanged = layoutChanged || envChanged ||
              txt !== entry.text || fontHandle !== entry.fontHandle || resolvedFontId !== entry.resolvedFontId ||
              fontSize !== entry.fontSize || fontStyle !== entry.fontStyle ||
              textAlign !== entry.textAlign || verticalAlign !== entry.verticalAlign ||
              textWrap !== entry.textWrap || selfClip !== entry.selfClip ||
              textR !== entry.textR || textG !== entry.textG || textB !== entry.textB || textA !== entry.textA ||
              padL !== entry.padL || padT !== entry.padT || padR !== entry.padR || padB !== entry.padB ||
              textOffsetX !== entry.textOffsetX;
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
              entry.textOffsetX = textOffsetX;
              if(txt.length > 0 && textA > 0) {
                const v: number[] = [];
                const textClip = selfClip ? intersectUiClip(nodeClip, lx, ly, lw, lh) : nodeClip;
                const tInnerX = innerX + textOffsetX;
                const tInnerW = Math.max(0, innerW - textOffsetX);
                if(resolvedFontId !== 0 && nativeFont) {
                  const wrapW = textWrap ? Math.max(1, Math.floor(tInnerW)) : 0;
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
                    let qx = tInnerX;
                    if(textAlign === "center") qx = tInnerX + (tInnerW - cached.logicalWidth) * 0.5;
                    else if(textAlign === "right") qx = tInnerX + (tInnerW - cached.logicalWidth);
                    let qy = innerY;
                    if(verticalAlign === "center") qy = innerY + Math.max(0, (innerH - cached.logicalHeight) * 0.5);
                    else if(verticalAlign === "bottom") qy = innerY + Math.max(0, innerH - cached.logicalHeight);
                    pushUiQuadRGBA(
                      v, qx, qy, cached.logicalWidth, cached.logicalHeight,
                      0, 0, 1, 1, textR, textG, textB, textA, textClip
                    );
                    entry.textTexId = cached.texId;
                  } else {
                    entry.textTexId = BUILTIN_FONT_TEX_ID;
                  }
                } else {
                  emitUiTextQuadsRGBA(
                    v, txt, tInnerX, innerY, tInnerW, innerH,
                    fontSize, textAlign, textR, textG, textB, textA,
                    textWrap, textClip, verticalAlign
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

            // Read UiScroll scrollbar overlay quads (emitted after container's subtree)
            const scrollCols = arch.columns.get(UiScroll.id);
            let scrollbarSig = "";
            if(scrollCols && (scrollCols.showScrollbar as Uint8Array)[row]! !== 0) {
              const sAxis = (scrollCols.axis as UiScrollAxis[])[row]!;
              const sx = (scrollCols.scrollX as Float32Array)[row]!;
              const sy = (scrollCols.scrollY as Float32Array)[row]!;
              const msx = (scrollCols.maxScrollX as Float32Array)[row]!;
              const msy = (scrollCols.maxScrollY as Float32Array)[row]!;
              const cw = (scrollCols.contentWidth as Float32Array)[row]!;
              const ch = (scrollCols.contentHeight as Float32Array)[row]!;
              const sbW = (scrollCols.scrollbarWidth as Float32Array)[row]!;
              const dragging = activeScrollbarDrag?.entity === entity ? 1 : 0;
              if(msx > 0.5 || msy > 0.5) {
                scrollbarSig = `${sAxis},${sx},${sy},${msx},${msy},${cw},${ch},${sbW},${dragging}`;
              }
            }
            if(layoutChanged || scrollbarSig !== entry.scrollbarSig) {
              entry.scrollbarSig = scrollbarSig;
              if(scrollbarSig.length > 0 && scrollCols) {
                const v: number[] = [];
                const o = row * 4;
                const trk = scrollCols.scrollbarTrackColor as Float32Array;
                const thm = (activeScrollbarDrag?.entity === entity
                  ? scrollCols.scrollbarThumbHoverColor
                  : scrollCols.scrollbarThumbColor) as Float32Array;
                emitScrollbarQuads(
                  v, lx, ly, lw, lh,
                  (scrollCols.axis as UiScrollAxis[])[row]!,
                  (scrollCols.scrollbarWidth as Float32Array)[row]!,
                  (scrollCols.scrollX as Float32Array)[row]!,
                  (scrollCols.scrollY as Float32Array)[row]!,
                  (scrollCols.maxScrollX as Float32Array)[row]!,
                  (scrollCols.maxScrollY as Float32Array)[row]!,
                  (scrollCols.contentWidth as Float32Array)[row]!,
                  (scrollCols.contentHeight as Float32Array)[row]!,
                  trk[o]!, trk[o + 1]!, trk[o + 2]!, trk[o + 3]!,
                  thm[o]!, thm[o + 1]!, thm[o + 2]!, thm[o + 3]!,
                  intersectUiClip(nodeClip, lx, ly, lw, lh)
                );
                entry.scrollbarVerts = v.length > 0 ? v : null;
              } else {
                entry.scrollbarVerts = null;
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

            function isDescendantOf(entity: Entity, ancestor: Entity): boolean {
              let cur: Entity | -1 = entity;
              let guard = 0;
              while(cur !== -1 && guard < 64) {
                const e = entityCache.get(cur);
                if(!e) return false;
                if(e.parent === ancestor) return true;
                cur = e.parent;
                guard++;
              }
              return false;
            }

            const pendingScrollbars: PendingScrollbar[] = [];

            for(let i = 0; i < paintOrder.length; i++) {
              const entity = paintOrder[i]!;
              while(
                pendingScrollbars.length > 0 &&
                !isDescendantOf(entity, pendingScrollbars[pendingScrollbars.length - 1]!.entity)
              ) {
                const doneBar = pendingScrollbars.pop()!;
                appendVerts(0, doneBar.verts);
              }
              const entry = entityCache.get(entity);
              if(!entry || !entry.visible || entry.lw <= 0 || entry.lh <= 0 || entry.clipW <= 0 || entry.clipH <= 0) {
                continue;
              }
              appendVerts(0, entry.bgVerts);
              appendVerts(entry.imgTex, entry.imgVerts);
              appendVerts(0, entry.widgetVerts);
              appendVerts(0, entry.overlaySolidVerts);
              appendVerts(entry.textTexId, entry.textVerts);
              if(entry.scrollbarVerts) {
                pendingScrollbars.push({ entity, verts: entry.scrollbarVerts });
              }
            }

            while(pendingScrollbars.length > 0) {
              const doneBar = pendingScrollbars.pop()!;
              appendVerts(0, doneBar.verts);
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
