import { emit, Feature, PostUpdate, PreUpdate, system, type Game } from "../app/index.ts";
import { defineResource, mut, query, type Entity, type Handle } from "../ecs/index.ts";
import { InputFeature, Keyboard, Mouse, MouseButton, ScanCode } from "../input/index.ts";
import { Color } from "../math/index.ts";
import { PlatformResource } from "../platform/index.ts";
import {
  RenderBackendResource,
  RenderFeature,
  UiOverlaySourceResource,
  type TextureData,
  type UiOverlaySource,
  type UiQuadBatch
} from "../render/index.ts";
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
  UiText
} from "./components.ts";
import { BUILTIN_FONT_TEX_ID, emitUiTextQuads, getBuiltinFontAtlas, pushUiQuad } from "./font.ts";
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
            inter.focused = focusState.focused === entity;
            if(focusState.pressed === entity && hit === entity) {
              inter.state = "pressed";
            } else if(hit === entity) {
              inter.state = "hovered";
            } else {
              inter.state = "none";
            }
          }
        }
      ).named("UiFeature::interaction")
    );

    // 2. Flexbox layout + UI render batch emission in PostUpdate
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
            focusState.paintOrder = [];
            batchBuffer.setBatches([]);
            return;
          }

          const vw = Math.max(1, platform.windowing.width);
          const vh = Math.max(1, platform.windowing.height);
          const paintOrder = computeUiTreeLayout(game.world, entities, vw, vh);
          focusState.paintOrder = paintOrder;

          if(!fontUploaded) {
            backend.uploadTexture(BUILTIN_FONT_TEX_ID as Handle<TextureData>, getBuiltinFontAtlas());
            fontUploaded = true;
          }

          const batches: UiQuadBatch[] = [];
          let currentTexId = -1;
          let currentVerts: number[] = [];

          function flushBatch(): void {
            if(currentVerts.length >= 24 && currentTexId >= 0) {
              batches.push({ textureId: currentTexId, vertices: new Float32Array(currentVerts) });
            }
            currentVerts = [];
            currentTexId = -1;
          }

          function ensureTex(texId: number): void {
            if(currentTexId !== texId) {
              flushBatch();
              currentTexId = texId;
            }
          }

          for(let i = 0; i < paintOrder.length; i++) {
            const entity = paintOrder[i]!;
            const layout = game.world.get(entity, ComputedLayout);
            if(!layout || !layout.visible || layout.width <= 0 || layout.height <= 0) continue;

            const bg = game.world.get(entity, BackgroundColor);
            if(bg && bg.color.a > 0) {
              ensureTex(0);
              pushUiQuad(currentVerts, layout.x, layout.y, layout.width, layout.height, 0, 0, 1, 1, bg.color.toColor());
            }

            const img = game.world.get(entity, UiImage);
            if(img && img.texture !== 0) {
              ensureTex(img.texture);
              pushUiQuad(currentVerts, layout.x, layout.y, layout.width, layout.height, 0, 0, 1, 1, img.color.toColor());
            }

            const border = game.world.get(entity, Border);
            if(border && border.width > 0 && border.color.a > 0) {
              ensureTex(0);
              const bw = border.width;
              const bc = border.color.toColor();
              // Top, Bottom, Left, Right border strips
              pushUiQuad(currentVerts, layout.x, layout.y, layout.width, bw, 0, 0, 1, 1, bc);
              pushUiQuad(currentVerts, layout.x, layout.y + layout.height - bw, layout.width, bw, 0, 0, 1, 1, bc);
              pushUiQuad(currentVerts, layout.x, layout.y + bw, bw, Math.max(0, layout.height - bw * 2), 0, 0, 1, 1, bc);
              pushUiQuad(currentVerts, layout.x + layout.width - bw, layout.y + bw, bw, Math.max(0, layout.height - bw * 2), 0, 0, 1, 1, bc);
            }

            // Subtle focus ring for keyboard-focused interactables
            const inter = game.world.get(entity, Interaction);
            if(inter && inter.focused) {
              ensureTex(0);
              const fc = Color.hex(0x38bdf8);
              const fw = 2;
              pushUiQuad(currentVerts, layout.x - fw, layout.y - fw, layout.width + fw * 2, fw, 0, 0, 1, 1, fc);
              pushUiQuad(currentVerts, layout.x - fw, layout.y + layout.height, layout.width + fw * 2, fw, 0, 0, 1, 1, fc);
              pushUiQuad(currentVerts, layout.x - fw, layout.y, fw, layout.height, 0, 0, 1, 1, fc);
              pushUiQuad(currentVerts, layout.x + layout.width, layout.y, fw, layout.height, 0, 0, 1, 1, fc);
            }

            const text = game.world.get(entity, UiText);
            if(text && text.text.length > 0 && text.color.a > 0) {
              const style = game.world.get(entity, UiNode);
              const padL = style ? style.padding.left : 0;
              const padT = style ? style.padding.top : 0;
              const padR = style ? style.padding.right : 0;
              const padB = style ? style.padding.bottom : 0;
              ensureTex(BUILTIN_FONT_TEX_ID);
              emitUiTextQuads(
                currentVerts,
                text.text,
                layout.x + padL,
                layout.y + padT,
                Math.max(0, layout.width - padL - padR),
                Math.max(0, layout.height - padT - padB),
                text.fontSize,
                text.align,
                text.color.toColor()
              );
            }
          }

          flushBatch();
          batchBuffer.setBatches(batches);
        }
      ).named("UiFeature::layoutAndRender")
    );
  }
}
