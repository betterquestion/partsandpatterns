import { describe, expect, it } from "bun:test";
import { createGame, read, system, Update } from "../src/app/index.ts";
import { AssetFeature } from "../src/assets/index.ts";
import { changed, query, type Handle } from "../src/ecs/index.ts";
import { InputFeature, MouseButton, ScanCode } from "../src/input/index.ts";
import { Color } from "../src/math/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import {
  HeadlessRenderBackend,
  RenderBackendResource,
  RenderFeature,
  type TextureData
} from "../src/render/index.ts";
import { ChildOf, TransformFeature } from "../src/transform/index.ts";
import {
  BackgroundColor,
  Border,
  BUILTIN_FONT_TEX_ID,
  Click,
  ComputedLayout,
  FocusChanged,
  Interaction,
  layoutUiTextLines,
  measureUiText,
  PointerEnter,
  PointerLeave,
  uiEdges,
  UiFeature,
  UiFocusState,
  UiImage,
  UiNode,
  UiText
} from "../src/ui/index.ts";

describe("partsandpatterns/ui", () => {
  it("computes Flexbox row/column/grow/padding/gap/percent/absolute layouts", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature)
      .use(UiFeature);

    game.start();

    // 400x200 root row with 10px padding and 10px gap
    const root = game.world.spawn(
      UiNode({
        direction: "row",
        width: 400,
        height: 200,
        padding: uiEdges(10),
        gap: 10
      }),
      BackgroundColor({ color: Color.srgb(0.1, 0.1, 0.15, 0.9) })
    );

    // Fixed 100px child
    const leftChild = game.world.spawn(
      ChildOf(root),
      UiNode({ width: 100, height: "50%" }),
      BackgroundColor({ color: Color.hex(0x3b82f6) })
    );

    // Flex-grow child takes remaining width: 400 - 20(pad) - 10(gap) - 100 = 270
    const rightChild = game.world.spawn(
      ChildOf(root),
      UiNode({ flexGrow: 1 }),
      UiText({ text: "Hello UI", fontSize: 16, color: Color.white() })
    );

    // Absolute overlay anchored bottom-right
    const badge = game.world.spawn(
      ChildOf(root),
      UiNode({ positionType: "absolute", width: 50, height: 24, right: 8, bottom: 8 }),
      Border({ color: Color.hex(0xfacc15), width: 2 })
    );

    game.frame(1 / 60);

    const rootL = game.world.get(root, ComputedLayout)!;
    expect(rootL.width).toBe(400);
    expect(rootL.height).toBe(200);

    const leftL = game.world.get(leftChild, ComputedLayout)!;
    expect(leftL.x).toBe(10);
    expect(leftL.y).toBe(10);
    expect(leftL.width).toBe(100);
    expect(leftL.height).toBe(90); // 50% of inner height (180)

    const rightL = game.world.get(rightChild, ComputedLayout)!;
    expect(rightL.x).toBe(120); // 10 + 100 + 10(gap)
    expect(rightL.width).toBe(270);
    expect(rightL.height).toBe(180); // stretched

    const badgeL = game.world.get(badge, ComputedLayout)!;
    expect(badgeL.x).toBe(400 - 8 - 50);
    expect(badgeL.y).toBe(200 - 8 - 24);

    // Verify UI batches were emitted into RenderFramePacket
    expect(backend.lastPacket).not.toBeNull();
    expect(backend.lastPacket!.uiBatches.length).toBeGreaterThanOrEqual(2);
  });

  it("handles pointer hover, press, click events and keyboard Tab focus navigation", () => {
    const clicks: number[] = [];
    const enters: number[] = [];
    const leaves: number[] = [];
    const focusLog: Array<number | null> = [];

    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, new HeadlessRenderBackend())
      .use(RenderFeature)
      .use(UiFeature)
      .addSystem(
        Update,
        system(
          {
            c: read(Click),
            e: read(PointerEnter),
            l: read(PointerLeave),
            f: read(FocusChanged)
          },
          ({ c, e, l, f }) => {
            for(const ev of c.read()) clicks.push(ev.entity);
            for(const ev of e.read()) enters.push(ev.entity);
            for(const ev of l.read()) leaves.push(ev.entity);
            for(const ev of f.read()) focusLog.push(ev.current);
          }
        )
      );

    game.start();

    const btn1 = game.world.spawn(
      UiNode({ width: 120, height: 40, left: 20, top: 20 }),
      Interaction()
    );
    const btn2 = game.world.spawn(
      UiNode({ width: 120, height: 40, left: 20, top: 80 }),
      Interaction()
    );

    const platform = game.world.requireResource(PlatformResource);

    // Frame 1: compute initial layout
    game.frame(1 / 60);

    // Frame 2: move mouse over btn1 and press left button
    platform.input.push({ kind: "mouseMove", x: 50, y: 35, deltaX: 50, deltaY: 35 });
    platform.input.push({ kind: "mouseButtonDown", button: MouseButton.Left });
    game.frame(1 / 60);

    expect(enters).toEqual([btn1]);
    expect(game.world.get(btn1, Interaction)!.state).toBe("pressed");
    expect(game.world.get(btn1, Interaction)!.focused).toBe(true);

    // Frame 3: release left button over btn1 -> Click!
    platform.input.push({ kind: "mouseButtonUp", button: MouseButton.Left });
    game.frame(1 / 60);

    expect(clicks).toEqual([btn1]);
    expect(game.world.get(btn1, Interaction)!.state).toBe("hovered");

    // Frame 4: move mouse away -> PointerLeave, press Tab -> focus moves to btn2
    platform.input.push({ kind: "mouseMove", x: 500, y: 500, deltaX: 450, deltaY: 465 });
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.Tab, keyCode: "Tab" });
    game.frame(1 / 60);

    expect(leaves).toEqual([btn1]);
    expect(game.world.get(btn2, Interaction)!.focused).toBe(true);
    expect(focusLog).toEqual([btn1, btn2]);

    // Frame 5: press Enter -> activates focused btn2 with Click event
    platform.input.push({ kind: "keyUp", scanCode: ScanCode.Tab, keyCode: "Tab" });
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.Enter, keyCode: "Enter" });
    game.frame(1 / 60);

    expect(clicks).toEqual([btn1, btn2]);
  });

  it("caches unchanged UI batches and invalidates on text, color, style, or viewport changes", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature)
      .use(UiFeature);

    game.start();

    const panel = game.world.spawn(
      UiNode({ width: 200, height: 60, padding: uiEdges(8) }),
      BackgroundColor({ color: Color.srgb(0.1, 0.1, 0.1, 0.9) })
    );
    const label = game.world.spawn(
      ChildOf(panel),
      UiNode({ height: 24 }),
      UiText({ text: "SPEED: 10", fontSize: 16, color: Color.white() })
    );

    // Frame 1: initial layout + batch build
    game.frame(1 / 60);
    const batches1 = backend.lastPacket!.uiBatches;
    expect(batches1.length).toBeGreaterThanOrEqual(2);

    // Frame 2: nothing changed -> reuses identical cached batch array
    game.frame(1 / 60);
    expect(backend.lastPacket!.uiBatches).toBe(batches1);

    // Frame 3: writing identical text string still reuses cached batches
    game.world.get(label, UiText)!.text = "SPEED: 10";
    game.frame(1 / 60);
    expect(backend.lastPacket!.uiBatches).toBe(batches1);

    // Frame 4: changing text string invalidates and rebuilds batches
    game.world.get(label, UiText)!.text = "SPEED: 99";
    game.frame(1 / 60);
    const batches4 = backend.lastPacket!.uiBatches;
    expect(batches4).not.toBe(batches1);

    // Frame 5: changing BackgroundColor invalidates and rebuilds batches
    game.world.get(panel, BackgroundColor)!.color.set(0.5, 0.2, 0.1, 1);
    game.frame(1 / 60);
    const batches5 = backend.lastPacket!.uiBatches;
    expect(batches5).not.toBe(batches4);

    // Frame 6: changing UiNode width invalidates layout and updates ComputedLayout
    game.world.get(panel, UiNode)!.width = 320;
    game.frame(1 / 60);
    expect(game.world.get(panel, ComputedLayout)!.width).toBe(320);
    expect(backend.lastPacket!.uiBatches).not.toBe(batches5);
  });

  it("CPU-clips overflowing quads, image UVs, and text glyph UVs under overflow: clip", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature)
      .use(UiFeature);

    game.start();

    const clipPanel = game.world.spawn(
      UiNode({ left: 10, top: 20, width: 50, height: 40, overflow: "clip" }),
      BackgroundColor({ color: Color.srgb(0.1, 0.1, 0.1, 1) })
    );

    // Child image overflows right and bottom of clipPanel (10..60, 20..60)
    const imgTexId = 42;
    game.world.spawn(
      ChildOf(clipPanel),
      UiNode({ positionType: "absolute", left: 30, top: 20, width: 40, height: 40 }),
      UiImage({ texture: imgTexId as Handle<TextureData>, color: Color.white() })
    );

    // Child text at fontSize 16 => charW = 12, charH = 16; starts at x = 10 + 44 = 54.
    // First char 'A' spans [54, 66] -> clipped at x = 60 (exact half width -> u1 interpolated halfway).
    // Second char 'B' spans [66, 78] -> completely clipped out.
    game.world.spawn(
      ChildOf(clipPanel),
      UiNode({ positionType: "absolute", left: 44, top: 0, width: 60, height: 20 }),
      UiText({ text: "AB", fontSize: 16, color: Color.white() })
    );

    // Completely off-clip child should emit no vertices
    game.world.spawn(
      ChildOf(clipPanel),
      UiNode({ positionType: "absolute", left: 100, top: 0, width: 20, height: 20 }),
      BackgroundColor({ color: Color.hex(0xff0000) })
    );

    game.frame(1 / 60);

    const batches = backend.lastPacket!.uiBatches;
    // Verify image batch was clipped to [40..60] x [40..60] with UVs [0..0.5] x [0..0.5]
    const imgBatch = batches.find(b => b.textureId === imgTexId);
    expect(imgBatch).toBeDefined();
    const iv = imgBatch!.vertices;
    expect(iv.length).toBe(48); // 1 quad = 6 verts * 8 floats
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for(let i = 0; i < iv.length; i += 8) {
      minX = Math.min(minX, iv[i]!);
      maxX = Math.max(maxX, iv[i]!);
      minY = Math.min(minY, iv[i + 1]!);
      maxY = Math.max(maxY, iv[i + 1]!);
      minU = Math.min(minU, iv[i + 2]!);
      maxU = Math.max(maxU, iv[i + 2]!);
      minV = Math.min(minV, iv[i + 3]!);
      maxV = Math.max(maxV, iv[i + 3]!);
    }
    expect(minX).toBeCloseTo(40, 4);
    expect(maxX).toBeCloseTo(60, 4);
    expect(minY).toBeCloseTo(40, 4);
    expect(maxY).toBeCloseTo(60, 4);
    expect(minU).toBeCloseTo(0, 4);
    expect(maxU).toBeCloseTo(0.5, 4);
    expect(minV).toBeCloseTo(0, 4);
    expect(maxV).toBeCloseTo(0.5, 4);

    // Verify text batch only emitted the clipped first glyph 'A' (code 65, idx 33 -> col 1, row 2)
    const textBatch = batches.find(b => b.textureId === BUILTIN_FONT_TEX_ID);
    expect(textBatch).toBeDefined();
    const tv = textBatch!.vertices;
    expect(tv.length).toBe(48); // Only 'A' emitted; 'B' completely clipped
    const expectedU0 = (1 * 6) / 96;
    const expectedU1Full = (2 * 6) / 96;
    const expectedU1Half = expectedU0 + (expectedU1Full - expectedU0) * 0.5;
    let tMinX = Infinity, tMaxX = -Infinity, tMinU = Infinity, tMaxU = -Infinity;
    for(let i = 0; i < tv.length; i += 8) {
      tMinX = Math.min(tMinX, tv[i]!);
      tMaxX = Math.max(tMaxX, tv[i]!);
      tMinU = Math.min(tMinU, tv[i + 2]!);
      tMaxU = Math.max(tMaxU, tv[i + 2]!);
    }
    expect(tMinX).toBeCloseTo(54, 4);
    expect(tMaxX).toBeCloseTo(60, 4);
    expect(tMinU).toBeCloseTo(expectedU0, 5);
    expect(tMaxU).toBeCloseTo(expectedU1Half, 5);

    // Verify solid batch only has clipPanel's quad (fully clipped red child emitted 0 quads)
    const solidBatches = batches.filter(b => b.textureId === 0);
    const totalSolidQuads = solidBatches.reduce((acc, b) => acc + b.vertices.length / 48, 0);
    expect(totalSolidQuads).toBe(1);
  });

  it("clips self-clipping UiText nodes and blocks pointer clicks outside clip rect", () => {
    const clicks: number[] = [];
    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature)
      .use(UiFeature)
      .addSystem(
        Update,
        system({ c: read(Click) }, ({ c }) => {
          for(const ev of c.read()) clicks.push(ev.entity);
        })
      );

    game.start();

    const clipPanel = game.world.spawn(
      UiNode({ left: 0, top: 0, width: 40, height: 30, overflow: "clip" }),
      UiText({ text: "ABCDEFGH", fontSize: 16, color: Color.white() })
    );
    const btn = game.world.spawn(
      ChildOf(clipPanel),
      UiNode({ positionType: "absolute", left: 20, top: 0, width: 60, height: 30 }),
      Interaction()
    );

    const platform = game.world.requireResource(PlatformResource);
    game.frame(1 / 60);

    // Self-clipped text: all glyph vertices must stay within [0, 40] x [0, 30]
    const textBatch = backend.lastPacket!.uiBatches.find(b => b.textureId === BUILTIN_FONT_TEX_ID);
    expect(textBatch).toBeDefined();
    for(let i = 0; i < textBatch!.vertices.length; i += 8) {
      expect(textBatch!.vertices[i]!).toBeGreaterThanOrEqual(0);
      expect(textBatch!.vertices[i]!).toBeLessThanOrEqual(40);
      expect(textBatch!.vertices[i + 1]!).toBeGreaterThanOrEqual(0);
      expect(textBatch!.vertices[i + 1]!).toBeLessThanOrEqual(30);
    }

    // Click outside clipPanel (x = 55 is inside btn [20..80] but outside clip [0..40]) -> blocked
    platform.input.push({ kind: "mouseMove", x: 55, y: 15, deltaX: 55, deltaY: 15 });
    platform.input.push({ kind: "mouseButtonDown", button: MouseButton.Left });
    game.frame(1 / 60);
    platform.input.push({ kind: "mouseButtonUp", button: MouseButton.Left });
    game.frame(1 / 60);
    expect(clicks).toEqual([]);

    // Click inside intersection (x = 30, y = 15) -> hits btn
    platform.input.push({ kind: "mouseMove", x: 30, y: 15, deltaX: -25, deltaY: 0 });
    platform.input.push({ kind: "mouseButtonDown", button: MouseButton.Left });
    game.frame(1 / 60);
    platform.input.push({ kind: "mouseButtonUp", button: MouseButton.Left });
    game.frame(1 / 60);
    expect(clicks).toEqual([btn]);
  });

  it("wraps UiText consistently between measureUiText, Flexbox layout, and rendered quads", () => {
    // At fontSize 16: charW = 12, lineH = 20. maxWidth 72 => 6 chars per line.
    expect(layoutUiTextLines("Hello world", 16, true, 72)).toEqual(["Hello", "world"]);
    expect(layoutUiTextLines("ABCDEFGHIJK", 16, true, 72)).toEqual(["ABCDEF", "GHIJK"]);
    const measured = measureUiText("Hello world", 16, true, 72);
    expect(measured.width).toBe(5 * 12);
    expect(measured.height).toBe(2 * 20);

    const backend = new HeadlessRenderBackend();
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, backend)
      .use(RenderFeature)
      .use(UiFeature);

    game.start();

    const container = game.world.spawn(
      UiNode({ width: 92, padding: uiEdges(10), direction: "column" })
    );
    // innerWidth = 92 - 20 = 72 => wraps "Hello world" into 2 lines (height = 40)
    const label = game.world.spawn(
      ChildOf(container),
      UiNode({}),
      UiText({ text: "Hello world", fontSize: 16, color: Color.white(), wrap: true })
    );

    game.frame(1 / 60);

    const labelL = game.world.get(label, ComputedLayout)!;
    expect(labelL.width).toBe(72);
    expect(labelL.height).toBe(40);

    const textBatch = backend.lastPacket!.uiBatches.find(b => b.textureId === BUILTIN_FONT_TEX_ID);
    expect(textBatch).toBeDefined();
    // 10 non-space glyphs ("Hello" + "world") across 2 distinct Y rows
    expect(textBatch!.vertices.length).toBe(10 * 48);
    const rowYs = new Set<number>();
    for(let i = 0; i < textBatch!.vertices.length; i += 48) {
      rowYs.add(textBatch!.vertices[i + 1]!);
    }
    expect(rowYs.size).toBe(2);

    // Toggling wrap off invalidates layout back to single line (height = 20)
    game.world.get(label, UiText)!.wrap = false;
    game.frame(1 / 60);
    expect(game.world.get(label, ComputedLayout)!.height).toBe(20);

    // Wrapped text inside an explicit-width row item that shrinks via flexShrink re-measures height at shrunk width
    const shrinkRow = game.world.spawn(
      UiNode({ direction: "row", align: "start", width: 100 })
    );
    // 100px + 40px = 140px in 100px row -> scaled shrink: 100px shrinks to ~71.43px (5 chars/line at fontSize 16)
    const shrunkItem = game.world.spawn(
      ChildOf(shrinkRow),
      UiNode({ width: 100, flexShrink: 1 })
    );
    const shrunkText = game.world.spawn(
      ChildOf(shrunkItem),
      UiNode({}),
      UiText({ text: "alpha beta gamma", fontSize: 16, color: Color.white(), wrap: true })
    );
    game.world.spawn(
      ChildOf(shrinkRow),
      UiNode({ width: 40, height: 20, flexShrink: 1 })
    );

    game.frame(1 / 60);

    const itemL = game.world.get(shrunkItem, ComputedLayout)!;
    const textL = game.world.get(shrunkText, ComputedLayout)!;
    const expectedH = measureUiText("alpha beta gamma", 16, true, itemL.width).height;
    expect(itemL.width).toBeCloseTo(100 - (40 * 100) / 140, 2);
    expect(expectedH).toBe(60);
    expect(itemL.height).toBe(expectedH);
    expect(textL.height).toBe(expectedH);
  });

  it("invalidates focus on despawn, hide, non-focusable transition, and empty-space click", () => {
    const focusEvents: Array<{ prev: number | null, cur: number | null }> = [];
    const clicks: number[] = [];

    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, new HeadlessRenderBackend())
      .use(RenderFeature)
      .use(UiFeature)
      .addSystem(
        Update,
        system({ f: read(FocusChanged), c: read(Click) }, ({ f, c }) => {
          for(const ev of f.read()) focusEvents.push({ prev: ev.previous, cur: ev.current });
          for(const ev of c.read()) clicks.push(ev.entity);
        })
      );

    game.start();

    const btn1 = game.world.spawn(
      UiNode({ width: 100, height: 40, left: 10, top: 10 }),
      Interaction()
    );
    const btn2 = game.world.spawn(
      UiNode({ width: 100, height: 40, left: 10, top: 70 }),
      Interaction()
    );
    const btn3 = game.world.spawn(
      UiNode({ width: 100, height: 40, left: 10, top: 130 }),
      Interaction()
    );

    const platform = game.world.requireResource(PlatformResource);
    const focusState = game.world.requireResource(UiFocusState);

    // Frame 1: initial layout
    game.frame(1 / 60);

    // Focus btn1 by clicking it
    platform.input.push({ kind: "mouseMove", x: 30, y: 25, deltaX: 30, deltaY: 25 });
    platform.input.push({ kind: "mouseButtonDown", button: MouseButton.Left });
    game.frame(1 / 60);
    platform.input.push({ kind: "mouseButtonUp", button: MouseButton.Left });
    game.frame(1 / 60);
    expect(focusState.focused).toBe(btn1);

    // 1. Clicking empty space blurs btn1
    platform.input.push({ kind: "mouseMove", x: 500, y: 500, deltaX: 470, deltaY: 475 });
    platform.input.push({ kind: "mouseButtonDown", button: MouseButton.Left });
    game.frame(1 / 60);
    platform.input.push({ kind: "mouseButtonUp", button: MouseButton.Left });
    game.frame(1 / 60);
    expect(focusState.focused).toBeNull();
    expect(game.world.get(btn1, Interaction)!.focused).toBe(false);
    expect(focusEvents[focusEvents.length - 1]).toEqual({ prev: btn1, cur: null });

    // Focus btn1 again via Tab, then hide it (display: "none")
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.Tab, keyCode: "Tab" });
    game.frame(1 / 60);
    platform.input.push({ kind: "keyUp", scanCode: ScanCode.Tab, keyCode: "Tab" });
    expect(focusState.focused).toBe(btn1);

    // 2. Hiding focused entity clears focus and emits FocusChanged
    game.world.get(btn1, UiNode)!.display = "none";
    game.frame(1 / 60); // PostUpdate updates ComputedLayout.visible = false
    game.frame(1 / 60); // PreUpdate detects !snap.visible
    expect(focusState.focused).toBeNull();
    expect(focusEvents[focusEvents.length - 1]).toEqual({ prev: btn1, cur: null });

    // Focus btn2 via Tab, then set focusable = false
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.Tab, keyCode: "Tab" });
    game.frame(1 / 60);
    platform.input.push({ kind: "keyUp", scanCode: ScanCode.Tab, keyCode: "Tab" });
    expect(focusState.focused).toBe(btn2);

    // 3. Non-focusable transition clears focus and emits FocusChanged
    game.world.get(btn2, Interaction)!.focusable = false;
    game.frame(1 / 60);
    expect(focusState.focused).toBeNull();
    expect(game.world.get(btn2, Interaction)!.focused).toBe(false);
    expect(focusEvents[focusEvents.length - 1]).toEqual({ prev: btn2, cur: null });

    // Focus btn3 via Tab, then despawn it while btn1/btn2 still exist
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.Tab, keyCode: "Tab" });
    game.frame(1 / 60);
    platform.input.push({ kind: "keyUp", scanCode: ScanCode.Tab, keyCode: "Tab" });
    expect(focusState.focused).toBe(btn3);

    // 4. Despawning focused entity clears focus and blocks Enter activation
    const clicksBefore = clicks.length;
    game.world.despawn(btn3);
    platform.input.push({ kind: "keyDown", scanCode: ScanCode.Enter, keyCode: "Enter" });
    game.frame(1 / 60);
    expect(focusState.focused).toBeNull();
    expect(focusEvents[focusEvents.length - 1]).toEqual({ prev: btn3, cur: null });
    expect(clicks.length).toBe(clicksBefore);
  });

  it("fixes flexShrink scaling/min clamping, padded percentages, absolute margins, and root stretch", () => {
    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, new HeadlessRenderBackend())
      .use(RenderFeature)
      .use(UiFeature);

    game.start();

    // 1. Scaled flexShrink + minWidth clamping with redistribution
    const shrinkRow = game.world.spawn(
      UiNode({ direction: "row", width: 200, height: 50 })
    );
    // Base sizes 200 + 100 = 300 in 200px container (deficit 100).
    // Scaled shrink: 200 vs 100 => A wants to shrink 66.67 (clamped at minWidth 160, removes 40),
    // remaining deficit 60 goes to B => B becomes 40.
    const shrinkA = game.world.spawn(
      ChildOf(shrinkRow),
      UiNode({ width: 200, minWidth: 160, height: 50, flexShrink: 1 })
    );
    const shrinkB = game.world.spawn(
      ChildOf(shrinkRow),
      UiNode({ width: 100, minWidth: 0, height: 50, flexShrink: 1 })
    );

    // 2. Padded container percentage measurement in measureIntrinsic
    const outer = game.world.spawn(
      UiNode({ direction: "row", width: 300, height: 100 })
    );
    const paddedAuto = game.world.spawn(
      ChildOf(outer),
      UiNode({ padding: uiEdges(10, 20), height: 80 })
    );
    // paddedAuto has availW = 300, padH = 40 => childAvailW = 260; 50% child = 130 => paddedAuto width = 170
    const pctChild = game.world.spawn(
      ChildOf(paddedAuto),
      UiNode({ width: "50%", height: 20 })
    );

    // 3. Absolute positioning with left + right / top + bottom subtracts margins
    const absParent = game.world.spawn(
      UiNode({ width: 400, height: 200 })
    );
    const absChild = game.world.spawn(
      ChildOf(absParent),
      UiNode({
        positionType: "absolute",
        left: 10,
        right: 20,
        top: 5,
        bottom: 15,
        margin: uiEdges(4, 8, 6, 12)
      })
    );

    // 4. Root node stretching with left + right / top + bottom + margins
    const stretchedRoot = game.world.spawn(
      UiNode({
        left: 20,
        right: 30,
        top: 10,
        bottom: 40,
        margin: uiEdges(5, 10, 5, 10)
      })
    );

    game.frame(1 / 60);

    expect(game.world.get(shrinkA, ComputedLayout)!.width).toBeCloseTo(160, 3);
    expect(game.world.get(shrinkB, ComputedLayout)!.width).toBeCloseTo(40, 3);

    expect(game.world.get(paddedAuto, ComputedLayout)!.width).toBeCloseTo(170, 3);
    expect(game.world.get(pctChild, ComputedLayout)!.width).toBeCloseTo(65, 3); // 50% of paddedAuto's innerW (130)

    const absL = game.world.get(absChild, ComputedLayout)!;
    expect(absL.x).toBe(22); // 10 + 12
    expect(absL.y).toBe(9); // 5 + 4
    expect(absL.width).toBe(350); // 400 - 10 - 20 - 12 - 8
    expect(absL.height).toBe(170); // 200 - 5 - 15 - 4 - 6

    const platform = game.world.requireResource(PlatformResource);
    const vw = platform.windowing.width;
    const vh = platform.windowing.height;
    const rootL = game.world.get(stretchedRoot, ComputedLayout)!;
    expect(rootL.x).toBe(30); // 20 + 10
    expect(rootL.y).toBe(15); // 10 + 5
    expect(rootL.width).toBe(vw - 20 - 30 - 20);
    expect(rootL.height).toBe(vh - 10 - 40 - 10);
  });

  it("re-uploads built-in font atlas on RenderBackend swap and only marks changed ComputedLayout", () => {
    const backend1 = new HeadlessRenderBackend();
    const backend2 = new HeadlessRenderBackend();
    const changedPerFrame: number[][] = [];

    const game = createGame()
      .use(TransformFeature)
      .use(AssetFeature)
      .use(InputFeature)
      .insertResource(RenderBackendResource, backend1)
      .use(RenderFeature)
      .use(UiFeature)
      .addSystem(
        Update,
        system(
          { q: query({ layout: ComputedLayout }).where(changed(ComputedLayout)) },
          ({ q }) => {
            const list: number[] = [];
            for(const [e] of q) list.push(e);
            changedPerFrame.push(list);
          }
        )
      );

    game.start();

    const staticNode = game.world.spawn(
      UiNode({ left: 10, top: 10, width: 100, height: 30 }),
      UiText({ text: "Static", fontSize: 16, color: Color.white() })
    );
    const dynamicNode = game.world.spawn(
      UiNode({ left: 10, top: 60, width: 100, height: 30 }),
      BackgroundColor({ color: Color.white() })
    );

    // Frame 1: initial layout uploads font to backend1
    game.frame(1 / 60);
    expect(backend1.uploadedTextures.has(BUILTIN_FONT_TEX_ID)).toBe(true);
    expect(backend2.uploadedTextures.has(BUILTIN_FONT_TEX_ID)).toBe(false);

    // Frame 2: swap RenderBackendResource without changing any UI nodes -> font uploaded to backend2
    game.world.insertResource(RenderBackendResource, backend2);
    game.frame(1 / 60);
    expect(backend2.uploadedTextures.has(BUILTIN_FONT_TEX_ID)).toBe(true);

    // Frame 3: mutate only dynamicNode width -> layout runs, but only dynamicNode's ComputedLayout changes
    game.world.get(dynamicNode, UiNode)!.width = 180;
    game.frame(1 / 60);

    // Frame 4: Update sees changes from Frame 3's PostUpdate
    changedPerFrame.length = 0;
    game.frame(1 / 60);
    expect(changedPerFrame[0]).toEqual([dynamicNode]);
    expect(changedPerFrame[0]).not.toContain(staticNode);
  });
});
