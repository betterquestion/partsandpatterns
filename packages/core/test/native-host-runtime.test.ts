import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveNativeHostArtifact } from "../src/native/index.ts";

const repoRoot = resolve(import.meta.dir, "..", "..", "..");
const coreSrc = join(repoRoot, "packages", "core", "src");
const nativeIncludeDir = join(repoRoot, "packages", "native", "include");
const nativeGeneratedDir = join(repoRoot, "packages", "native", "generated");

function compileTestPlugin(cSource: string, outPath: string): void {
  const srcPath = `${outPath}.c`;
  writeFileSync(srcPath, cSource, "utf8");
  const cc = Bun.which("cc") ?? Bun.which("gcc") ?? Bun.which("clang");
  if(!cc) throw new Error("No C compiler found to build test plugin");
  const proc = Bun.spawnSync(
    [
      cc,
      "-std=c11",
      "-shared",
      "-fPIC",
      "-Wall",
      "-Wextra",
      `-I${nativeIncludeDir}`,
      `-I${nativeGeneratedDir}`,
      srcPath,
      "-o",
      outPath
    ],
    { stdout: "pipe", stderr: "pipe" }
  );
  if(proc.exitCode !== 0) {
    throw new Error(`Failed to compile test plugin:\n${proc.stderr.toString("utf8")}`);
  }
}

describe("native host runtime & bridge regressions (#2, #4, #20, #28)", () => {
  it("completes HTTP GET/POST/HEAD/headers/body/UTF-8, timeouts, size limits, >256 cancels, and concurrent FS+HTTP stress in --app mode", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "pp-http-app-"));

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if(url.pathname === "/echo") {
          const reqBody = await req.text();
          return new Response(
            JSON.stringify({
              method: req.method,
              auth: req.headers.get("x-test-token"),
              contentType: req.headers.get("content-type"),
              body: reqBody,
              greeting: "Hello 日本語 🚀"
            }),
            {
              status: 201,
              statusText: "Created",
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "X-Server-Reply": "echo-ok"
              }
            }
          );
        }
        if(url.pathname === "/redirect") {
          return new Response("redirecting", {
            status: 302,
            statusText: "Found",
            headers: { Location: "/redirect-target", "X-Redirect-Hop": "should-not-leak" }
          });
        }
        if(url.pathname === "/redirect-target") {
          const headers = new Headers();
          headers.append("X-Multi", "first");
          headers.append("X-Multi", "second");
          return new Response("redirect-final", {
            status: 200,
            statusText: "OK",
            headers
          });
        }
        if(url.pathname === "/binary") {
          const bytes = new Uint8Array(await req.arrayBuffer());
          return new Response(bytes, {
            status: 200,
            statusText: "OK",
            headers: { "Content-Type": "application/octet-stream" }
          });
        }
        if(url.pathname === "/head") {
          return new Response(null, {
            status: 200,
            statusText: "OK",
            headers: { "X-Head-Check": "yes", "Content-Length": "42" }
          });
        }
        if(url.pathname === "/large") {
          return new Response("A".repeat(4096), {
            status: 200,
            statusText: "OK",
            headers: { "Content-Type": "text/plain" }
          });
        }
        if(url.pathname === "/slow") {
          await Bun.sleep(2500);
          return new Response("too-late", { status: 200 });
        }
        if(url.pathname === "/fast") {
          return new Response(`fast-${url.searchParams.get("n") ?? "0"}`, {
            status: 200,
            headers: { "X-Fast": "1" }
          });
        }
        return new Response("not-found", { status: 404, statusText: "Not Found" });
      }
    });

    try {
      const assetsDir = join(tmp, "assets");
      const subDir = join(assetsDir, "nested-dir");
      mkdirSync(subDir, { recursive: true });
      writeFileSync(join(assetsDir, "utf8.txt"), "Café 日本語 🚀✨", "utf8");
      writeFileSync(join(assetsDir, "sprite..2.png"), "double-dot-ok", "utf8");
      for(let i = 0; i < 280; i++) {
        writeFileSync(join(assetsDir, `f-${i}.txt`), `val-${i}`, "utf8");
      }

      const baseUrl = `http://127.0.0.1:${server.port}`;
      const entryTs = join(tmp, "app.ts");
      const bundleJs = join(tmp, "app.bundle.js");

      writeFileSync(
        entryTs,
        `
import { createGame, mountNativeApp, Startup, system, Update } from "${join(coreSrc, "app", "index.ts")}";
import { getNativeHostGlobal, PlatformResource } from "${join(coreSrc, "platform", "index.ts")}";

const results: Record<string, unknown> = {
  noGlobalTextEncoder: typeof TextEncoder === "undefined",
  noGlobalTextDecoder: typeof TextDecoder === "undefined"
};

let finished = false;
let errorMsg: string | null = null;

async function runSuite(plat: PlatformResource) {
  const host = getNativeHostGlobal()!;

  // 1. UTF-8 fallback in QuickJS-ng for asset text and save text
  results.utf8Asset = await plat.fs.readAssetText("utf8.txt");
  results.doubleDotAsset = await plat.fs.readAssetText("sprite..2.png");
  await plat.fs.writeSaveText("roundtrip.txt", "Save 🌍 日本語 é");
  results.utf8Save = await plat.fs.readSaveText("roundtrip.txt");

  // 2. Directory read rejection & unsafe path rejection (null byte, drive letter)
  try {
    await plat.fs.readAssetBytes("nested-dir");
    results.dirReadRejected = false;
  } catch {
    results.dirReadRejected = true;
  }
  try {
    host.fs.readAssetBytes("nested-dir");
    results.syncDirReadRejected = false;
  } catch {
    results.syncDirReadRejected = true;
  }
  try {
    host.fs.readAssetBytes("foo\\0bar.txt");
    results.nulRejected = false;
  } catch {
    results.nulRejected = true;
  }
  try {
    host.fs.readAssetBytes("C:/Windows/win.ini");
    results.driveRejected = false;
  } catch {
    results.driveRejected = true;
  }

  // 3. Real HTTP POST with headers + UTF-8 body, HEAD, maxResponseBytes, timeout + non-blocking FS
  const postPromise = plat.httpBridge.fetch("${baseUrl}/echo", {
    method: "POST",
    headers: { "X-Test-Token": "tok-123", "Content-Type": "text/plain" },
    body: "payload 🚀 日本語"
  });
  const redirectPromise = plat.httpBridge.fetch("${baseUrl}/redirect");
  const binaryPromise = plat.httpBridge.fetch("${baseUrl}/binary", {
    method: "POST",
    body: new Uint8Array([0, 1, 2, 0, 255, 42])
  });
  const headPromise = plat.httpBridge.fetch("${baseUrl}/head", { method: "HEAD" });
  const tooLargePromise = plat.httpBridge.fetch("${baseUrl}/large", { maxResponseBytes: 512 });
  const slowTimeoutPromise = plat.httpBridge.fetch("${baseUrl}/slow", { timeoutMs: 250 });

  // CRLF header injection must be rejected cleanly
  try {
    host.http!.request("GET", "${baseUrl}/fast", { headers: { "X-Bad": "ok\\r\\nInjected: yes" } });
    results.crlfRejected = false;
  } catch {
    results.crlfRejected = true;
  }

  // While slow HTTP is in flight, >256 async FS reads must still complete without head-of-line blocking or g_done drops
  const fsPromises: Array<Promise<string>> = [];
  for(let i = 0; i < 280; i++) {
    fsPromises.push(plat.fs.readAssetText(\`f-\${i}.txt\`));
  }

  // Exercise >256 cancellations (300 cancels) to verify cancellation never saturates
  for(let i = 0; i < 300; i++) {
    const id = host.http!.request("GET", "${baseUrl}/slow", { timeoutMs: 3000 });
    host.http!.cancel(id);
  }
  // Follow-up fast HTTP requests after 300 cancels must all succeed
  const fastPromises: Array<Promise<string>> = [];
  for(let i = 0; i < 12; i++) {
    fastPromises.push(
      plat.httpBridge.fetch(\`${baseUrl}/fast?n=\${i}\`).then(r => r.text())
    );
  }

  const postRes = await postPromise;
  results.postStatus = postRes.status;
  results.postStatusText = postRes.statusText;
  results.postReplyHeader = postRes.headers["x-server-reply"];
  results.postJson = await postRes.json();

  const redirectRes = await redirectPromise;
  results.redirectStatus = redirectRes.status;
  results.redirectBody = await redirectRes.text();
  results.redirectMulti = redirectRes.headers["x-multi"];
  results.redirectHopLeaked = "x-redirect-hop" in redirectRes.headers;

  const binaryRes = await binaryPromise;
  results.binaryEcho = Array.from(new Uint8Array(await binaryRes.arrayBuffer()));

  const headRes = await headPromise;
  results.headStatus = headRes.status;
  results.headHeader = headRes.headers["x-head-check"];
  results.headBodyLen = (await headRes.arrayBuffer()).byteLength;

  try {
    await tooLargePromise;
    results.sizeLimitRejected = false;
  } catch (err) {
    results.sizeLimitRejected = String(err).includes("maximum size limit");
  }

  try {
    await slowTimeoutPromise;
    results.timeoutRejected = false;
  } catch (err) {
    results.timeoutRejected = true;
    results.timeoutError = String(err);
  }

  const fsTexts = await Promise.all(fsPromises);
  results.fsStressCount = fsTexts.length;
  results.fsStressMatches = fsTexts.every((v, idx) => v === \`val-\${idx}\`);

  const fastTexts = await Promise.all(fastPromises);
  results.fastStressCount = fastTexts.length;
  results.fastStressMatches = fastTexts.every((v, idx) => v === \`fast-\${idx}\`);

  finished = true;
  plat.application.requestQuit();
}

const game = createGame({ mode: "release" })
  .addSystem(Startup, system({ plat: PlatformResource }, ({ plat }) => {
    runSuite(plat).catch(err => {
      errorMsg = String(err);
      finished = true;
      plat.application.requestQuit();
    });
  }))
  .addSystem(Update, system({}, () => {}));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  console.log(JSON.stringify({ finished, errorMsg, results }));
};
`,
        "utf8"
      );

      const buildRes = await Bun.build({
        entrypoints: [entryTs],
        outdir: tmp,
        naming: "app.bundle.js",
        target: "browser",
        format: "iife"
      });
      expect(buildRes.success).toBe(true);

      const saveDir = join(tmp, "save");
      mkdirSync(saveDir, { recursive: true });

      const proc = Bun.spawn(
        [
          artifact.path,
          "--assets",
          assetsDir,
          "--save-dir",
          saveDir,
          "--width",
          "640",
          "--height",
          "480",
          "--frames",
          "2000",
          "--app",
          bundleJs
        ],
        {
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
        }
      );

      const [exitCode, stdoutText, stderrText] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text()
      ]);

      if(exitCode !== 0) {
        throw new Error(`Native --app HTTP/worker stress failed:\n${stderrText}`);
      }

      const out = JSON.parse(stdoutText.trim()) as {
        finished: boolean,
        errorMsg: string | null,
        results: Record<string, any>
      };
      expect(out.errorMsg).toBeNull();
      expect(out.finished).toBe(true);
      expect(out.results.noGlobalTextEncoder).toBe(true);
      expect(out.results.noGlobalTextDecoder).toBe(true);
      expect(out.results.utf8Asset).toBe("Café 日本語 🚀✨");
      expect(out.results.doubleDotAsset).toBe("double-dot-ok");
      expect(out.results.utf8Save).toBe("Save 🌍 日本語 é");
      expect(out.results.dirReadRejected).toBe(true);
      expect(out.results.syncDirReadRejected).toBe(true);
      expect(out.results.nulRejected).toBe(true);
      expect(out.results.driveRejected).toBe(true);
      expect(out.results.postStatus).toBe(201);
      expect(out.results.postStatusText).toBe("Created");
      expect(out.results.postReplyHeader).toBe("echo-ok");
      expect(out.results.postJson).toEqual({
        method: "POST",
        auth: "tok-123",
        contentType: "text/plain",
        body: "payload 🚀 日本語",
        greeting: "Hello 日本語 🚀"
      });
      expect(out.results.crlfRejected).toBe(true);
      expect(out.results.redirectStatus).toBe(200);
      expect(out.results.redirectBody).toBe("redirect-final");
      expect(out.results.redirectMulti).toBe("first, second");
      expect(out.results.redirectHopLeaked).toBe(false);
      expect(out.results.binaryEcho).toEqual([0, 1, 2, 0, 255, 42]);
      expect(out.results.headStatus).toBe(200);
      expect(out.results.headHeader).toBe("yes");
      expect(out.results.headBodyLen).toBe(0);
      expect(out.results.sizeLimitRejected).toBe(true);
      expect(out.results.timeoutRejected).toBe(true);
      expect(out.results.fsStressCount).toBe(280);
      expect(out.results.fsStressMatches).toBe(true);
      expect(out.results.fastStressCount).toBe(12);
      expect(out.results.fastStressMatches).toBe(true);
    } finally {
      server.stop(true);
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves HTTP completions in --run script mode while pumping async FS reads", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "pp-http-script-"));

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response("script-mode-http-ok", {
          status: 200,
          statusText: "OK",
          headers: { "X-Mode": "script" }
        });
      }
    });

    try {
      const assetsDir = join(tmp, "assets");
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, "a.txt"), "fs-ok", "utf8");

      const scriptPath = join(tmp, "script.js");
      writeFileSync(
        scriptPath,
        `
const host = globalThis.__partsAndPatternsHost;
const reqId = host.http.request("GET", "http://127.0.0.1:${server.port}/ping");
const fsPromise = host.fs.readAssetBytesAsync("a.txt");
fsPromise.then(bytes => {
  // Poll until HTTP arrives; FS completion pumping in script mode must NEVER have discarded it
  let item = null;
  for(let i = 0; i < 500000 && !item; i++) {
    const batch = host.http.poll();
    for(let j = 0; j < batch.length; j++) {
      if(batch[j].requestId === reqId) item = batch[j];
    }
  }
  const bodyStr = item && item.body ? Array.from(item.body).map(b => String.fromCharCode(b)).join("") : "";
  console.log(JSON.stringify({
    fsLen: bytes.length,
    httpStatus: item ? item.status : null,
    httpHeader: item && item.headers ? item.headers["x-mode"] : null,
    httpBody: bodyStr
  }));
});
`,
        "utf8"
      );

      const proc = Bun.spawn(
        [artifact.path, "--assets", assetsDir, "--run", scriptPath],
        { stdout: "pipe", stderr: "pipe" }
      );
      const [exitCode, stdoutText, stderrText] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text()
      ]);
      if(exitCode !== 0) {
        throw new Error(`Script mode HTTP check failed:\n${stderrText}`);
      }
      const out = JSON.parse(stdoutText.trim()) as {
        fsLen: number,
        httpStatus: number,
        httpHeader: string,
        httpBody: string
      };
      expect(out).toEqual({
        fsLen: 5,
        httpStatus: 200,
        httpHeader: "script",
        httpBody: "script-mode-http-ok"
      });
    } finally {
      server.stop(true);
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("propagates QuickJS exceptions cleanly across all TypedArray and numeric host bindings without leaking pending exceptions", () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "pp-qjs-exc-"));

    try {
      const scriptPath = join(tmp, "exc-check.js");
      writeFileSync(
        scriptPath,
        `
const host = globalThis.__partsAndPatternsHost;
const badNum = { valueOf() { throw new RangeError("bad-num"); } };
const f32 = new Float32Array(16);
const u32 = new Uint32Array(3);
const u8 = new Uint8Array(16);
const i16 = new Int16Array(16);

const cases = [
  ["sumFloat32Buffer wrong type", () => host.sumFloat32Buffer(u8)],
  ["sumFloat32Buffer non-typedarray", () => host.sumFloat32Buffer(123)],
  ["gpu.uploadShader wrong layout", () => host.gpu.uploadShader(f32, u8, u8)],
  ["gpu.uploadShader wrong vertex code", () => host.gpu.uploadShader(u32, u8, f32)],
  ["gpu.drawCustom wrong model", () => host.gpu.drawCustom(u32, u8, u32)],
  ["gpu.dispatchCompute wrong params", () => host.gpu.dispatchCompute(u32, f32)],
  ["gpu.uploadStorage wrong bytes", () => host.gpu.uploadStorage(1, f32)],
  ["gpu.deleteStorage bad id", () => host.gpu.deleteStorage(badNum)],
  ["gpu.deleteShader bad id", () => host.gpu.deleteShader(badNum)],
  ["gpu.uploadMesh wrong verts", () => host.gpu.uploadMesh(1, i16, u32)],
  ["gpu.uploadMesh wrong indices", () => host.gpu.uploadMesh(1, f32, u8)],
  ["gpu.uploadTexture wrong pixels", () => host.gpu.uploadTexture(1, 2, 2, f32)],
  ["gpu.beginFrame bad float", () => host.gpu.beginFrame(badNum, 0, 0, 1, f32, f32, f32, f32)],
  ["gpu.beginFrame wrong buffer", () => host.gpu.beginFrame(0, 0, 0, 1, u8, f32, f32, f32)],
  ["gpu.drawMesh bad texId", () => host.gpu.drawMesh(1, f32, f32, badNum, false)],
  ["gpu.drawMesh wrong model", () => host.gpu.drawMesh(1, u32, f32)],
  ["gpu.drawGizmoLines wrong buffer", () => host.gpu.drawGizmoLines(u8)],
  ["gpu.drawUiQuads bad texId", () => host.gpu.drawUiQuads(f32, badNum)],
  ["gpu.drawUiQuads wrong buffer", () => host.gpu.drawUiQuads(i16)],
  ["audio.uploadClip bad rate", () => host.audio.uploadClip(1, f32, badNum, 1)],
  ["audio.uploadClip wrong samples", () => host.audio.uploadClip(1, u8, 48000, 1)],
  ["audio.play bad volume", () => host.audio.play(1, 1, badNum, 1, 0, false)],
  ["audio.updateVoice bad pan", () => host.audio.updateVoice(1, 1, 1, badNum)],
  ["audio.isPlaying bad id", () => host.audio.isPlaying(badNum)],
  ["audio.stop bad id", () => host.audio.stop(badNum)],
  ["image.decode wrong type", () => host.image.decode(f32)],
  ["gltf.parseMesh bad index", () => host.gltf.parseMesh(u8, badNum)],
  ["gltf.parseMesh wrong type", () => host.gltf.parseMesh(f32, 0)],
  ["addons.invoke invalid inBuf", () => host.addons.invoke("missing", 1, 42, null)],
  ["http.cancel bad id", () => host.http.cancel(badNum)],
  ["setCursorMode out of range", () => host.setCursorMode(99)],
  ["rumbleGamepad bad id", () => host.rumbleGamepad(badNum, 0.5, 0.5, 100)]
];

if(typeof ArrayBuffer.prototype.transfer === "function") {
  const detachedSrc = new Float32Array([1, 2, 3, 4]);
  detachedSrc.buffer.transfer();
  cases.push(["sumFloat32Buffer detached buffer", () => host.sumFloat32Buffer(detachedSrc)]);
}

const slicedBuf = new Float32Array([10, 20, 30, 40]).subarray(1, 3);
const slicedSum = host.sumFloat32Buffer(slicedBuf);
const zeroSum = host.sumFloat32Buffer(new Float32Array(0));
if(slicedSum !== 50 || zeroSum !== 0) {
  throw new Error("Unexpected sliced/empty Float32Array sum: " + slicedSum + ", " + zeroSum);
}

const results = [];
for(const [name, fn] of cases) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  // Verify NO leaked pending exception corrupts a subsequent valid call
  const cleanFollowup = host.sumFloat32Buffer(new Float32Array([1, 2, 3])) === 6;
  results.push({ name, threw, cleanFollowup });
}
console.log(JSON.stringify(results));
`,
        "utf8"
      );

      const proc = Bun.spawnSync([artifact.path, "--run", scriptPath], { stdout: "pipe", stderr: "pipe" });
      if(proc.exitCode !== 0) {
        throw new Error(`Exception safety script failed:\n${proc.stderr.toString("utf8")}`);
      }
      const results = JSON.parse(proc.stdout.toString("utf8").trim()) as Array<{
        name: string,
        threw: boolean,
        cleanFollowup: boolean
      }>;
      for(const r of results) {
        expect(r.threw, `Expected throw for: ${r.name}`).toBe(true);
        expect(r.cleanFollowup, `Pending exception leaked after: ${r.name}`).toBe(true);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces plugin loader rollback on failed init, rejects duplicate/oversized addon names, and clamps written <= out_cap", () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "pp-plugin-"));

    try {
      const rollbackMarker = join(tmp, "rollback-shutdown.txt");
      const unloadMarker = join(tmp, "clean-shutdown.txt");
      const failingPluginPath = join(tmp, "libfailing_plugin.so");
      const diagPluginPath = join(tmp, "libdiag_plugin.so");

      // Plugin 1: registers a capability + addon with shutdown marker, then returns -1
      compileTestPlugin(
        `
#include "parts_and_patterns_plugin_abi.h"
#include <stdio.h>
#include <string.h>

static int dummy_vtable = 1234;

static int fail_invoke(void *ud, uint32_t op, const uint8_t *in_b, size_t in_l, uint8_t *out_b, size_t out_c, size_t *out_l) {
  (void)ud; (void)op; (void)in_b; (void)in_l; (void)out_b; (void)out_c;
  if (out_l) *out_l = 0;
  return 0;
}

static void fail_shutdown(void *ud) {
  (void)ud;
  FILE *f = fopen("${rollbackMarker.replaceAll("\\", "\\\\")}", "wb");
  if (f) {
    fputs("rolled-back-before-unload", f);
    fclose(f);
  }
}

int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
  api->register_capability(PARTS_AND_PATTERNS_CAP_PHYSICS2D, &dummy_vtable);
  api->register_js_addon("temp-fail-addon", fail_invoke, fail_shutdown, NULL);
  return -1;
}
`,
        failingPluginPath
      );

      // Plugin 2: verifies duplicate rejection (-3), long name rejection (-4), written > out_cap clamping, and clean unload shutdown
      compileTestPlugin(
        `
#include "parts_and_patterns_plugin_abi.h"
#include <stdio.h>
#include <string.h>

static int g_dup_rc = 0;
static int g_long_rc = 0;

static int diag_invoke(void *ud, uint32_t op, const uint8_t *in_b, size_t in_l, uint8_t *out_b, size_t out_c, size_t *out_l) {
  (void)ud; (void)in_b; (void)in_l;
  if (op == 1) {
    /* Return diagnostic registration codes as two int32s */
    if (out_c >= 8 && out_b) {
      memcpy(out_b, &g_dup_rc, 4);
      memcpy(out_b + 4, &g_long_rc, 4);
      *out_l = 8;
      return 0;
    }
    return -1;
  }
  if (op == 2) {
    /* Deliberately report written > out_cap to test clamping */
    if (out_c > 0 && out_b) memset(out_b, 0x5A, out_c);
    *out_l = out_c + 128;
    return 0;
  }
  return -2;
}

static void diag_shutdown(void *ud) {
  (void)ud;
  FILE *f = fopen("${unloadMarker.replaceAll("\\", "\\\\")}", "wb");
  if (f) {
    fputs("clean-unload", f);
    fclose(f);
  }
}

int parts_and_patterns_plugin_init_v1(const PartsAndPatternsHostApi *api) {
  int rc1 = api->register_js_addon("diag-addon", diag_invoke, diag_shutdown, NULL);
  if (rc1 != 0) return -10;
  g_dup_rc = api->register_js_addon("diag-addon", diag_invoke, diag_shutdown, NULL);
  g_long_rc = api->register_js_addon(
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    diag_invoke,
    diag_shutdown,
    NULL
  );
  return 0;
}
`,
        diagPluginPath
      );

      // Failing plugin must fail cleanly and invoke rollback shutdown BEFORE unload (no crash / UAF)
      const failProc = Bun.spawnSync(
        [artifact.path, "--plugin", diagPluginPath, "--plugin", failingPluginPath, "--eval", "console.log('unreachable')"],
        { stdout: "pipe", stderr: "pipe" }
      );
      expect(failProc.exitCode).toBe(1);
      expect(existsSync(rollbackMarker)).toBe(true);
      expect(readFileSync(rollbackMarker, "utf8")).toBe("rolled-back-before-unload");
      // Also verifies previously loaded diagPluginPath was cleanly unloaded on CLI plugin error
      expect(existsSync(unloadMarker)).toBe(true);
      expect(readFileSync(unloadMarker, "utf8")).toBe("clean-unload");
      rmSync(unloadMarker, { force: true });

      // Valid plugin run: verify duplicate rc (-3), long name rc (-4), written clamp to out_cap (16), and clean unload
      const okProc = Bun.spawnSync(
        [
          artifact.path,
          "--plugin",
          diagPluginPath,
          "--eval",
          `
const host = globalThis.__partsAndPatternsHost;
const out1 = new Uint8Array(8);
const n1 = host.addons.invoke("diag-addon", 1, null, out1);
const dv = new DataView(out1.buffer);
const out2 = new Uint8Array(16);
const n2 = host.addons.invoke("diag-addon", 2, null, out2);
console.log(JSON.stringify({
  hasAddon: host.addons.has("diag-addon"),
  list: host.addons.list(),
  n1,
  dupRc: dv.getInt32(0, true),
  longRc: dv.getInt32(4, true),
  clampedN2: n2
}));
`
        ],
        { stdout: "pipe", stderr: "pipe" }
      );
      if(okProc.exitCode !== 0) {
        throw new Error(`Diag plugin check failed:\n${okProc.stderr.toString("utf8")}`);
      }
      const diag = JSON.parse(okProc.stdout.toString("utf8").trim()) as {
        hasAddon: boolean,
        list: string[],
        n1: number,
        dupRc: number,
        longRc: number,
        clampedN2: number
      };
      expect(diag).toEqual({
        hasAddon: true,
        list: ["diag-addon"],
        n1: 8,
        dupRc: -3,
        longRc: -4,
        clampedN2: 16
      });
      expect(existsSync(unloadMarker)).toBe(true);
      expect(readFileSync(unloadMarker, "utf8")).toBe("clean-unload");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("exposes SDL3 HiDPI window metrics, cursor modes, text input toggle, and gamepad rumble APIs in --app mode", async () => {
    const artifact = resolveNativeHostArtifact();
    const tmp = mkdtempSync(join(tmpdir(), "pp-sdl-caps-"));

    try {
      const entryTs = join(tmp, "app.ts");
      const bundleJs = join(tmp, "app.bundle.js");
      writeFileSync(
        entryTs,
        `
import { createGame, mountNativeApp, Startup, system } from "${join(coreSrc, "app", "index.ts")}";
import { CursorMode, getNativeHostGlobal, PlatformResource } from "${join(coreSrc, "platform", "index.ts")}";

let summary: Record<string, unknown> = {};

const game = createGame({ mode: "release" })
  .addSystem(Startup, system({ plat: PlatformResource }, ({ plat }) => {
    const host = getNativeHostGlobal()!;
    const metrics = host.getWindowMetrics!();
    const modes: number[] = [];
    for(const mode of [CursorMode.Visible, CursorMode.Hidden, CursorMode.Locked, CursorMode.Confined, CursorMode.Visible]) {
      plat.windowing.setCursorMode(mode);
      modes.push(host.getCursorMode!());
    }
    const textOn = plat.setTextInputEnabled!(true);
    const textOff = plat.setTextInputEnabled!(false);
    const missingRumble = plat.rumbleGamepad!(999, 0.5, 0.5, 100);
    summary = {
      metrics,
      presentation: plat.presentation,
      modes,
      textOn,
      textOff,
      missingRumble
    };
  }));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  console.log(JSON.stringify(summary));
};
`,
        "utf8"
      );

      const buildRes = await Bun.build({
        entrypoints: [entryTs],
        outdir: tmp,
        naming: "app.bundle.js",
        target: "browser",
        format: "iife"
      });
      expect(buildRes.success).toBe(true);

      const proc = Bun.spawnSync(
        [artifact.path, "--width", "720", "--height", "480", "--frames", "3", "--app", bundleJs],
        {
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
        }
      );
      if(proc.exitCode !== 0) {
        throw new Error(`SDL3 caps test failed:\n${proc.stderr.toString("utf8")}`);
      }
      const out = JSON.parse(proc.stdout.toString("utf8").trim()) as {
        metrics: { logicalWidth: number, logicalHeight: number, pixelWidth: number, pixelHeight: number, dpiScale: number },
        presentation: { logicalWidth: number, logicalHeight: number, pixelWidth: number, pixelHeight: number, dpiScale: number },
        modes: number[],
        textOn: boolean,
        textOff: boolean,
        missingRumble: boolean
      };
      expect(out.metrics.logicalWidth).toBe(720);
      expect(out.metrics.logicalHeight).toBe(480);
      expect(out.metrics.pixelWidth).toBeGreaterThanOrEqual(720);
      expect(out.metrics.pixelHeight).toBeGreaterThanOrEqual(480);
      expect(out.metrics.dpiScale).toBeGreaterThan(0);
      expect(out.presentation.logicalWidth).toBe(720);
      expect(out.presentation.logicalHeight).toBe(480);
      expect(out.modes).toEqual([0, 1, 2, 3, 0]);
      expect(typeof out.textOn).toBe("boolean");
      expect(typeof out.textOff).toBe("boolean");
      expect(out.missingRumble).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux" || !Bun.which("Xvfb") || !Bun.which("xdotool") || !Bun.which("python3"))(
    "forwards real X11 SDL3 key modifiers, text input, mouse, window resize, focus, and WM_DELETE_WINDOW close events",
    async () => {
      const artifact = resolveNativeHostArtifact();
      const tmp = mkdtempSync(join(tmpdir(), "pp-sdl-x11-"));

      try {
        const entryTs = join(tmp, "x11-app.ts");
        const bundleJs = join(tmp, "x11-app.bundle.js");
        const outJson = join(tmp, "out.json");
        writeFileSync(
          entryTs,
          `
import { createGame, mountNativeApp, Startup, system, Update } from "${join(coreSrc, "app", "index.ts")}";
import { mut } from "${join(coreSrc, "ecs", "index.ts")}";
import { InputFeature, Keyboard, Mouse, TextInput } from "${join(coreSrc, "input", "index.ts")}";
import { PlatformResource } from "${join(coreSrc, "platform", "index.ts")}";

const seenEvents: Array<Record<string, unknown>> = [];
let sawShift = false;
let sawClick = false;
let sawWheel = false;
let collectedText = "";

const game = createGame({ mode: "release" })
  .use(InputFeature)
  .addSystem(Startup, system({ plat: PlatformResource, txt: mut(TextInput) }, ({ plat, txt }) => {
    txt.enabled = true;
    plat.setTextInputEnabled?.(true);
  }))
  .addSystem(Update, system({ kb: Keyboard, ms: Mouse, txt: TextInput }, ({ kb, ms, txt }) => {
    if(kb.shift && !sawShift) {
      sawShift = true;
      console.log("shift-held");
    }
    if(ms.justPressed("left")) sawClick = true;
    if(ms.wheelY !== 0 || ms.wheelX !== 0) sawWheel = true;
    if(txt.text.length > 0) collectedText += txt.text;
  }));

const hooks = mountNativeApp(game);
const origFrame = hooks.onFrame;
hooks.onFrame = (dt, events) => {
  for(let i = 0; i < events.length; i++) {
    const ev = events[i] as Record<string, unknown>;
    seenEvents.push(ev);
    if(ev.kind === "windowCloseRequested") {
      game.world.requireResource(PlatformResource).application.requestQuit();
    }
  }
  origFrame(dt, events);
};
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  const plat = game.world.requireResource(PlatformResource);
  origShutdown();
  console.log(JSON.stringify({
    windowing: { width: plat.windowing.width, height: plat.windowing.height, focused: plat.windowing.focused },
    presentation: plat.presentation,
    sawShift,
    sawClick,
    sawWheel,
    collectedText,
    keyEvents: seenEvents.filter(e => e.kind === "keyDown" || e.kind === "keyUp"),
    resizeEvents: seenEvents.filter(e => e.kind === "windowResized"),
    closeEvents: seenEvents.filter(e => e.kind === "windowCloseRequested")
  }));
};
`,
          "utf8"
        );

        const buildRes = await Bun.build({
          entrypoints: [entryTs],
          outdir: tmp,
          naming: "x11-app.bundle.js",
          target: "browser",
          format: "iife"
        });
        expect(buildRes.success).toBe(true);

        const driverScript = `
set -e
# Xvfb picks a free display and writes its number once it accepts connections. xvfb-run would
# always sleep for 3 seconds instead.
mkfifo "${tmp}/display"
Xvfb -displayfd 3 -screen 0 1280x800x24 3> "${tmp}/display" 2> "${tmp}/xvfb.log" &
XVFB_PID=$!
trap 'kill $XVFB_PID 2>/dev/null || true' EXIT
read -r DISPLAY_NUMBER < "${tmp}/display"
export DISPLAY=":$DISPLAY_NUMBER"
export SDL_VIDEODRIVER=x11
export SDL_AUDIODRIVER=dummy
"${artifact.path}" --title "pp-x11-test-win" --width 640 --height 480 --max-fps 60 --frames 1800 --app "${bundleJs}" > "${outJson}" &
APP_PID=$!

WIN_ID=""
for i in $(seq 1 200); do
  WIN_ID=$(xdotool search --name "pp-x11-test-win" 2>/dev/null | head -n 1 || true)
  if [ -n "$WIN_ID" ]; then break; fi
  sleep 0.05
done
if [ -z "$WIN_ID" ]; then
  kill $APP_PID 2>/dev/null || true
  exit 1
fi

xdotool windowfocus "$WIN_ID" || true
sleep 0.1
xdotool mousemove --window "$WIN_ID" 140 120
xdotool mousedown 1
sleep 0.05
xdotool mouseup 1
xdotool click 4
xdotool keydown Shift_L
# The window may appear before the first rendered frame. Hold Shift until
# the application has sampled it, including during cold GPU initialization.
for i in $(seq 1 300); do
  if grep -qx shift-held "${outJson}"; then break; fi
  sleep 0.05
done
xdotool key a
xdotool keyup Shift_L
xdotool windowsize "$WIN_ID" 800 520
sleep 0.2

python3 - "$WIN_ID" <<'PYEOF'
import ctypes, sys
win = int(sys.argv[1])
x11 = ctypes.CDLL("libX11.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
dpy = x11.XOpenDisplay(None)
x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x11.XInternAtom.restype = ctypes.c_ulong
wm_protocols = x11.XInternAtom(dpy, b"WM_PROTOCOLS", 0)
wm_delete = x11.XInternAtom(dpy, b"WM_DELETE_WINDOW", 0)
class XClientMessageEvent(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int), ("serial", ctypes.c_ulong), ("send_event", ctypes.c_int),
        ("display", ctypes.c_void_p), ("window", ctypes.c_ulong), ("message_type", ctypes.c_ulong),
        ("format", ctypes.c_int), ("data", ctypes.c_long * 5), ("_pad", ctypes.c_long * 12)
    ]
ev = XClientMessageEvent()
ev.type = 33
ev.window = win
ev.message_type = wm_protocols
ev.format = 32
ev.data[0] = wm_delete
x11.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p]
x11.XSendEvent(dpy, win, 0, 0, ctypes.byref(ev))
x11.XFlush.argtypes = [ctypes.c_void_p]
x11.XFlush(dpy)
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
x11.XCloseDisplay(dpy)
PYEOF
wait $APP_PID
`;

        const proc = Bun.spawnSync(["bash", "-c", driverScript], {
          stdout: "pipe",
          stderr: "pipe"
        });
        if(proc.exitCode !== 0) {
          throw new Error(`X11 SDL3 event test failed:\n${proc.stderr.toString("utf8")}`);
        }

        const out = JSON.parse(readFileSync(outJson, "utf8").trim().split("\n").at(-1)!) as {
          windowing: { width: number, height: number, focused: boolean },
          presentation: { logicalWidth: number, logicalHeight: number, pixelWidth: number, pixelHeight: number, dpiScale: number },
          sawShift: boolean,
          sawClick: boolean,
          sawWheel: boolean,
          collectedText: string,
          keyEvents: Array<{ kind: string, scanCode: string, modifiers: number }>,
          resizeEvents: Array<{ width: number, height: number }>,
          closeEvents: Array<{ kind: string }>
        };

        expect(out.windowing.width).toBe(800);
        expect(out.windowing.height).toBe(520);
        expect(out.presentation.logicalWidth).toBe(800);
        expect(out.presentation.logicalHeight).toBe(520);
        expect(out.sawShift).toBe(true);
        expect(out.sawClick).toBe(true);
        expect(out.sawWheel).toBe(true);
        expect(out.collectedText).toBe("A");
        expect(out.keyEvents.some(e => e.kind === "keyDown" && e.scanCode === "A" && e.modifiers !== 0)).toBe(true);
        expect(out.resizeEvents.some(e => e.width === 800 && e.height === 520)).toBe(true);
        expect(out.closeEvents.length).toBeGreaterThanOrEqual(1);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    30000
  );
});
