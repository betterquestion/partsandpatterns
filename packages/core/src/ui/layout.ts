import type { Entity, World } from "../ecs/index.ts";
import { ChildOf } from "../transform/index.ts";
import { ComputedLayout, UiNode, UiText, type UiVal } from "./components.ts";
import { measureUiText } from "./font.ts";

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
  children: TreeNode[],
  zIndex: number,
  order: number
}

function measureIntrinsic(world: World, node: TreeNode, availW: number, availH: number): { w: number, h: number } {
  const style = world.get(node.entity, UiNode);
  if(!style || style.display === "none") return { w: 0, h: 0 };

  const padH = style.padding.left + style.padding.right;
  const padV = style.padding.top + style.padding.bottom;

  const explicitW = resolveVal(style.width, availW);
  const explicitH = resolveVal(style.height, availH);

  let contentW = 0;
  let contentH = 0;

  const text = world.get(node.entity, UiText);
  if(text && text.text.length > 0) {
    const m = measureUiText(text.text, text.fontSize);
    contentW = Math.max(contentW, m.width);
    contentH = Math.max(contentH, m.height);
  }

  const isRow = style.direction === "row";
  let flowCount = 0;
  for(let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!;
    const cs = world.get(child.entity, UiNode);
    if(!cs || cs.display === "none" || cs.positionType === "absolute") continue;
    const cm = measureIntrinsic(world, child, explicitW ?? availW, explicitH ?? availH);
    const cw = cm.w + cs.margin.left + cs.margin.right;
    const ch = cm.h + cs.margin.top + cs.margin.bottom;
    if(isRow) {
      contentW += cw;
      contentH = Math.max(contentH, ch);
    } else {
      contentW = Math.max(contentW, cw);
      contentH += ch;
    }
    flowCount++;
  }

  if(flowCount > 1) {
    const totalGap = style.gap * (flowCount - 1);
    if(isRow) contentW += totalGap;
    else contentH += totalGap;
  }

  const w = Math.max(style.minWidth, explicitW ?? (contentW + padH));
  const h = Math.max(style.minHeight, explicitH ?? (contentH + padV));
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

function layoutNode(
  world: World,
  node: TreeNode,
  x: number,
  y: number,
  width: number,
  height: number,
  clip: ClipRect,
  parentVisible: boolean
): void {
  const style = world.get(node.entity, UiNode);
  const out = world.get(node.entity, ComputedLayout);
  if(!style || !out) return;

  const visible = parentVisible && style.display !== "none";
  out.x = x;
  out.y = y;
  out.width = visible ? width : 0;
  out.height = visible ? height : 0;
  out.clipX = clip.x;
  out.clipY = clip.y;
  out.clipWidth = clip.w;
  out.clipHeight = clip.h;
  out.visible = visible;

  if(!visible) {
    for(let i = 0; i < node.children.length; i++) {
      layoutNode(world, node.children[i]!, x, y, 0, 0, clip, false);
    }
    return;
  }

  const nextClip = style.overflow === "clip" ? intersectClip(clip, { x, y, w: width, h: height }) : clip;
  const innerX = x + style.padding.left;
  const innerY = y + style.padding.top;
  const innerW = Math.max(0, width - style.padding.left - style.padding.right);
  const innerH = Math.max(0, height - style.padding.top - style.padding.bottom);

  const isRow = style.direction === "row";
  const mainAvail = isRow ? innerW : innerH;
  const crossAvail = isRow ? innerH : innerW;

  // Partition children into relative flow vs absolute positioned
  interface FlowItem {
    node: TreeNode,
    mainSize: number,
    crossSize: number,
    explicitCross: boolean,
    marginMainStart: number,
    marginMainEnd: number,
    marginCrossStart: number,
    marginCrossEnd: number,
    grow: number,
    shrink: number
  }

  const flow: FlowItem[] = [];
  const abs: TreeNode[] = [];

  for(let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!;
    const cs = world.get(child.entity, UiNode);
    if(!cs) continue;
    if(cs.display === "none") {
      layoutNode(world, child, innerX, innerY, 0, 0, nextClip, false);
      continue;
    }
    if(cs.positionType === "absolute") {
      abs.push(child);
      continue;
    }

    const intrinsic = measureIntrinsic(world, child, innerW, innerH);
    const expW = resolveVal(cs.width, innerW);
    const expH = resolveVal(cs.height, innerH);
    const w = Math.max(cs.minWidth, expW ?? intrinsic.w);
    const h = Math.max(cs.minHeight, expH ?? intrinsic.h);

    flow.push({
      node: child,
      mainSize: isRow ? w : h,
      crossSize: isRow ? h : w,
      explicitCross: isRow ? expH !== null : expW !== null,
      marginMainStart: isRow ? cs.margin.left : cs.margin.top,
      marginMainEnd: isRow ? cs.margin.right : cs.margin.bottom,
      marginCrossStart: isRow ? cs.margin.top : cs.margin.left,
      marginCrossEnd: isRow ? cs.margin.bottom : cs.margin.right,
      grow: Math.max(0, cs.flexGrow),
      shrink: Math.max(0, cs.flexShrink)
    });
  }

  // Distribute flex-grow / flex-shrink along main axis
  const totalGap = flow.length > 1 ? style.gap * (flow.length - 1) : 0;
  let usedMain = totalGap;
  let totalGrow = 0;
  let totalShrink = 0;
  for(let i = 0; i < flow.length; i++) {
    const f = flow[i]!;
    usedMain += f.mainSize + f.marginMainStart + f.marginMainEnd;
    totalGrow += f.grow;
    totalShrink += f.shrink;
  }

  const freeSpace = mainAvail - usedMain;
  if(freeSpace > 0 && totalGrow > 0) {
    for(let i = 0; i < flow.length; i++) {
      const f = flow[i]!;
      if(f.grow > 0) f.mainSize += (freeSpace * f.grow) / totalGrow;
    }
  } else if(freeSpace < 0 && totalShrink > 0) {
    for(let i = 0; i < flow.length; i++) {
      const f = flow[i]!;
      if(f.shrink > 0) {
        f.mainSize = Math.max(0, f.mainSize + (freeSpace * f.shrink) / totalShrink);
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
  let extraGap = style.gap;
  if(style.justify === "center") {
    mainCursor = rem * 0.5;
  } else if(style.justify === "end") {
    mainCursor = rem;
  } else if(style.justify === "space-between" && flow.length > 1) {
    extraGap = style.gap + rem / (flow.length - 1);
  } else if(style.justify === "space-around" && flow.length > 0) {
    const slot = rem / flow.length;
    mainCursor = slot * 0.5;
    extraGap = style.gap + slot;
  }

  // Position flow children
  for(let i = 0; i < flow.length; i++) {
    const f = flow[i]!;
    mainCursor += f.marginMainStart;

    let childCross = f.crossSize;
    let crossOffset = f.marginCrossStart;
    const availCrossForChild = Math.max(0, crossAvail - f.marginCrossStart - f.marginCrossEnd);

    if(style.align === "stretch" && !f.explicitCross) {
      childCross = availCrossForChild;
    } else if(style.align === "center") {
      crossOffset = f.marginCrossStart + (availCrossForChild - childCross) * 0.5;
    } else if(style.align === "end") {
      crossOffset = f.marginCrossStart + (availCrossForChild - childCross);
    }

    const cx = isRow ? innerX + mainCursor : innerX + crossOffset;
    const cy = isRow ? innerY + crossOffset : innerY + mainCursor;
    const cw = isRow ? f.mainSize : childCross;
    const ch = isRow ? childCross : f.mainSize;

    layoutNode(world, f.node, cx, cy, cw, ch, nextClip, true);
    mainCursor += f.mainSize + f.marginMainEnd + extraGap;
  }

  // Position absolute children relative to parent's border box
  for(let i = 0; i < abs.length; i++) {
    const child = abs[i]!;
    const cs = world.get(child.entity, UiNode)!;
    const intrinsic = measureIntrinsic(world, child, width, height);
    const expW = resolveVal(cs.width, width);
    const expH = resolveVal(cs.height, height);
    const leftVal = resolveVal(cs.left, width);
    const rightVal = resolveVal(cs.right, width);
    const topVal = resolveVal(cs.top, height);
    const bottomVal = resolveVal(cs.bottom, height);

    let cw = Math.max(cs.minWidth, expW ?? intrinsic.w);
    let ch = Math.max(cs.minHeight, expH ?? intrinsic.h);
    if(expW === null && leftVal !== null && rightVal !== null) {
      cw = Math.max(cs.minWidth, width - leftVal - rightVal);
    }
    if(expH === null && topVal !== null && bottomVal !== null) {
      ch = Math.max(cs.minHeight, height - topVal - bottomVal);
    }

    let cx = x + cs.margin.left;
    if(leftVal !== null) cx = x + leftVal + cs.margin.left;
    else if(rightVal !== null) cx = x + width - rightVal - cw - cs.margin.right;

    let cy = y + cs.margin.top;
    if(topVal !== null) cy = y + topVal + cs.margin.top;
    else if(bottomVal !== null) cy = y + height - bottomVal - ch - cs.margin.bottom;

    layoutNode(world, child, cx, cy, cw, ch, nextClip, true);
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
  viewportHeight: number
): Entity[] {
  const nodeMap = new Map<Entity, TreeNode>();
  const roots: TreeNode[] = [];

  for(let i = 0; i < entities.length; i++) {
    const e = entities[i]!;
    const style = world.get(e, UiNode);
    nodeMap.set(e, { entity: e, children: [], zIndex: style?.zIndex ?? 0, order: i });
  }

  for(let i = 0; i < entities.length; i++) {
    const e = entities[i]!;
    const node = nodeMap.get(e)!;
    const parents = world.targets(e, ChildOf);
    const parent = parents.length > 0 ? nodeMap.get(parents[0]!) : undefined;
    if(parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  function sortSiblings(list: TreeNode[]): void {
    list.sort((a, b) => (a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.order - b.order));
    for(let i = 0; i < list.length; i++) {
      sortSiblings(list[i]!.children);
    }
  }
  sortSiblings(roots);

  const rootClip: ClipRect = { x: 0, y: 0, w: viewportWidth, h: viewportHeight };
  for(let i = 0; i < roots.length; i++) {
    const root = roots[i]!;
    const style = world.get(root.entity, UiNode)!;
    const intrinsic = measureIntrinsic(world, root, viewportWidth, viewportHeight);
    const expW = resolveVal(style.width, viewportWidth);
    const expH = resolveVal(style.height, viewportHeight);
    const w = Math.max(style.minWidth, expW ?? intrinsic.w);
    const h = Math.max(style.minHeight, expH ?? intrinsic.h);
    const leftVal = resolveVal(style.left, viewportWidth);
    const rightVal = resolveVal(style.right, viewportWidth);
    const topVal = resolveVal(style.top, viewportHeight);
    const bottomVal = resolveVal(style.bottom, viewportHeight);

    let x = style.margin.left;
    if(leftVal !== null) x = leftVal + style.margin.left;
    else if(rightVal !== null) x = viewportWidth - rightVal - w - style.margin.right;

    let y = style.margin.top;
    if(topVal !== null) y = topVal + style.margin.top;
    else if(bottomVal !== null) y = viewportHeight - bottomVal - h - style.margin.bottom;

    layoutNode(world, root, x, y, w, h, rootClip, true);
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
