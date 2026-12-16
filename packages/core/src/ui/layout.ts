import type { ColumnStorage, Entity, Handle, World } from "../ecs/index.ts";
import { ChildOf } from "../transform/index.ts";

type EcsArchetype = ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A : never;
import {
  ComputedLayout,
  UiCheckbox,
  UiNode,
  UiProgressBar,
  UiScroll,
  UiSlider,
  UiText,
  UiTextInput,
  UiToggle,
  type UiAlign,
  type UiDisplay,
  type UiEdges,
  type UiFlexDirection,
  type UiJustify,
  type UiOverflow,
  type UiPositionType,
  type UiScrollAxis,
  type UiSliderOrientation,
  type UiVal
} from "./components.ts";
import { measureUiText, type FontData, type UiFontStyle, type UiTextMeasurer } from "./font.ts";

let activeTextMeasurer: UiTextMeasurer | undefined;

function resolveVal(val: UiVal, parentSize: number): number | null {
  if(val === "auto") return null;
  if(typeof val === "number") return val;
  if(typeof val === "string" && val.endsWith("%")) {
    const pct = parseFloat(val.slice(0, -1));
    if(Number.isFinite(pct)) return (pct / 100) * parentSize;
  }
  return null;
}

interface TreeNode {
  entity: Entity,
  arch: EcsArchetype,
  row: number,
  nodeCols: Record<string, ColumnStorage>,
  layoutCols: Record<string, ColumnStorage> | undefined,
  textCols: Record<string, ColumnStorage> | undefined,
  scrollCols: Record<string, ColumnStorage> | undefined,
  children: TreeNode[],
  zIndex: number,
  order: number,
  // Cached intrinsic measurement for the last (availW, availH)
  intrAvailW: number,
  intrAvailH: number,
  intrW: number,
  intrH: number
}

const scratchLoc: { arch: EcsArchetype | undefined, row: number } = { arch: undefined, row: -1 };

function measureIntrinsic(
  node: TreeNode,
  availW: number,
  availH: number,
  forcedW?: number
): { w: number, h: number } {
  if(forcedW === undefined && node.intrAvailW === availW && node.intrAvailH === availH) {
    return { w: node.intrW, h: node.intrH };
  }

  const nc = node.nodeCols;
  const r = node.row;
  const display = (nc.display as UiDisplay[])[r]!;
  if(display === "none") {
    if(forcedW === undefined) {
      node.intrAvailW = availW;
      node.intrAvailH = availH;
      node.intrW = 0;
      node.intrH = 0;
    }
    return { w: 0, h: 0 };
  }

  const padding = (nc.padding as UiEdges[])[r]!;
  const padH = padding.left + padding.right;
  const padV = padding.top + padding.bottom;

  const explicitW = forcedW ?? resolveVal((nc.width as UiVal[])[r]!, availW);
  const explicitH = resolveVal((nc.height as UiVal[])[r]!, availH);

  const childAvailW = Math.max(0, (explicitW ?? availW) - padH);
  const childAvailH = Math.max(0, (explicitH ?? availH) - padV);

  let contentW = 0;
  let contentH = 0;

  if(node.textCols) {
    const text = (node.textCols.text as string[])[r]!;
    if(text.length > 0) {
      const fontSize = (node.textCols.fontSize as Float32Array)[r]!;
      const wrap = (node.textCols.wrap as Uint8Array)[r]! !== 0;
      const fontHandle = (node.textCols.font as Float64Array)[r]! as Handle<FontData>;
      const fontStyle = (node.textCols.fontStyle as UiFontStyle[])[r]!;
      const m = activeTextMeasurer
        ? activeTextMeasurer(text, fontSize, wrap, childAvailW, fontHandle, fontStyle)
        : measureUiText(text, fontSize, wrap, childAvailW);
      if(m.width > contentW) contentW = m.width;
      if(m.height > contentH) contentH = m.height;
    }
  }

  // Intrinsic widget sizing when width/height is auto
  const inputCols = node.arch.columns.get(UiTextInput.id);
  if(inputCols) {
    const fontSize = (inputCols.fontSize as Float32Array)[r]!;
    const minInputW = 140;
    const minInputH = Math.ceil(fontSize * 1.5);
    if(minInputW > contentW) contentW = minInputW;
    if(minInputH > contentH) contentH = minInputH;
  }
  const sliderCols = node.arch.columns.get(UiSlider.id);
  if(sliderCols) {
    const orient = (sliderCols.orientation as UiSliderOrientation[])[r]!;
    const thickness = Math.max(
      (sliderCols.thumbSize as Float32Array)[r]!,
      (sliderCols.trackThickness as Float32Array)[r]!
    );
    const sw = orient === "horizontal" ? 140 : thickness;
    const sh = orient === "horizontal" ? thickness : 140;
    if(sw > contentW) contentW = sw;
    if(sh > contentH) contentH = sh;
  }
  const checkCols = node.arch.columns.get(UiCheckbox.id);
  if(checkCols) {
    const boxSize = (checkCols.boxSize as Float32Array)[r]!;
    const extraW = contentW > 0 ? boxSize + 8 : boxSize;
    contentW = Math.max(boxSize, contentW + (contentW > 0 ? boxSize + 8 : 0));
    if(extraW > contentW) contentW = extraW;
    if(boxSize > contentH) contentH = boxSize;
  }
  const toggleCols = node.arch.columns.get(UiToggle.id);
  if(toggleCols) {
    const tw = (toggleCols.trackWidth as Float32Array)[r]!;
    const th = (toggleCols.trackHeight as Float32Array)[r]!;
    contentW = Math.max(tw, contentW + (contentW > 0 ? tw + 8 : 0));
    if(th > contentH) contentH = th;
  }
  const progressCols = node.arch.columns.get(UiProgressBar.id);
  if(progressCols) {
    if(140 > contentW) contentW = 140;
    if(14 > contentH) contentH = 14;
  }

  const isRow = (nc.direction as UiFlexDirection[])[r]! === "row";
  let flowCount = 0;
  for(let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!;
    const cnc = child.nodeCols;
    const cr = child.row;
    if((cnc.display as UiDisplay[])[cr]! === "none" || (cnc.positionType as UiPositionType[])[cr]! === "absolute") {
      continue;
    }
    const cm = measureIntrinsic(child, childAvailW, childAvailH);
    const cmargin = (cnc.margin as UiEdges[])[cr]!;
    const cw = cm.w + cmargin.left + cmargin.right;
    const ch = cm.h + cmargin.top + cmargin.bottom;
    if(isRow) {
      contentW += cw;
      if(ch > contentH) contentH = ch;
    } else {
      if(cw > contentW) contentW = cw;
      contentH += ch;
    }
    flowCount++;
  }

  if(flowCount > 1) {
    const totalGap = (nc.gap as Float32Array)[r]! * (flowCount - 1);
    if(isRow) contentW += totalGap;
    else contentH += totalGap;
  }

  const minWidth = (nc.minWidth as Float32Array)[r]!;
  const minHeight = (nc.minHeight as Float32Array)[r]!;
  const w = Math.max(minWidth, explicitW ?? (contentW + padH));
  const h = Math.max(minHeight, explicitH ?? (contentH + padV));
  if(forcedW === undefined) {
    node.intrAvailW = availW;
    node.intrAvailH = availH;
    node.intrW = w;
    node.intrH = h;
  }
  return { w, h };
}

interface ClipRect {
  x: number,
  y: number,
  w: number,
  h: number
}

function intersectClip(a: ClipRect, b: ClipRect): ClipRect {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

interface FlowItem {
  node: TreeNode,
  mainSize: number,
  initialMainSize: number,
  minMainSize: number,
  crossSize: number,
  minCrossSize: number,
  explicitCross: boolean,
  marginMainStart: number,
  marginMainEnd: number,
  marginCrossStart: number,
  marginCrossEnd: number,
  grow: number,
  shrink: number
}

function layoutNode(
  changeTick: number,
  node: TreeNode,
  x: number,
  y: number,
  width: number,
  height: number,
  clip: ClipRect,
  parentVisible: boolean
): void {
  const lc = node.layoutCols;
  if(!lc) return;

  const nc = node.nodeCols;
  const r = node.row;
  const display = (nc.display as UiDisplay[])[r]!;
  const visible = parentVisible && display !== "none";

  const xCol = lc.x as Float32Array;
  const yCol = lc.y as Float32Array;
  const wCol = lc.width as Float32Array;
  const hCol = lc.height as Float32Array;
  const cxCol = lc.clipX as Float32Array;
  const cyCol = lc.clipY as Float32Array;
  const cwCol = lc.clipWidth as Float32Array;
  const chCol = lc.clipHeight as Float32Array;
  const visCol = lc.visible as Uint8Array;

  const nextX = Math.fround(x);
  const nextY = Math.fround(y);
  const nextW = Math.fround(visible ? width : 0);
  const nextH = Math.fround(visible ? height : 0);
  const nextClipX = Math.fround(clip.x);
  const nextClipY = Math.fround(clip.y);
  const nextClipW = Math.fround(clip.w);
  const nextClipH = Math.fround(clip.h);
  const nextVis = visible ? 1 : 0;

  if(
    xCol[r] !== nextX ||
    yCol[r] !== nextY ||
    wCol[r] !== nextW ||
    hCol[r] !== nextH ||
    cxCol[r] !== nextClipX ||
    cyCol[r] !== nextClipY ||
    cwCol[r] !== nextClipW ||
    chCol[r] !== nextClipH ||
    visCol[r] !== nextVis
  ) {
    xCol[r] = nextX;
    yCol[r] = nextY;
    wCol[r] = nextW;
    hCol[r] = nextH;
    cxCol[r] = nextClipX;
    cyCol[r] = nextClipY;
    cwCol[r] = nextClipW;
    chCol[r] = nextClipH;
    visCol[r] = nextVis;
    node.arch.markChanged(ComputedLayout.id, r, changeTick);
  }

  if(!visible) {
    for(let i = 0; i < node.children.length; i++) {
      layoutNode(changeTick, node.children[i]!, x, y, 0, 0, clip, false);
    }
    return;
  }

  const sc = node.scrollCols;
  if(node.children.length === 0) {
    if(sc) {
      (sc.contentWidth as Float32Array)[r] = 0;
      (sc.contentHeight as Float32Array)[r] = 0;
      (sc.maxScrollX as Float32Array)[r] = 0;
      (sc.maxScrollY as Float32Array)[r] = 0;
      (sc.scrollX as Float32Array)[r] = 0;
      (sc.scrollY as Float32Array)[r] = 0;
    }
    return;
  }

  const overflow = (nc.overflow as UiOverflow[])[r]!;
  const scrollAxis: UiScrollAxis | null = sc ? (sc.axis as UiScrollAxis[])[r]! : null;
  const scrollXEnabled = scrollAxis === "horizontal" || scrollAxis === "both";
  const scrollYEnabled = scrollAxis === "vertical" || scrollAxis === "both";
  const nextClip = (overflow === "clip" || sc !== undefined)
    ? intersectClip(clip, { x, y, w: width, h: height })
    : clip;
  const padding = (nc.padding as UiEdges[])[r]!;
  const innerX = x + padding.left;
  const innerY = y + padding.top;
  const innerW = Math.max(0, width - padding.left - padding.right);
  const innerH = Math.max(0, height - padding.top - padding.bottom);

  const isRow = (nc.direction as UiFlexDirection[])[r]! === "row";
  const mainAvail = isRow ? innerW : innerH;
  const crossAvail = isRow ? innerH : innerW;
  const gap = (nc.gap as Float32Array)[r]!;
  const justify = (nc.justify as UiJustify[])[r]!;
  const align = (nc.align as UiAlign[])[r]!;

  // Partition children into relative flow vs absolute positioned
  const flow: FlowItem[] = [];
  const abs: TreeNode[] = [];

  for(let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!;
    const cnc = child.nodeCols;
    const cr = child.row;
    const cDisplay = (cnc.display as UiDisplay[])[cr]!;
    if(cDisplay === "none") {
      layoutNode(changeTick, child, innerX, innerY, 0, 0, nextClip, false);
      continue;
    }
    if((cnc.positionType as UiPositionType[])[cr]! === "absolute") {
      abs.push(child);
      continue;
    }

    const intrinsic = measureIntrinsic(child, innerW, innerH);
    const expW = resolveVal((cnc.width as UiVal[])[cr]!, innerW);
    const expH = resolveVal((cnc.height as UiVal[])[cr]!, innerH);
    const minW = Math.max(0, (cnc.minWidth as Float32Array)[cr]!);
    const minH = Math.max(0, (cnc.minHeight as Float32Array)[cr]!);
    const w = Math.max(minW, expW ?? intrinsic.w);
    const h = Math.max(minH, expH ?? intrinsic.h);
    const cmargin = (cnc.margin as UiEdges[])[cr]!;
    const mainSize = isRow ? w : h;

    flow.push({
      node: child,
      mainSize,
      initialMainSize: mainSize,
      minMainSize: isRow ? minW : minH,
      crossSize: isRow ? h : w,
      minCrossSize: isRow ? minH : minW,
      explicitCross: isRow ? expH !== null : expW !== null,
      marginMainStart: isRow ? cmargin.left : cmargin.top,
      marginMainEnd: isRow ? cmargin.right : cmargin.bottom,
      marginCrossStart: isRow ? cmargin.top : cmargin.left,
      marginCrossEnd: isRow ? cmargin.bottom : cmargin.right,
      grow: Math.max(0, (cnc.flexGrow as Float32Array)[cr]!),
      shrink: Math.max(0, (cnc.flexShrink as Float32Array)[cr]!)
    });
  }

  // Distribute flex-grow / flex-shrink along main axis
  const totalGap = flow.length > 1 ? gap * (flow.length - 1) : 0;
  let usedMain = totalGap;
  let totalGrow = 0;
  for(let i = 0; i < flow.length; i++) {
    const f = flow[i]!;
    usedMain += f.mainSize + f.marginMainStart + f.marginMainEnd;
    totalGrow += f.grow;
  }

  const freeSpace = mainAvail - usedMain;
  const skipShrink = (isRow && scrollXEnabled) || (!isRow && scrollYEnabled);
  if(freeSpace > 0 && totalGrow > 0) {
    for(let i = 0; i < flow.length; i++) {
      const f = flow[i]!;
      if(f.grow > 0) f.mainSize += (freeSpace * f.grow) / totalGrow;
    }
  } else if(freeSpace < 0 && !skipShrink) {
    const baseSizes = new Float32Array(flow.length);
    const frozen = new Uint8Array(flow.length);
    for(let i = 0; i < flow.length; i++) {
      const f = flow[i]!;
      baseSizes[i] = f.mainSize;
      if(f.shrink <= 0 || f.mainSize <= f.minMainSize) {
        frozen[i] = 1;
      }
    }
    let remainingDeficit = -freeSpace;
    for(let pass = 0; pass < flow.length && remainingDeficit > 1e-4; pass++) {
      let totalScaledShrink = 0;
      for(let i = 0; i < flow.length; i++) {
        if(!frozen[i]) {
          totalScaledShrink += flow[i]!.shrink * baseSizes[i]!;
        }
      }
      if(totalScaledShrink <= 0) break;

      let clampedAny = false;
      for(let i = 0; i < flow.length; i++) {
        if(frozen[i]) continue;
        const f = flow[i]!;
        const base = baseSizes[i]!;
        const share = (remainingDeficit * (f.shrink * base)) / totalScaledShrink;
        const maxRemovable = base - f.minMainSize;
        if(share >= maxRemovable) {
          f.mainSize = f.minMainSize;
          remainingDeficit -= maxRemovable;
          frozen[i] = 1;
          clampedAny = true;
        }
      }
      if(!clampedAny) {
        for(let i = 0; i < flow.length; i++) {
          if(frozen[i]) continue;
          const f = flow[i]!;
          const base = baseSizes[i]!;
          const share = (remainingDeficit * (f.shrink * base)) / totalScaledShrink;
          f.mainSize = Math.max(f.minMainSize, base - share);
        }
        break;
      }
    }
  }

  // Recompute remaining space after flex distribution for justify-content
  let finalUsedMain = totalGap;
  for(let i = 0; i < flow.length; i++) {
    const f = flow[i]!;
    finalUsedMain += f.mainSize + f.marginMainStart + f.marginMainEnd;
  }
  const rem = Math.max(0, mainAvail - finalUsedMain);

  let mainCursor = 0;
  let extraGap = gap;
  if(justify === "center") {
    mainCursor = rem * 0.5;
  } else if(justify === "end") {
    mainCursor = rem;
  } else if(justify === "space-between" && flow.length > 1) {
    extraGap = gap + rem / (flow.length - 1);
  } else if(justify === "space-around" && flow.length > 0) {
    const slot = rem / flow.length;
    mainCursor = slot * 0.5;
    extraGap = gap + slot;
  }

  // Compute scroll bounds and clamp scroll offset before positioning children
  let scrollOffsetX = 0;
  let scrollOffsetY = 0;
  if(sc) {
    let maxChildRight = 0;
    let maxChildBottom = 0;
    let probeCursor = mainCursor;
    for(let i = 0; i < flow.length; i++) {
      const f = flow[i]!;
      probeCursor += f.marginMainStart;
      let childCross = f.crossSize;
      if(isRow && f.mainSize !== f.initialMainSize && !f.explicitCross && align !== "stretch") {
        const remeasured = measureIntrinsic(f.node, f.mainSize, innerH, f.mainSize);
        childCross = Math.max(f.minCrossSize, remeasured.h);
      }
      const availCrossForChild = Math.max(0, crossAvail - f.marginCrossStart - f.marginCrossEnd);
      if(align === "stretch" && !f.explicitCross) {
        childCross = Math.max(f.minCrossSize, availCrossForChild);
      }
      const cRight = isRow
        ? probeCursor + f.mainSize + f.marginMainEnd
        : f.marginCrossStart + childCross + f.marginCrossEnd;
      const cBottom = isRow
        ? f.marginCrossStart + childCross + f.marginCrossEnd
        : probeCursor + f.mainSize + f.marginMainEnd;
      if(cRight > maxChildRight) maxChildRight = cRight;
      if(cBottom > maxChildBottom) maxChildBottom = cBottom;
      probeCursor += f.mainSize + f.marginMainEnd + extraGap;
    }
    const maxScrollX = scrollXEnabled ? Math.max(0, maxChildRight - innerW) : 0;
    const maxScrollY = scrollYEnabled ? Math.max(0, maxChildBottom - innerH) : 0;
    const sxCol = sc.scrollX as Float32Array;
    const syCol = sc.scrollY as Float32Array;
    scrollOffsetX = Math.max(0, Math.min(maxScrollX, sxCol[r]!));
    scrollOffsetY = Math.max(0, Math.min(maxScrollY, syCol[r]!));
    sxCol[r] = scrollOffsetX;
    syCol[r] = scrollOffsetY;
    (sc.contentWidth as Float32Array)[r] = maxChildRight;
    (sc.contentHeight as Float32Array)[r] = maxChildBottom;
    (sc.maxScrollX as Float32Array)[r] = maxScrollX;
    (sc.maxScrollY as Float32Array)[r] = maxScrollY;
  }

  // Position flow children
  for(let i = 0; i < flow.length; i++) {
    const f = flow[i]!;
    mainCursor += f.marginMainStart;

    let childCross = f.crossSize;
    if(isRow && f.mainSize !== f.initialMainSize && !f.explicitCross && align !== "stretch") {
      const remeasured = measureIntrinsic(f.node, f.mainSize, innerH, f.mainSize);
      childCross = Math.max(f.minCrossSize, remeasured.h);
    }
    let crossOffset = f.marginCrossStart;
    const availCrossForChild = Math.max(0, crossAvail - f.marginCrossStart - f.marginCrossEnd);

    if(align === "stretch" && !f.explicitCross) {
      childCross = Math.max(f.minCrossSize, availCrossForChild);
    } else if(align === "center") {
      crossOffset = f.marginCrossStart + (availCrossForChild - childCross) * 0.5;
    } else if(align === "end") {
      crossOffset = f.marginCrossStart + (availCrossForChild - childCross);
    }

    const cx = (isRow ? innerX + mainCursor : innerX + crossOffset) - scrollOffsetX;
    const cy = (isRow ? innerY + crossOffset : innerY + mainCursor) - scrollOffsetY;
    const cw = isRow ? f.mainSize : childCross;
    const ch = isRow ? childCross : f.mainSize;

    layoutNode(changeTick, f.node, cx, cy, cw, ch, nextClip, true);
    mainCursor += f.mainSize + f.marginMainEnd + extraGap;
  }

  // Position absolute children relative to parent's border box
  for(let i = 0; i < abs.length; i++) {
    const child = abs[i]!;
    const cnc = child.nodeCols;
    const cr = child.row;
    const expW = resolveVal((cnc.width as UiVal[])[cr]!, width);
    const expH = resolveVal((cnc.height as UiVal[])[cr]!, height);
    const leftVal = resolveVal((cnc.left as UiVal[])[cr]!, width);
    const rightVal = resolveVal((cnc.right as UiVal[])[cr]!, width);
    const topVal = resolveVal((cnc.top as UiVal[])[cr]!, height);
    const bottomVal = resolveVal((cnc.bottom as UiVal[])[cr]!, height);
    const minW = Math.max(0, (cnc.minWidth as Float32Array)[cr]!);
    const minH = Math.max(0, (cnc.minHeight as Float32Array)[cr]!);
    const cmargin = (cnc.margin as UiEdges[])[cr]!;

    const stretchedW = (expW === null && leftVal !== null && rightVal !== null)
      ? Math.max(minW, width - leftVal - rightVal - cmargin.left - cmargin.right)
      : null;
    const stretchedH = (expH === null && topVal !== null && bottomVal !== null)
      ? Math.max(minH, height - topVal - bottomVal - cmargin.top - cmargin.bottom)
      : null;

    const intrinsic = (expW !== null || stretchedW !== null) && (expH !== null || stretchedH !== null)
      ? { w: 0, h: 0 }
      : measureIntrinsic(child, stretchedW ?? expW ?? width, stretchedH ?? expH ?? height);

    const cw = stretchedW ?? Math.max(minW, expW ?? intrinsic.w);
    const ch = stretchedH ?? Math.max(minH, expH ?? intrinsic.h);

    let cx = x + cmargin.left;
    if(leftVal !== null) cx = x + leftVal + cmargin.left;
    else if(rightVal !== null) cx = x + width - rightVal - cw - cmargin.right;

    let cy = y + cmargin.top;
    if(topVal !== null) cy = y + topVal + cmargin.top;
    else if(bottomVal !== null) cy = y + height - bottomVal - ch - cmargin.bottom;

    layoutNode(changeTick, child, cx, cy, cw, ch, nextClip, true);
  }
}

/**
 * Compute Flexbox layouts for all UI trees in the World and return entities in
 * deterministic back-to-front paint order.
 */
export function computeUiTreeLayout(
  world: World,
  entities: readonly Entity[],
  viewportWidth: number,
  viewportHeight: number,
  measureText?: UiTextMeasurer
): Entity[] {
  const prevMeasurer = activeTextMeasurer;
  activeTextMeasurer = measureText;
  try {
    return computeUiTreeLayoutInner(world, entities, viewportWidth, viewportHeight);
  } finally {
    activeTextMeasurer = prevMeasurer;
  }
}

function computeUiTreeLayoutInner(
  world: World,
  entities: readonly Entity[],
  viewportWidth: number,
  viewportHeight: number
): Entity[] {
  const nodeMap = new Map<Entity, TreeNode>();
  const roots: TreeNode[] = [];

  for(let i = 0; i < entities.length; i++) {
    const e = entities[i]!;
    if(!world._locateEntity(e, scratchLoc) || !scratchLoc.arch) continue;
    const arch = scratchLoc.arch;
    const row = scratchLoc.row;
    const nodeCols = arch.columns.get(UiNode.id);
    if(!nodeCols) continue;
    nodeMap.set(e, {
      entity: e,
      arch,
      row,
      nodeCols,
      layoutCols: arch.columns.get(ComputedLayout.id),
      textCols: arch.columns.get(UiText.id),
      scrollCols: arch.columns.get(UiScroll.id),
      children: [],
      zIndex: (nodeCols.zIndex as Int32Array)[row]!,
      order: i,
      intrAvailW: -1,
      intrAvailH: -1,
      intrW: 0,
      intrH: 0
    });
  }

  for(let i = 0; i < entities.length; i++) {
    const e = entities[i]!;
    const node = nodeMap.get(e);
    if(!node) continue;
    const parents = world.targets(e, ChildOf);
    const parent = parents.length > 0 ? nodeMap.get(parents[0]!) : undefined;
    if(parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  function sortSiblings(list: TreeNode[]): void {
    if(list.length > 1) {
      list.sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.entity - b.entity));
    }
    for(let i = 0; i < list.length; i++) {
      sortSiblings(list[i]!.children);
    }
  }
  sortSiblings(roots);

  const changeTick = world.changeTick;
  const rootClip: ClipRect = { x: 0, y: 0, w: viewportWidth, h: viewportHeight };
  for(let i = 0; i < roots.length; i++) {
    const root = roots[i]!;
    const nc = root.nodeCols;
    const r = root.row;
    const expW = resolveVal((nc.width as UiVal[])[r]!, viewportWidth);
    const expH = resolveVal((nc.height as UiVal[])[r]!, viewportHeight);
    const leftVal = resolveVal((nc.left as UiVal[])[r]!, viewportWidth);
    const rightVal = resolveVal((nc.right as UiVal[])[r]!, viewportWidth);
    const topVal = resolveVal((nc.top as UiVal[])[r]!, viewportHeight);
    const bottomVal = resolveVal((nc.bottom as UiVal[])[r]!, viewportHeight);
    const minW = Math.max(0, (nc.minWidth as Float32Array)[r]!);
    const minH = Math.max(0, (nc.minHeight as Float32Array)[r]!);
    const margin = (nc.margin as UiEdges[])[r]!;

    const stretchedW = (expW === null && leftVal !== null && rightVal !== null)
      ? Math.max(minW, viewportWidth - leftVal - rightVal - margin.left - margin.right)
      : null;
    const stretchedH = (expH === null && topVal !== null && bottomVal !== null)
      ? Math.max(minH, viewportHeight - topVal - bottomVal - margin.top - margin.bottom)
      : null;

    const intrinsic = (expW !== null || stretchedW !== null) && (expH !== null || stretchedH !== null)
      ? { w: 0, h: 0 }
      : measureIntrinsic(root, stretchedW ?? expW ?? viewportWidth, stretchedH ?? expH ?? viewportHeight);

    const w = stretchedW ?? Math.max(minW, expW ?? intrinsic.w);
    const h = stretchedH ?? Math.max(minH, expH ?? intrinsic.h);

    let x = margin.left;
    if(leftVal !== null) x = leftVal + margin.left;
    else if(rightVal !== null) x = viewportWidth - rightVal - w - margin.right;

    let y = margin.top;
    if(topVal !== null) y = topVal + margin.top;
    else if(bottomVal !== null) y = viewportHeight - bottomVal - h - margin.bottom;

    layoutNode(changeTick, root, x, y, w, h, rootClip, true);
  }

  // Flatten into paint order (parent before children, sorted by zIndex)
  const paintOrder: Entity[] = [];
  function visit(n: TreeNode): void {
    paintOrder.push(n.entity);
    for(let i = 0; i < n.children.length; i++) {
      visit(n.children[i]!);
    }
  }
  for(let i = 0; i < roots.length; i++) {
    visit(roots[i]!);
  }
  return paintOrder;
}
