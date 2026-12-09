import { describe, expect, it } from "bun:test";
import { createGame, read, system, Update } from "../src/app/index.ts";
import { AssetFeature } from "../src/assets/index.ts";
import { InputFeature, MouseButton, ScanCode } from "../src/input/index.ts";
import { Color } from "../src/math/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import { HeadlessRenderBackend, RenderBackendResource, RenderFeature } from "../src/render/index.ts";
import { ChildOf, TransformFeature } from "../src/transform/index.ts";
import {
  BackgroundColor,
  Border,
  Click,
  ComputedLayout,
  FocusChanged,
  Interaction,
  PointerEnter,
  PointerLeave,
  uiEdges,
  UiNode,
  UiFeature,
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
});
