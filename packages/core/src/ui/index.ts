import { emit, Feature, PostUpdate, PreUpdate, system, type Game } from "../app/index.ts";
import { defineResource, mut, query, type Entity, type Handle, type World } from "../ecs/index.ts";
import { InputFeature, Keyboard, Mouse, MouseButton, ScanCode } from "../input/index.ts";
import { PlatformResource } from "../platform/index.ts";
import {
  RenderBackendResource,
  RenderFeature,
  UiOverlaySourceResource,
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
  type UiTextAlign
} from "./components.ts";
import {
  BUILTIN_FONT_TEX_ID,
  emitUiTextQuadsRGBA,
  getBuiltinFontAtlas,
  measureUiText,
  pushUiQuadRGBA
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
export { BUILTIN_FONT_TEX_ID, getBuiltinFontAtlas, measureUiText } from "./font.ts";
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
  fontSize: number,
  textAlign: UiTextAlign,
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

    const batchBuffer = new UiBatchBuffer();
    game.insertResource(UiOverlaySourceResource, batchBuffer);

    let fontUploaded = false;

    // Layout and geometry cache state (per-game closure)
    type EcsArchetype = ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A : never;
    const scratchLoc: { arch: EcsArchetype | undefined, row: number } = { arch: undefined, row: -1 };
    const entityCache = new Map<Entity, CachedUiEntity>();
    let cachedEntities: Entity[] = [];
    let cachedPaintOrder: Entity[] = [];
    let cachedBatches: UiQuadBatch[] = [];
    let lastVw = -1;
    let lastVh = -1;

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

          // Gather interactable entities in paint order (copy layout snapshot; query cursors are reused across iterations)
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
          const byEntity = new Map<Entity, LayoutSnap>();
          for(const [entity, { inter, layout }] of interactables) {
            byEntity.set(entity, {
              x: layout.x,
              y: layout.y,
              width: layout.width,
              height: layout.height,
              clipX: layout.clipX,
              clipY: layout.clipY,
              clipWidth: layout.clipWidth,
              clipHeight: layout.clipHeight,
              visible: layout.visible,
              focusable: inter.focusable
            });
          }

          const ordered: Entity[] = [];
          for(let i = 0; i < focusState.paintOrder.length; i++) {
            const e = focusState.paintOrder[i]!;
            if(byEntity.has(e)) ordered.push(e);
          }
          for(const e of byEntity.keys()) {
            if(!ordered.includes(e)) ordered.push(e);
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
          const focusables: Entity[] = [];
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
            if(snap && snap.visible) {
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
          nodes: query({ node: UiNode, layout: mut(ComputedLayout) })
        },
        ({ platform, backend, focusState, nodes }) => {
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

          // Determine if layout inputs changed since last frame
          let layoutDirty = vw !== lastVw || vh !== lastVh || entities.length !== cachedEntities.length;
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
                fontSize: 0,
                textAlign: "left",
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

            if(hasText && entry.textTick !== textTick) {
              entry.textTick = textTick;
              const textCols = arch.columns.get(UiText.id)!;
              const txt = (textCols.text as string[])[row]!;
              const fontSize = (textCols.fontSize as Float32Array)[row]!;
              if(txt !== entry.text || fontSize !== entry.fontSize || entry.measuredW < 0) {
                const m = txt.length > 0 ? measureUiText(txt, fontSize) : { width: 0, height: 0 };
                if(m.width !== entry.measuredW || m.height !== entry.measuredH) {
                  entry.measuredW = m.width;
                  entry.measuredH = m.height;
                  layoutDirty = true;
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
            cachedPaintOrder = computeUiTreeLayout(game.world, entities, vw, vh);
            cachedEntities = entities;
            lastVw = vw;
            lastVh = vh;
          }

          focusState.paintOrder = cachedPaintOrder;

          if(!fontUploaded) {
            backend.uploadTexture(BUILTIN_FONT_TEX_ID as Handle<TextureData>, getBuiltinFontAtlas());
            fontUploaded = true;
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

            const layoutChanged = visible !== entry.visible ||
              lx !== entry.lx || ly !== entry.ly || lw !== entry.lw || lh !== entry.lh;

            if(!visible || lw <= 0 || lh <= 0) {
              if(layoutChanged) {
                entry.visible = visible;
                entry.lx = lx;
                entry.ly = ly;
                entry.lw = lw;
                entry.lh = lh;
                entry.bgVerts = null;
                entry.imgVerts = null;
                entry.overlaySolidVerts = null;
                entry.textVerts = null;
                batchesDirty = true;
              }
              continue;
            }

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
                pushUiQuadRGBA(v, lx, ly, lw, lh, 0, 0, 1, 1, bgR, bgG, bgB, bgA);
                entry.bgVerts = v;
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
                pushUiQuadRGBA(v, lx, ly, lw, lh, 0, 0, 1, 1, imgR, imgG, imgB, imgA);
                entry.imgVerts = v;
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
                  pushUiQuadRGBA(v, lx, ly, lw, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA);
                  pushUiQuadRGBA(v, lx, ly + lh - bw, lw, bw, 0, 0, 1, 1, borderR, borderG, borderB, borderA);
                  pushUiQuadRGBA(v, lx, ly + bw, bw, Math.max(0, lh - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA);
                  pushUiQuadRGBA(v, lx + lw - bw, ly + bw, bw, Math.max(0, lh - bw * 2), 0, 0, 1, 1, borderR, borderG, borderB, borderA);
                }
                if(focused) {
                  const fw = 2;
                  pushUiQuadRGBA(v, lx - fw, ly - fw, lw + fw * 2, fw, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A);
                  pushUiQuadRGBA(v, lx - fw, ly + lh, lw + fw * 2, fw, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A);
                  pushUiQuadRGBA(v, lx - fw, ly, fw, lh, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A);
                  pushUiQuadRGBA(v, lx + lw, ly, fw, lh, 0, 0, 1, 1, FOCUS_R, FOCUS_G, FOCUS_B, FOCUS_A);
                }
                entry.overlaySolidVerts = v;
              } else {
                entry.overlaySolidVerts = null;
              }
              batchesDirty = true;
            }

            // Read UiText + UiNode padding
            const textCols = arch.columns.get(UiText.id);
            let txt = "";
            let fontSize = 0;
            let textAlign: UiTextAlign = "left";
            let textR = 0, textG = 0, textB = 0, textA = 0;
            let padL = 0, padT = 0, padR = 0, padB = 0;
            if(textCols) {
              txt = (textCols.text as string[])[row]!;
              fontSize = (textCols.fontSize as Float32Array)[row]!;
              textAlign = (textCols.align as UiTextAlign[])[row]!;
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
              }
            }
            const textChanged = layoutChanged ||
              txt !== entry.text || fontSize !== entry.fontSize || textAlign !== entry.textAlign ||
              textR !== entry.textR || textG !== entry.textG || textB !== entry.textB || textA !== entry.textA ||
              padL !== entry.padL || padT !== entry.padT || padR !== entry.padR || padB !== entry.padB;
            if(textChanged) {
              entry.text = txt;
              entry.fontSize = fontSize;
              entry.textAlign = textAlign;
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
                emitUiTextQuadsRGBA(
                  v,
                  txt,
                  lx + padL,
                  ly + padT,
                  Math.max(0, lw - padL - padR),
                  Math.max(0, lh - padT - padB),
                  fontSize,
                  textAlign,
                  textR,
                  textG,
                  textB,
                  textA
                );
                entry.textVerts = v.length > 0 ? v : null;
              } else {
                entry.textVerts = null;
              }
              batchesDirty = true;
            }

            if(layoutChanged) {
              entry.visible = visible;
              entry.lx = lx;
              entry.ly = ly;
              entry.lw = lw;
              entry.lh = lh;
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
              if(!entry || !entry.visible || entry.lw <= 0 || entry.lh <= 0) continue;
              appendVerts(0, entry.bgVerts);
              appendVerts(entry.imgTex, entry.imgVerts);
              appendVerts(0, entry.overlaySolidVerts);
              appendVerts(BUILTIN_FONT_TEX_ID, entry.textVerts);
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
