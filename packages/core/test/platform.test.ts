import { describe, expect, it } from "bun:test";
import { createGame, fiber, mountNativeApp, system, Update } from "../src/app/index.ts";
import { mut } from "../src/ecs/index.ts";
import { Gamepads, InputFeature, TextInput } from "../src/input/index.ts";
import {
  ABI_VERSION,
  AppLifecyclePhase,
  assertSafePath,
  createHeadlessPlatform,
  createHttpBridge,
  createRuntimePlatform,
  CursorMode,
  decodeGamepadAxisRecord,
  decodeKeyEventRecord,
  decodeMouseMoveRecord,
  decodeUtf8Fallback,
  encodeGamepadAxisRecord,
  encodeKeyEventRecord,
  encodeMouseMoveRecord,
  encodeUtf8Fallback,
  GamepadAxisRecordSize,
  KeyEventRecordSize,
  MemoryFilesystem,
  MockHttp,
  MouseMoveRecordSize,
  PlatformEventKind,
  PlatformResource,
  type NativeHostGlobal,
  type NativeHostHttpCompletion,
  type NativeHostHttpRequestInit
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

  it("encodes and decodes full RFC 3629 UTF-8 in the QuickJS-ng fallback without TextEncoder/TextDecoder", () => {
    const samples = [
      "",
      "Hello, ASCII 123!",
      "Café résumé naïve — Привет мир",
      "日本語テスト € ™ ∑",
      "Emoji 🚀🎮✨ Musical 𝄞 Family 👨‍👩‍👧‍👦",
      "Mixed: a\u0080\u07ff\u0800\uffff\u{10000}\u{1f680}\u{10ffff}",
      "Long🚀日本語".repeat(3000)
    ];

    const nativeEnc = new TextEncoder();
    const nativeDec = new TextDecoder();

    for(const sample of samples) {
      const encoded = encodeUtf8Fallback(sample);
      const expected = nativeEnc.encode(sample);
      expect(encoded).toEqual(expected);
      expect(decodeUtf8Fallback(encoded)).toBe(sample);
      expect(decodeUtf8Fallback(encoded)).toBe(nativeDec.decode(encoded));
    }

    // Leading UTF-8 BOM stripped to match WHATWG TextDecoder
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]);
    expect(decodeUtf8Fallback(withBom)).toBe("hi");

    // Unpaired surrogates encode to U+FFFD (EF BF BD)
    const loneHigh = encodeUtf8Fallback("\ud800A");
    expect(loneHigh).toEqual(new Uint8Array([0xef, 0xbf, 0xbd, 0x41]));
    const loneLow = encodeUtf8Fallback("B\udc00");
    expect(loneLow).toEqual(new Uint8Array([0x42, 0xef, 0xbf, 0xbd]));

    // Invalid UTF-8 byte sequences produce U+FFFD per WHATWG maximal subpart rule
    const invalidSeqs = [
      new Uint8Array([0xc0, 0x80]), // overlong NUL
      new Uint8Array([0xe0, 0x80, 0xaf]), // overlong '/'
      new Uint8Array([0xed, 0xa0, 0x80]), // UTF-16 surrogate U+D800
      new Uint8Array([0xf0, 0x80, 0x80, 0xaf]), // overlong 4-byte
      new Uint8Array([0xf4, 0x90, 0x80, 0x80]), // > U+10FFFF
      new Uint8Array([0x80, 0xbf, 0xff]), // stray continuations & invalid byte
      new Uint8Array([0xe2, 0x82]), // truncated 3-byte
      new Uint8Array([0xf0, 0x9f, 0x9a]) // truncated 4-byte
    ];
    for(const seq of invalidSeqs) {
      expect(decodeUtf8Fallback(seq)).toBe(nativeDec.decode(seq));
    }
  });

  it("sandboxes MemoryFilesystem paths including null bytes, drive prefixes, and double-dot filenames", async () => {
    const fs = new MemoryFilesystem({ "levels/1.txt": "hello", "sprites/hero..2.png": "ok" });

    expect(await fs.assetExists("levels/1.txt")).toBe(true);
    expect(await fs.readAssetText("levels/1.txt")).toBe("hello");
    expect(await fs.readAssetText("sprites/hero..2.png")).toBe("ok");

    await fs.writeSaveText("slot1/save.json", "{\"hp\":100,\"emoji\":\"🚀\"}");
    expect(await fs.readSaveText("slot1/save.json")).toBe("{\"hp\":100,\"emoji\":\"🚀\"}");

    await expect(fs.readAssetText("../secret.txt")).rejects.toThrow(/unsafe sandbox path/);
    await expect(fs.readSaveText("/etc/passwd")).rejects.toThrow(/unsafe sandbox path/);
    expect(() => assertSafePath("foo\0bar.txt")).toThrow(/unsafe sandbox path/);
    expect(() => assertSafePath("C:foo.txt")).toThrow(/unsafe sandbox path/);
    expect(() => assertSafePath("C:/Windows/win.ini")).toThrow(/unsafe sandbox path/);
    expect(() => assertSafePath("d:\\secret.bin")).toThrow(/unsafe sandbox path/);
    expect(() => assertSafePath("\\\\server\\share")).toThrow(/unsafe sandbox path/);
    expect(assertSafePath("sprites/hero..2.png")).toBe("sprites/hero..2.png");
  });

  it("supports PlatformHttp fetch bridge with AbortSignal, malformed completion rejection, and bounded MockHttp cancellations", async () => {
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
    game.frame(0.016);
    game.frame(0.016);
    await Promise.resolve();
    game.frame(0.016);
    await Promise.resolve();
    game.frame(0.016);

    expect(received).toEqual(["v1", "v2"]);

    // Verify AbortSignal cancellation and bounded MockHttp.cancelled
    for(let i = 0; i < 400; i++) {
      const controller = new AbortController();
      const p = bridge.fetch("https://api.test/news", { signal: controller.signal });
      controller.abort();
      await expect(p).rejects.toThrow(/aborted/);
    }
    expect(http.cancelledCount).toBe(0);
    expect(http.poll()).toEqual([]);

    // Cancelling already-polled request IDs must not accumulate in MockHttp.cancelled
    const completedId = http.request({ url: "https://api.test/news" });
    expect(http.poll().length).toBe(1);
    for(let i = 0; i < 500; i++) {
      http.cancel(completedId);
    }
    expect(http.cancelledCount).toBe(0);

    // Malformed completion (neither error nor response) must reject instead of hanging forever
    const malformedBridge = createHttpBridge({
      request() { return 42; },
      poll() { return [{ requestId: 42 }]; },
      cancel() {}
    });
    const malformedPromise = malformedBridge.fetch("https://api.test/malformed");
    malformedBridge.pump();
    await expect(malformedPromise).rejects.toThrow(/missing response and error/);
    expect(malformedBridge.pendingCount).toBe(0);

    const plat = createHeadlessPlatform();
    expect(plat.application.quitRequested).toBe(false);
    plat.application.requestQuit();
    expect(plat.application.quitRequested).toBe(true);
  });

  it("validates ABI version, forwards HTTP metadata/body, and wires cursor/HiDPI/rumble/textInput in createRuntimePlatform", async () => {
    const globalHolder = globalThis as { __partsAndPatternsHost?: NativeHostGlobal };
    const prevHost = globalHolder.__partsAndPatternsHost;

    try {
      // 1. ABI mismatch fails fast
      globalHolder.__partsAndPatternsHost = {
        abiVersion: ABI_VERSION + 99,
        jsRuntime: "quickjs-ng",
        fs: {
          readAssetBytes: () => new Uint8Array(0),
          readAssetText: () => "",
          assetExists: () => false,
          readSaveBytes: () => new Uint8Array(0),
          writeSaveBytes: () => {}
        },
        sumFloat32Buffer: () => 0
      };
      expect(() => createRuntimePlatform()).toThrow(/ABI version mismatch/);

      // 2. Valid native host wiring
      const recordedRequests: Array<{ method: string, url: string, options?: NativeHostHttpRequestInit }> = [];
      const pendingCompletions: NativeHostHttpCompletion[] = [];
      const cursorCalls: number[] = [];
      const rumbleCalls: Array<[number, number, number, number]> = [];
      const textInputCalls: boolean[] = [];

      globalHolder.__partsAndPatternsHost = {
        abiVersion: ABI_VERSION,
        jsRuntime: "quickjs-ng",
        sdlVersion: "3.4.22",
        fs: {
          readAssetBytes: () => new Uint8Array(0),
          readAssetText: () => "",
          assetExists: () => false,
          readSaveBytes: () => new Uint8Array(0),
          writeSaveBytes: () => {}
        },
        http: {
          request(method, url, options) {
            recordedRequests.push({ method, url, options });
            pendingCompletions.push({
              requestId: 7,
              status: 201,
              statusText: "Created",
              headers: { "content-type": "application/json", "x-echo": "ok" },
              body: encodeUtf8Fallback("{\"ok\":true,\"icon\":\"🚀\"}")
            });
            return 7;
          },
          poll() {
            return pendingCompletions.splice(0, pendingCompletions.length);
          },
          cancel() {}
        },
        getWindowSize: () => ({ width: 800, height: 600 }),
        getWindowMetrics: () => ({
          logicalWidth: 800,
          logicalHeight: 600,
          pixelWidth: 1600,
          pixelHeight: 1200,
          dpiScale: 2,
          displayScale: 2
        }),
        getCursorMode: () => CursorMode.Visible,
        setCursorMode(mode) {
          cursorCalls.push(mode);
          return true;
        },
        rumbleGamepad(id, low, high, dur) {
          rumbleCalls.push([id, low, high, dur]);
          return true;
        },
        setTextInputEnabled(enabled) {
          textInputCalls.push(enabled);
          return true;
        },
        sumFloat32Buffer: () => 0
      };

      const plat = createRuntimePlatform();
      expect(plat.windowing.width).toBe(800);
      expect(plat.windowing.height).toBe(600);
      expect(plat.presentation).toEqual({
        logicalWidth: 800,
        logicalHeight: 600,
        pixelWidth: 1600,
        pixelHeight: 1200,
        dpiScale: 2
      });

      plat.windowing.setCursorMode(CursorMode.Locked);
      expect(plat.windowing.cursorMode).toBe(CursorMode.Locked);
      expect(cursorCalls).toEqual([CursorMode.Locked]);

      // Verify NativeHostHttp forwards method, headers, body, and surfaces statusText/headers
      const fetchPromise = plat.httpBridge.fetch("http://127.0.0.1/items", {
        method: "POST",
        headers: { "X-Auth": "secret", "Content-Type": "application/json" },
        body: "{\"name\":\"🚀\"}",
        timeoutMs: 5000,
        maxResponseBytes: 4096
      });
      expect(recordedRequests.length).toBe(1);
      expect(recordedRequests[0]!.method).toBe("POST");
      expect(recordedRequests[0]!.options?.headers).toEqual({ "X-Auth": "secret", "Content-Type": "application/json" });
      expect(recordedRequests[0]!.options?.body).toEqual(encodeUtf8Fallback("{\"name\":\"🚀\"}"));
      expect(recordedRequests[0]!.options?.timeoutMs).toBe(5000);
      expect(recordedRequests[0]!.options?.maxResponseBytes).toBe(4096);

      plat.httpBridge.pump();
      const res = await fetchPromise;
      expect(res.status).toBe(201);
      expect(res.statusText).toBe("Created");
      expect(res.headers).toEqual({ "content-type": "application/json", "x-echo": "ok" });
      expect(await res.json<{ ok: boolean, icon: string }>()).toEqual({ ok: true, icon: "🚀" });

      // Verify mountNativeApp updates windowing/presentation/lifecycle and InputFeature flushes rumble + textInput
      const game = createGame({ mode: "test" })
        .insertResource(PlatformResource, plat)
        .use(InputFeature)
        .addSystem(Update, system({ gps: mut(Gamepads), txt: mut(TextInput) }, ({ gps, txt }) => {
          txt.enabled = true;
          gps.get(1)?.rumble(0.25, 0.75, 150);
        }));

      const hooks = mountNativeApp(game);
      hooks.onFrame(1 / 60, [
        { kind: "windowResized", width: 1024, height: 768, pixelWidth: 2048, pixelHeight: 1536, dpiScale: 2 },
        { kind: "windowFocus", focused: false },
        { kind: "lifecycle", phase: AppLifecyclePhase.Backgrounding },
        { kind: "gamepadConnected", gamepadId: 1, name: "TestPad" }
      ]);

      expect(plat.windowing.width).toBe(1024);
      expect(plat.windowing.height).toBe(768);
      expect(plat.windowing.focused).toBe(false);
      expect(plat.presentation.pixelWidth).toBe(2048);
      expect(plat.presentation.pixelHeight).toBe(1536);
      expect(plat.presentation.dpiScale).toBe(2);
      expect(plat.application.phase).toBe(AppLifecyclePhase.Backgrounding);
      expect(textInputCalls).toEqual([true]);
      expect(rumbleCalls).toEqual([[1, 0.25, 0.75, 150]]);
    } finally {
      if(prevHost === undefined) {
        delete globalHolder.__partsAndPatternsHost;
      } else {
        globalHolder.__partsAndPatternsHost = prevHost;
      }
    }
  });
});
