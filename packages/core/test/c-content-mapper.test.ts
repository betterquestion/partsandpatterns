import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build as esbuild } from "esbuild";
import {
  C_MAPPER_DIAGNOSTIC_SOURCE,
  LspFrameParser,
  createContentMapperDispatcher,
  encodeLspMessage
} from "../src/cli/c-content-mapper.ts";
import {
  compileCModulesShared,
  compileCModulesStaticObjects,
  createCModulesPlugin,
  deriveCModuleId,
  nativeSharedLibExtension,
  type CompiledCModule
} from "../src/cli/c-esbuild.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const CORE_PKG_DIR = resolve(REPO_ROOT, "packages", "core");
const MAPPER_BIN = resolve(CORE_PKG_DIR, "bin", "pnp-c-mapper.mjs");
const ECS_INDEX = resolve(CORE_PKG_DIR, "src", "ecs", "index.ts");

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeFileWithDirs(filePath: string, content: string): void {
  mkdirSync(resolve(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

describe("c-content-mapper protocol", () => {
  test("LspFrameParser handles partial chunks, multi-message chunks, and multi-byte UTF-8", () => {
    const parser = new LspFrameParser();
    const msg1 = encodeLspMessage({ jsonrpc: "2.0", id: 1, method: "initialize", note: "héllo 🚀" });
    const msg2 = encodeLspMessage({ jsonrpc: "2.0", id: 2, method: "openProject" });
    const combined = Buffer.concat([msg1, msg2]);

    // Split mid-header and mid-body (including inside a multi-byte UTF-8 sequence).
    const out: string[] = [];
    out.push(...parser.push(combined.subarray(0, 10)));
    expect(out).toEqual([]);
    out.push(...parser.push(combined.subarray(10, 35)));
    expect(out).toEqual([]);
    out.push(...parser.push(combined.subarray(35, msg1.length + 5)));
    expect(out.length).toBe(1);
    expect(JSON.parse(out[0]!)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      note: "héllo 🚀"
    });
    out.push(...parser.push(combined.subarray(msg1.length + 5)));
    expect(out.length).toBe(2);
    expect(JSON.parse(out[1]!)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "openProject"
    });
  });

  test("handles initialize, openProject, transform, closeProject, and error cases", () => {
    const dispatcher = createContentMapperDispatcher();

    expect(dispatcher.handleRequest({
      jsonrpc: "2.0",
      id: "init-1",
      method: "initialize",
      params: { positionEncodings: ["utf-8", "utf-16"] }
    })).toEqual({
      jsonrpc: "2.0",
      id: "init-1",
      result: {
        positionEncoding: "utf-16",
        diagnosticSource: C_MAPPER_DIAGNOSTIC_SOURCE
      }
    });

    const badEnc = dispatcher.handleRequest({
      jsonrpc: "2.0",
      id: "init-2",
      method: "initialize",
      params: { positionEncodings: ["utf-8"] }
    });
    expect(badEnc?.error?.code).toBe(-32602);

    expect(dispatcher.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "openProject",
      params: {
        configFileName: "/proj/tsconfig.json",
        projectHandle: "proj:0",
        compilerOptions: {},
        options: { ecsModule: "./custom-ecs" }
      }
    })).toEqual({ jsonrpc: "2.0", id: 2, result: {} });

    const okTransform = dispatcher.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "transform",
      params: {
        fileName: "/proj/sim.c",
        content: "PNP_EXPORT float step(PnpFloat32View vel, PnpMutableFloat32View pos, float dt);\n",
        projectHandle: "proj:0"
      }
    });
    expect(okTransform?.error).toBeUndefined();
    const okResult = okTransform?.result as {
      text: string,
      extension: string,
      mappings: unknown[],
      diagnostics?: unknown[]
    };
    expect(okResult.extension).toBe(".ts");
    expect(okResult.text).toContain("from \"./custom-ecs\";");
    expect(okResult.text).toContain(
      "export declare function step(vel: ReadonlyFloat32Array, pos: Float32Array, dt: number): number;"
    );
    expect(okResult.mappings.length).toBeGreaterThan(0);
    expect(okResult.diagnostics).toBeUndefined();

    const badTransform = dispatcher.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "transform",
      params: {
        fileName: "/proj/bad.c",
        content: "PNP_EXPORT void nope(float *ptr);\n",
        projectHandle: "proj:0"
      }
    });
    const badResult = badTransform?.result as {
      diagnostics: Array<{ messageText: string, start: number, length: number, code: number }>
    };
    expect(badResult.diagnostics.length).toBe(1);
    expect(typeof badResult.diagnostics[0]!.code).toBe("number");
    expect(badResult.diagnostics[0]!.code).toBe(1001);
    expect(badResult.diagnostics[0]!.messageText).toContain("Raw pointer");

    expect(dispatcher.handleRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "closeProject",
      params: { projectHandle: "proj:0" }
    })).toEqual({ jsonrpc: "2.0", id: 5, result: null });

    expect(dispatcher.handleRequest({
      jsonrpc: "2.0",
      id: 6,
      method: "unknownMethod"
    })?.error?.code).toBe(-32601);

    // Notification (no id) produces no response.
    expect(dispatcher.handleRequest({
      jsonrpc: "2.0",
      method: "initialized"
    })).toBeNull();

    expect(dispatcher.handleMessage("{not json")?.error?.code).toBe(-32700);
    expect(dispatcher.handleMessage("{}")?.error?.code).toBe(-32600);
  });

  test("spawns bin/pnp-c-mapper.mjs under plain node and speaks framed JSON-RPC", async () => {
    const child = spawn("node", [MAPPER_BIN], {
      stdio: ["pipe", "pipe", "pipe"]
    });
    const parser = new LspFrameParser();
    const responses: Array<Record<string, unknown>> = [];
    let stderr = "";

    child.stderr.on("data", chunk => {
      stderr += String(chunk);
    });

    function waitForCount(count: number): Promise<void> {
      return new Promise<void>((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`Timed out waiting for ${count} responses (got ${responses.length}). stderr=${stderr}`)), 5000);
        function onData(chunk: Buffer): void {
          for(const raw of parser.push(chunk)) {
            responses.push(JSON.parse(raw) as Record<string, unknown>);
          }
          if(responses.length >= count) {
            clearTimeout(timer);
            child.stdout.off("data", onData);
            res();
          }
        }
        child.stdout.on("data", onData);
      });
    }

    try {
      const done = waitForCount(4);
      child.stdin.write(encodeLspMessage({
        jsonrpc: "2.0",
        id: "1",
        method: "initialize",
        params: { positionEncodings: ["utf-8", "utf-16"] }
      }));
      child.stdin.write(encodeLspMessage({
        jsonrpc: "2.0",
        id: "2",
        method: "openProject",
        params: { configFileName: "", projectHandle: "h0", compilerOptions: {} }
      }));
      child.stdin.write(encodeLspMessage({
        jsonrpc: "2.0",
        id: "3",
        method: "transform",
        params: {
          fileName: "/tmp/math.c",
          content: "PNP_EXPORT int32_t add_i32(int32_t a, int32_t b) { return a + b; }\n",
          projectHandle: "h0"
        }
      }));
      child.stdin.write(encodeLspMessage({
        jsonrpc: "2.0",
        id: "4",
        method: "closeProject",
        params: { projectHandle: "h0" }
      }));
      await done;

      expect(responses[0]).toEqual({
        jsonrpc: "2.0",
        id: "1",
        result: {
          positionEncoding: "utf-16",
          diagnosticSource: "partsandpatterns-c"
        }
      });
      expect(responses[1]).toEqual({ jsonrpc: "2.0", id: "2", result: {} });
      const tr = responses[2]?.result as { text: string, extension: string };
      expect(tr.extension).toBe(".ts");
      expect(tr.text).toBe("export declare function add_i32(a: number, b: number): number;\n");
      expect(responses[3]).toEqual({ jsonrpc: "2.0", id: "4", result: null });
    } finally {
      child.stdin.end();
      child.kill();
    }
  });
});

describe("TypeScript 7.1 --runExternalCode integration", () => {
  test("typechecks valid and invalid .c imports and surfaces mapper diagnostics", () => {
    const dir = makeTempDir("pnp-c-tsc-");
    try {
      const tsconfigPath = join(dir, "tsconfig.json");
      writeFileWithDirs(tsconfigPath, JSON.stringify({
        compilerOptions: {
          noEmit: true,
          strict: true,
          module: "Preserve",
          moduleResolution: "bundler",
          allowImportingTsExtensions: true,
          target: "ESNext",
          skipLibCheck: true,
          paths: {
            "partsandpatterns/ecs": [ECS_INDEX]
          }
        },
        contentMappers: [
          { package: CORE_PKG_DIR }
        ]
      }, null, 2));

      writeFileWithDirs(join(dir, "sim.c"), [
        "#include <partsandpatterns.h>",
        "PNP_EXPORT float add_f32(float a, float b) { return a + b; }",
        "PNP_EXPORT void integrate(PnpMutableFloat32View pos, PnpFloat32View vel, float dt) {",
        "  for(uint32_t i = 0; i < pos.length && i < vel.length; i++) {",
        "    pos.data[i] += vel.data[i] * dt;",
        "  }",
        "}"
      ].join("\n") + "\n");

      writeFileWithDirs(join(dir, "main.ts"), [
        "import { add_f32, integrate } from \"./sim.c\";",
        "const sum: number = add_f32(1, 2);",
        "const pos = new Float32Array(4);",
        "const vel = new Float32Array(4);",
        "integrate(pos, vel, sum);"
      ].join("\n") + "\n");

      const okRun = spawnSync("bun", ["x", "tsc", "-p", tsconfigPath, "--noEmit", "--runExternalCode"], {
        cwd: REPO_ROOT,
        encoding: "utf8"
      });
      expect(okRun.status, `${okRun.stdout}\n${okRun.stderr}`).toBe(0);

      // Type error in TS consumer importing the C module
      writeFileWithDirs(join(dir, "main.ts"), [
        "import { add_f32 } from \"./sim.c\";",
        "const wrong: string = add_f32(1, \"nope\");",
        "console.log(wrong);"
      ].join("\n") + "\n");

      const typeErrRun = spawnSync("bun", ["x", "tsc", "-p", tsconfigPath, "--noEmit", "--runExternalCode"], {
        cwd: REPO_ROOT,
        encoding: "utf8"
      });
      expect(typeErrRun.status).not.toBe(0);
      const combinedTypeErr = `${typeErrRun.stdout}\n${typeErrRun.stderr}`;
      expect(combinedTypeErr).toContain("TS2322");
      expect(combinedTypeErr).toContain("TS2345");

      // Mapper diagnostic on raw pointer in .c file
      writeFileWithDirs(join(dir, "bad.c"), "PNP_EXPORT void bad(float *data);\n");
      writeFileWithDirs(join(dir, "main.ts"), "import \"./bad.c\";\n");

      const mapperErrRun = spawnSync("bun", ["x", "tsc", "-p", tsconfigPath, "--noEmit", "--runExternalCode"], {
        cwd: REPO_ROOT,
        encoding: "utf8"
      });
      expect(mapperErrRun.status).not.toBe(0);
      const combinedMapperErr = `${mapperErrRun.stdout}\n${mapperErrRun.stderr}`;
      expect(combinedMapperErr).toContain("partsandpatterns-c1001");
      expect(combinedMapperErr).toContain("bad.c");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("c-esbuild plugin and C compilation", () => {
  test("deriveCModuleId normalizes paths inside and outside rootDir", () => {
    expect(deriveCModuleId("/proj", "/proj/src/sim.c")).toBe("src/sim");
    expect(deriveCModuleId("/proj", "/other/ext/math.c")).toBe("/other/ext/math");
  });

  test("createCModulesPlugin emits shim, records module, and fails on invalid signatures", async () => {
    const dir = makeTempDir("pnp-c-esbuild-");
    try {
      const validC = join(dir, "src", "math.c");
      writeFileWithDirs(validC, "PNP_EXPORT float mul_f32(float a, float b) { return a * b; }\n");
      writeFileWithDirs(join(dir, "src", "main.ts"), "import { mul_f32 } from \"./math.c\";\nexport const run = () => mul_f32(3, 4);\n");

      const recorded: CompiledCModule[] = [];
      const result = await esbuild({
        entryPoints: [join(dir, "src", "main.ts")],
        bundle: true,
        format: "esm",
        platform: "neutral",
        write: false,
        external: ["partsandpatterns/platform"],
        plugins: [createCModulesPlugin({
          rootDir: dir,
          onModule: mod => recorded.push(mod)
        })]
      });

      expect(recorded.length).toBe(1);
      expect(recorded[0]!.moduleId).toBe("src/math");
      expect(recorded[0]!.filePath).toBe(validC);
      expect(recorded[0]!.exports.map(e => e.name)).toEqual(["mul_f32"]);
      expect(result.outputFiles[0]!.text).toContain("cModules.bind");
      expect(result.outputFiles[0]!.text).toContain("\"src/math\"");

      const badC = join(dir, "src", "bad.c");
      writeFileWithDirs(badC, "PNP_EXPORT void bad(float *p);\n");
      writeFileWithDirs(join(dir, "src", "bad-main.ts"), "import { bad } from \"./bad.c\";\nbad(null);\n");

      let buildError: unknown;
      try {
        await esbuild({
          entryPoints: [join(dir, "src", "bad-main.ts")],
          bundle: true,
          write: false,
          logLevel: "silent",
          plugins: [createCModulesPlugin({ rootDir: dir })]
        });
      } catch (err) {
        buildError = err;
      }
      expect(buildError).toBeDefined();
      expect(String(buildError)).toContain("PNP_RAW_POINTER");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("compiles C modules to shared library and static object files, rejecting duplicate exports", async () => {
    const dir = makeTempDir("pnp-c-compile-");
    try {
      const simFile = join(dir, "sim.c");
      writeFileWithDirs(simFile, [
        "#include <partsandpatterns.h>",
        "PNP_EXPORT float scale_sum(PnpFloat32View src, PnpMutableFloat32View dst, float factor) {",
        "  float total = 0.0f;",
        "  for(uint32_t i = 0; i < src.length && i < dst.length; i++) {",
        "    dst.data[i] = src.data[i] * factor;",
        "    total += dst.data[i];",
        "  }",
        "  return total;",
        "}"
      ].join("\n") + "\n");

      const modules: CompiledCModule[] = [];
      await esbuild({
        entryPoints: [simFile],
        bundle: true,
        write: false,
        external: ["partsandpatterns/platform"],
        plugins: [createCModulesPlugin({
          rootDir: dir,
          onModule: mod => modules.push(mod)
        })]
      });

      const sharedOut = join(dir, `game-c-modules${nativeSharedLibExtension()}`);
      const compiledShared = compileCModulesShared(modules, sharedOut);
      expect(compiledShared).toBe(sharedOut);
      expect(existsSync(sharedOut)).toBe(true);

      const objDir = join(dir, "obj");
      const objects = compileCModulesStaticObjects(modules, objDir);
      expect(objects.length).toBe(2);
      for(const obj of objects) {
        expect(existsSync(obj)).toBe(true);
      }

      const dupMod: CompiledCModule = {
        moduleId: "other",
        filePath: simFile,
        exports: modules[0]!.exports
      };
      expect(() => compileCModulesShared([modules[0]!, dupMod], join(dir, "dup.so")))
        .toThrow(/Duplicate PNP_EXPORT symbol "scale_sum"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
