import { describe, expect, it } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  cachedShader,
  dxcInstallDir,
  ensureShaderTool,
  findShaderTool,
  shaderKey,
  toolCacheRoot,
  type DxcRelease
} from "../src/cli/shader-cache.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const CLI_ENTRY = resolve(REPO_ROOT, "packages", "core", "src", "cli", "index.ts");
const CORE_INDEX = resolve(REPO_ROOT, "packages", "core", "src", "index.ts");
const LOCAL_SHADER_TOOLS = resolve(REPO_ROOT, "packages", "native", "build", "shader-tools");

function makeExecutable(path: string, content = "#!/bin/sh\nexit 0\n"): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

it("reuses shader data on disk and recovers from invalid entries and failed compiles", () => {
  const dir = mkdtempSync(join(tmpdir(), "pp-shaders-"));
  try {
    const source = new Uint8Array([1, 2]);
    const key = shaderKey("compiler-a", false, source);
    expect(shaderKey("compiler-b", false, source)).not.toBe(key);
    expect(shaderKey("compiler-a", true, source)).not.toBe(key);
    expect(shaderKey("compiler-a", false, source.subarray(1))).not.toBe(key);
    let calls = 0;
    function compile() {
      return JSON.stringify({ uniformBytes: ++calls });
    }
    expect(() => cachedShader(dir, key, () => { throw new Error("bad shader"); })).toThrow("bad shader");
    const first = cachedShader(dir, key, compile);
    expect(cachedShader(dir, key, compile)).toBe(first);
    expect(calls).toBe(1);
    const path = join(dir, key + ".json");
    writeFileSync(path, readFileSync(path, "utf8").replace("Bytes\":1", "Bytes\":9"));
    expect(cachedShader(dir, key, compile)).toBe(JSON.stringify({ uniformBytes: 2 }));
    writeFileSync(path, "{");
    expect(cachedShader(dir, key, compile)).toBe(JSON.stringify({ uniformBytes: 3 }));
    expect(cachedShader(path, key, compile)).toBe(JSON.stringify({ uniformBytes: 4 }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("dxc tool resolution and on-demand download", () => {
  it("computes platform-appropriate user tool cache directories", () => {
    expect(toolCacheRoot("linux", {}, "/home/alice")).toBe(join("/home/alice", ".cache", "partsandpatterns", "tools"));
    expect(toolCacheRoot("linux", { XDG_CACHE_HOME: "/var/cache/alice" }, "/home/alice"))
      .toBe(join("/var/cache/alice", "partsandpatterns", "tools"));
    expect(toolCacheRoot("darwin", {}, "/Users/alice")).toBe(join("/Users/alice", ".cache", "partsandpatterns", "tools"));
    expect(toolCacheRoot("win32", { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" }, "C:\\Users\\Alice"))
      .toBe(join("C:\\Users\\Alice\\AppData\\Local", "partsandpatterns", "tools"));
    expect(dxcInstallDir("v1.0.0", "linux", {}, "/home/alice"))
      .toBe(join("/home/alice", ".cache", "partsandpatterns", "tools", "dxc-v1.0.0"));
  });

  it("resolves dxc in order: bundled shader-tools, user cache, then PATH", () => {
    const root = mkdtempSync(join(tmpdir(), "pp-dxc-order-"));
    try {
      const bundledDir = join(root, "bundled");
      const cacheHome = join(root, "cache");
      const pathDir = join(root, "path-bin");
      mkdirSync(bundledDir, { recursive: true });
      mkdirSync(pathDir, { recursive: true });

      const env = { XDG_CACHE_HOME: cacheHome, PATH: pathDir };
      const opts = { bundledDir, env, platform: "linux" as const, arch: "x64", version: "v1.test" };

      expect(findShaderTool("dxc", opts)).toBeNull();

      // 3. System PATH
      const pathDxc = join(pathDir, "dxc");
      makeExecutable(pathDxc);
      expect(findShaderTool("dxc", opts)).toBe(pathDxc);

      // 2. User-level cache takes precedence over PATH
      const cachedDxc = join(dxcInstallDir("v1.test", "linux", env), "bin", "dxc");
      mkdirSync(join(dxcInstallDir("v1.test", "linux", env), "bin"), { recursive: true });
      makeExecutable(cachedDxc);
      expect(findShaderTool("dxc", opts)).toBe(cachedDxc);

      // 1. Bundled shader-tools takes precedence over cache and PATH
      const bundledDxc = join(bundledDir, "dxc");
      makeExecutable(bundledDxc);
      expect(findShaderTool("dxc", opts)).toBe(bundledDxc);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("downloads, verifies SHA-256, extracts bin+lib atomically, and deduplicates concurrent installs", async () => {
    const root = mkdtempSync(join(tmpdir(), "pp-dxc-download-"));
    try {
      // Build a small tar.gz archive matching the official Linux DXC layout
      const payloadDir = join(root, "payload");
      mkdirSync(join(payloadDir, "bin"), { recursive: true });
      mkdirSync(join(payloadDir, "lib"), { recursive: true });
      makeExecutable(join(payloadDir, "bin", "dxc"), "#!/bin/sh\necho fake-dxc\n");
      writeFileSync(join(payloadDir, "lib", "libdxcompiler.so"), "fake-so-bytes");
      const archivePath = join(root, "dxc.tar.gz");
      execFileSync("tar", ["-czf", archivePath, "-C", payloadDir, "."]);
      const archiveBytes = readFileSync(archivePath);
      const sha256 = createHash("sha256").update(archiveBytes).digest("hex");

      const releases: Record<string, DxcRelease> = {
        "linux-x64": {
          url: "https://example.test/dxc.tar.gz",
          sha256,
          archive: "tar.gz",
          binaryRelPath: "bin/dxc"
        }
      };

      const cacheHome = join(root, "cache");
      const emptyDir = join(root, "empty");
      mkdirSync(emptyDir, { recursive: true });
      const logs: string[] = [];
      let fetchCalls = 0;
      const fetchImpl = (async () => {
        fetchCalls++;
        await new Promise(r => setTimeout(r, 25));
        return new Response(archiveBytes, { status: 200 });
      }) as unknown as typeof fetch;

      const opts = {
        bundledDir: emptyDir,
        env: { XDG_CACHE_HOME: cacheHome, PATH: "" },
        platform: "linux" as const,
        arch: "x64",
        version: "v1.test",
        releases,
        fetchImpl,
        log: (msg: string) => { logs.push(msg); }
      };

      // Concurrent calls share one download
      const [first, second] = await Promise.all([
        ensureShaderTool("dxc", opts),
        ensureShaderTool("dxc", opts)
      ]);
      expect(first).toBe(second);
      expect(fetchCalls).toBe(1);
      expect(logs.length).toBe(1);
      expect(logs[0]).toContain("Downloading dxc");

      // Both bin/dxc and lib/libdxcompiler.so are preserved and no staging dirs remain
      const installDir = dxcInstallDir("v1.test", "linux", opts.env);
      expect(first).toBe(join(installDir, "bin", "dxc"));
      expect(existsSync(join(installDir, "lib", "libdxcompiler.so"))).toBe(true);
      const toolsEntries = readdirSync(toolCacheRoot("linux", opts.env));
      expect(toolsEntries).toEqual(["dxc-v1.test"]);

      // Subsequent calls hit the cache without fetching again
      const third = await ensureShaderTool("dxc", opts);
      expect(third).toBe(first);
      expect(fetchCalls).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects checksum mismatches without leaving partial cache entries", async () => {
    const root = mkdtempSync(join(tmpdir(), "pp-dxc-badsha-"));
    try {
      const cacheHome = join(root, "cache");
      const emptyDir = join(root, "empty");
      mkdirSync(emptyDir, { recursive: true });
      const releases: Record<string, DxcRelease> = {
        "linux-x64": {
          url: "https://example.test/dxc.tar.gz",
          sha256: "0".repeat(64),
          archive: "tar.gz",
          binaryRelPath: "bin/dxc"
        }
      };
      const fetchImpl = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as unknown as typeof fetch;

      await expect(ensureShaderTool("dxc", {
        bundledDir: emptyDir,
        env: { XDG_CACHE_HOME: cacheHome, PATH: "" },
        platform: "linux",
        arch: "x64",
        version: "v1.bad",
        releases,
        fetchImpl,
        log: () => {}
      })).rejects.toThrow(/Checksum mismatch/);

      const toolsDir = toolCacheRoot("linux", { XDG_CACHE_HOME: cacheHome });
      expect(existsSync(toolsDir) ? readdirSync(toolsDir) : []).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("respects PARTSANDPATTERNS_NO_DOWNLOAD and reports unsupported host platforms", async () => {
    const root = mkdtempSync(join(tmpdir(), "pp-dxc-offline-"));
    try {
      const emptyDir = join(root, "empty");
      mkdirSync(emptyDir, { recursive: true });
      let fetched = false;
      const fetchImpl = (async () => {
        fetched = true;
        return new Response("", { status: 500 });
      }) as unknown as typeof fetch;

      await expect(ensureShaderTool("dxc", {
        bundledDir: emptyDir,
        env: { XDG_CACHE_HOME: join(root, "cache"), PATH: "", PARTSANDPATTERNS_NO_DOWNLOAD: "1" },
        platform: "linux",
        arch: "x64",
        fetchImpl
      })).rejects.toThrow(/PARTSANDPATTERNS_NO_DOWNLOAD.*PATH/);
      expect(fetched).toBe(false);

      await expect(ensureShaderTool("dxc", {
        bundledDir: emptyDir,
        env: { XDG_CACHE_HOME: join(root, "cache"), PATH: "" },
        platform: "darwin",
        arch: "arm64",
        fetchImpl
      })).rejects.toThrow(/no prebuilt dxc release.*darwin-arm64.*PATH/);
      expect(fetched).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const hasLocalVulkanTools = ["naga", "glslangValidator", "spirv-cross"]
    .every(name => existsSync(join(LOCAL_SHADER_TOOLS, name)));

  it.skipIf(!hasLocalVulkanTools || process.platform !== "linux")(
    "builds a Linux project with custom WGSL shaders without requiring dxc",
    () => {
      const root = mkdtempSync(join(tmpdir(), "pp-build-wgsl-"));
      try {
        mkdirSync(join(root, "src"), { recursive: true });
        const fixture = resolve(import.meta.dir, "fixtures/shaders/src/sunset.wgsl");
        writeFileSync(join(root, "src", "main.ts"), [
          `import { createGame } from ${JSON.stringify(CORE_INDEX)};`,
          `import shader from ${JSON.stringify(fixture)};`,
          "console.log(Object.keys(shader.code).join(','));",
          "export default createGame();"
        ].join("\n"));

        const env = {
          ...process.env,
          PATH: `${LOCAL_SHADER_TOOLS}:${process.env.PATH ?? ""}`,
          XDG_CACHE_HOME: join(root, "empty-cache"),
          PARTSANDPATTERNS_NO_DOWNLOAD: "1"
        };

        // Default Linux build compiles only SPIR-V and succeeds without dxc
        const ok = spawnSync(process.execPath, [CLI_ENTRY, "build", "--root", root], {
          env,
          encoding: "utf8",
          timeout: 20000
        });
        expect(ok.status, ok.stderr).toBe(0);

        // Opting into --target all requires dxc and surfaces the offline error
        const all = spawnSync(process.execPath, [CLI_ENTRY, "build", "--root", root, "--target", "all"], {
          env,
          encoding: "utf8",
          timeout: 20000
        });
        expect(all.status).toBe(1);
        expect(all.stderr).toContain("PARTSANDPATTERNS_NO_DOWNLOAD");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    30000
  );
});
