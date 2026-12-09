import { describe, expect, it } from "bun:test";
import { createGame, fiber, system, Update } from "../src/app/index.ts";
import {
  ABI_VERSION,
  createHeadlessPlatform,
  createHttpBridge,
  decodeGamepadAxisRecord,
  decodeKeyEventRecord,
  decodeMouseMoveRecord,
  encodeGamepadAxisRecord,
  encodeKeyEventRecord,
  encodeMouseMoveRecord,
  GamepadAxisRecordSize,
  KeyEventRecordSize,
  MemoryFilesystem,
  MockHttp,
  MouseMoveRecordSize,
  PlatformEventKind
} from "../src/platform/index.ts";

describe("partsandpatterns/platform", () => {
  it("encodes and decodes schema-generated ABI structs cleanly", () => {
    expect(ABI_VERSION).toBe(1);

    const buf = new ArrayBuffer(64);
    const dv = new DataView(buf);

    encodeKeyEventRecord(dv, 0, {
      kind: PlatformEventKind.KeyDown,
      scanCode: 4,
      keyCode: 97,
      modifiers: 1,
      repeat: 0
    });
    expect(decodeKeyEventRecord(dv, 0)).toEqual({
      kind: PlatformEventKind.KeyDown,
      scanCode: 4,
      keyCode: 97,
      modifiers: 1,
      repeat: 0
    });
    expect(KeyEventRecordSize).toBe(20);

    encodeMouseMoveRecord(dv, 20, { x: 120.5, y: 80.25, deltaX: -2.5, deltaY: 4.5 });
    expect(decodeMouseMoveRecord(dv, 20)).toEqual({ x: 120.5, y: 80.25, deltaX: -2.5, deltaY: 4.5 });
    expect(MouseMoveRecordSize).toBe(16);

    encodeGamepadAxisRecord(dv, 36, { gamepadId: 2, axis: 1, value: 0.75 });
    expect(decodeGamepadAxisRecord(dv, 36)).toEqual({ gamepadId: 2, axis: 1, value: 0.75 });
    expect(GamepadAxisRecordSize).toBe(12);
  });

  it("sandboxes MemoryFilesystem paths and supports asset & save I/O", async () => {
    const fs = new MemoryFilesystem({ "levels/1.txt": "hello" });

    expect(await fs.assetExists("levels/1.txt")).toBe(true);
    expect(await fs.readAssetText("levels/1.txt")).toBe("hello");

    await fs.writeSaveText("slot1/save.json", "{\"hp\":100}");
    expect(await fs.readSaveText("slot1/save.json")).toBe("{\"hp\":100}");

    await expect(fs.readAssetText("../secret.txt")).rejects.toThrow(/unsafe sandbox path/);
    await expect(fs.readSaveText("/etc/passwd")).rejects.toThrow(/unsafe sandbox path/);
  });

  it("supports PlatformHttp fetch bridge with AbortSignal and Fiber integration", async () => {
    const http = new MockHttp(req => {
      if(req.url === "https://api.test/news") {
        return { status: 200, body: { items: ["v1", "v2"] } };
      }
      return { status: 404, statusText: "Not Found", body: "nope" };
    });
    const bridge = createHttpBridge(http);

    let received: string[] = [];
    const game = createGame({ mode: "test" })
      .addSystem(Update, system({}, () => { bridge.pump(); }).named("pumpHttp"))
      .start();

    const loadNews = fiber(function* (ctx) {
      const res = yield* ctx.await(signal => bridge.fetch("https://api.test/news", { signal }));
      const data = yield* ctx.await(() => res.json<{ items: string[] }>());
      received = data.items;
    }, "loadNews");

    game.fibers.spawn(loadNews, { schedule: Update });
    game.frame(0.016); // frame 1: starts fiber -> issues request
    game.frame(0.016); // frame 2: Update pumps HTTP -> resolves fetch promise
    await Promise.resolve();
    game.frame(0.016); // frame 3: resumes fiber -> calls res.json()
    await Promise.resolve();
    game.frame(0.016); // frame 4: completes fiber

    expect(received).toEqual(["v1", "v2"]);

    // Verify AbortSignal cancellation
    const controller = new AbortController();
    const p = bridge.fetch("https://api.test/news", { signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toThrow(/aborted/);

    const plat = createHeadlessPlatform();
    expect(plat.application.quitRequested).toBe(false);
    plat.application.requestQuit();
    expect(plat.application.quitRequested).toBe(true);
  });
});
