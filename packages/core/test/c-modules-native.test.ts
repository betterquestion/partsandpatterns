import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build as esbuild } from "esbuild";
import {
  compileCModulesShared,
  compileCModulesStaticObjects,
  createCModulesPlugin,
  linkStaticHostWithCModules,
  nativeSharedLibExtension,
  type CompiledCModule
} from "../src/cli/c-esbuild.ts";
import { assertNativeHostBuilt } from "../src/native/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const CORE_PKG_DIR = resolve(REPO_ROOT, "packages", "core");
const CLI_ENTRY = resolve(CORE_PKG_DIR, "src", "cli", "index.ts");
const APP_INDEX = resolve(CORE_PKG_DIR, "src", "app", "index.ts");
const ECS_INDEX = resolve(CORE_PKG_DIR, "src", "ecs", "index.ts");
const PLATFORM_INDEX = resolve(CORE_PKG_DIR, "src", "platform", "index.ts");
const NATIVE_BUILD_DIR = resolve(REPO_ROOT, "packages", "native", "build");
const STATIC_HOST_ARCHIVE = join(NATIVE_BUILD_DIR, "libpartsandpatterns-host-static.a");

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeFileWithDirs(filePath: string, content: string): void {
  mkdirSync(resolve(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

async function bundleWithCModules(
  rootDir: string,
  entryPath: string,
  outfile: string
): Promise<CompiledCModule[]> {
  const modules: CompiledCModule[] = [];
  await esbuild({
    entryPoints: [entryPath],
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    outfile,
    absWorkingDir: rootDir,
    alias: {
      "partsandpatterns/platform": PLATFORM_INDEX,
      "partsandpatterns/ecs": ECS_INDEX
    },
    plugins: [createCModulesPlugin({
      rootDir,
      onModule: mod => {
        modules.push(mod);
      }
    })]
  });
  return modules;
}

function runNativeHost(
  hostBin: string,
  args: readonly string[],
  cwd: string
): { status: number | null, stdout: string, stderr: string } {
  const res = spawnSync(hostBin, args, {
    cwd,
    encoding: "utf8",
    timeout: 15000,
    env: {
      ...process.env,
      SDL_VIDEODRIVER: "dummy",
      SDL_AUDIODRIVER: "dummy"
    }
  });
  if(res.error) {
    throw res.error;
  }
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr
  };
}

function parseResultJson<T>(stdout: string): T {
  const line = stdout.split(/\r?\n/).find(l => l.startsWith("RESULT:"));
  if(!line) {
    throw new Error(`Expected RESULT: line in host stdout, got:\n${stdout}`);
  }
  return JSON.parse(line.slice("RESULT:".length)) as T;
}

const INTEGRATE_C_SOURCE = [
  "#include <partsandpatterns.h>",
  "",
  "PNP_EXPORT void integrate(PnpMutableFloat32View position, PnpFloat32View velocity, float delta) {",
  "  uint32_t count = position.length < velocity.length ? position.length : velocity.length;",
  "  for (uint32_t i = 0; i < count; i++) {",
  "    position.data[i] += velocity.data[i] * delta;",
  "  }",
  "}",
  ""
].join("\n");

const ALL_TYPES_C_SOURCE = [
  "#include <partsandpatterns.h>",
  "",
  "static int32_t g_last_void_flag = 0;",
  "",
  "PNP_EXPORT void set_void_flag(int32_t value) {",
  "  g_last_void_flag = value;",
  "}",
  "",
  "PNP_EXPORT int32_t get_void_flag(void) {",
  "  return g_last_void_flag;",
  "}",
  "",
  "PNP_EXPORT bool negate_bool(bool flag) {",
  "  return !flag;",
  "}",
  "",
  "PNP_EXPORT float add_f32(float a, float b) {",
  "  return a + b;",
  "}",
  "",
  "PNP_EXPORT double add_f64(double a, double b) {",
  "  return a + b;",
  "}",
  "",
  "PNP_EXPORT int8_t add_i8(int8_t a, int8_t b) {",
  "  return (int8_t)(a + b);",
  "}",
  "",
  "PNP_EXPORT uint8_t add_u8(uint8_t a, uint8_t b) {",
  "  return (uint8_t)(a + b);",
  "}",
  "",
  "PNP_EXPORT int16_t add_i16(int16_t a, int16_t b) {",
  "  return (int16_t)(a + b);",
  "}",
  "",
  "PNP_EXPORT uint16_t add_u16(uint16_t a, uint16_t b) {",
  "  return (uint16_t)(a + b);",
  "}",
  "",
  "PNP_EXPORT int32_t add_i32(int32_t a, int32_t b) {",
  "  return a + b;",
  "}",
  "",
  "PNP_EXPORT uint32_t add_u32(uint32_t a, uint32_t b) {",
  "  return a + b;",
  "}",
  "",
  "PNP_EXPORT int64_t add_i64(int64_t a, int64_t b) {",
  "  return a + b;",
  "}",
  "",
  "PNP_EXPORT uint64_t add_u64(uint64_t a, uint64_t b) {",
  "  return a + b;",
  "}",
  "",
  "PNP_EXPORT double sum_and_scale_f64(PnpMutableFloat64View dst, PnpFloat64View src, double scale) {",
  "  double total = 0.0;",
  "  uint32_t n = dst.length < src.length ? dst.length : src.length;",
  "  for (uint32_t i = 0; i < n; i++) {",
  "    dst.data[i] += src.data[i] * scale;",
  "    total += dst.data[i];",
  "  }",
  "  return total;",
  "}",
  "",
  "PNP_EXPORT int32_t add_views_i32(PnpMutableInt32View dst, PnpInt32View src) {",
  "  int32_t sum = 0;",
  "  uint32_t n = dst.length < src.length ? dst.length : src.length;",
  "  for (uint32_t i = 0; i < n; i++) {",
  "    dst.data[i] += src.data[i];",
  "    sum += dst.data[i];",
  "  }",
  "  return sum;",
  "}",
  "",
  "PNP_EXPORT uint32_t add_views_u32(PnpMutableUint32View dst, PnpUint32View src) {",
  "  uint32_t sum = 0u;",
  "  uint32_t n = dst.length < src.length ? dst.length : src.length;",
  "  for (uint32_t i = 0; i < n; i++) {",
  "    dst.data[i] += src.data[i];",
  "    sum += dst.data[i];",
  "  }",
  "  return sum;",
  "}",
  "",
  "PNP_EXPORT int64_t add_views_i64(PnpMutableInt64View dst, PnpInt64View src) {",
  "  int64_t sum = 0;",
  "  uint32_t n = dst.length < src.length ? dst.length : src.length;",
  "  for (uint32_t i = 0; i < n; i++) {",
  "    dst.data[i] += src.data[i];",
  "    sum += dst.data[i];",
  "  }",
  "  return sum;",
  "}",
  "",
  "PNP_EXPORT uint64_t add_views_u64(PnpMutableUint64View dst, PnpUint64View src) {",
  "  uint64_t sum = 0u;",
  "  uint32_t n = dst.length < src.length ? dst.length : src.length;",
  "  for (uint32_t i = 0; i < n; i++) {",
  "    dst.data[i] += src.data[i];",
  "    sum += dst.data[i];",
  "  }",
  "  return sum;",
  "}",
  "",
  "PNP_EXPORT uint32_t xor_views_u8(PnpMutableUint8View dst, PnpUint8View mask) {",
  "  uint32_t sum = 0u;",
  "  uint32_t n = dst.length < mask.length ? dst.length : mask.length;",
  "  for (uint32_t i = 0; i < n; i++) {",
  "    dst.data[i] ^= mask.data[i];",
  "    sum += (uint32_t)dst.data[i];",
  "  }",
  "  return sum;",
  "}",
  ""
].join("\n");

describe("native QuickJS C module integration", () => {
  test("executes issue #144 integrate() on standalone Float32Array and ECS chunks, subarrays, and empty views", async () => {
    const dir = makeTempDir("pnp-c-native-144-");
    try {
      const simPath = join(dir, "src", "sim.c");
      const mainPath = join(dir, "src", "main.ts");
      const bundlePath = join(dir, "bundle.js");
      const sharedPath = join(dir, `game-c-modules${nativeSharedLibExtension()}`);

      writeFileWithDirs(simPath, INTEGRATE_C_SOURCE);
      writeFileWithDirs(mainPath, `
        import { Component, World, f32, mut, query } from "partsandpatterns/ecs";
        import { integrate } from "./sim.c";

        // 1. Standalone Float32Array mutated in place (shared storage identity)
        const position = new Float32Array([0, 10, 20]);
        const positionRef = position;
        const bufferRef = position.buffer;
        integrate(position, new Float32Array([2, 4, 6]), 0.5);

        // 2. ECS bodies.chunks() -> visible through ordinary queries and world.get()
        const Position = Component.Struct("Position", { x: f32(0), y: f32(0) });
        const Velocity = Component.Struct("Velocity", { x: f32(0), y: f32(0) });
        const world = new World();
        const e0 = world.spawn(Position({ x: 0, y: 1 }), Velocity({ x: 2, y: 100 }));
        const e1 = world.spawn(Position({ x: 10, y: 2 }), Velocity({ x: 4, y: 200 }));
        const e2 = world.spawn(Position({ x: 20, y: 3 }), Velocity({ x: 6, y: 300 }));
        const bodies = world.query(query({ position: mut(Position), velocity: Velocity }));
        for(const { columns } of bodies.chunks()) {
          integrate(columns.position.x, columns.velocity.x, 0.5);
        }
        const queriedXs: number[] = [];
        const queriedYs: number[] = [];
        for(const { position: pos } of bodies) {
          queriedXs.push(pos.x);
          queriedYs.push(pos.y);
        }
        const gotXs = [
          world.get(e0, Position)!.x,
          world.get(e1, Position)!.x,
          world.get(e2, Position)!.x
        ];

        // 3. Subarrays with untouched guard values before and after the slice
        const fullPos = new Float32Array([999, 0, 10, 20, -999]);
        const fullVel = new Float32Array([777, 2, 4, 6, -777]);
        const posSlice = fullPos.subarray(1, 4);
        const velSlice = fullVel.subarray(1, 4);
        integrate(posSlice, velSlice, 0.5);

        // 4. Empty views
        const emptyPos = new Float32Array(0);
        const emptyVel = new Float32Array(0);
        integrate(emptyPos, emptyVel, 0.5);

        console.log("RESULT:" + JSON.stringify({
          standalone: Array.from(position),
          sameRef: position === positionRef && position.buffer === bufferRef,
          queriedXs,
          queriedYs,
          gotXs,
          fullPos: Array.from(fullPos),
          fullVel: Array.from(fullVel),
          posSlice: Array.from(posSlice),
          emptyLen: emptyPos.length
        }));
      `);

      const modules = await bundleWithCModules(dir, mainPath, bundlePath);
      expect(modules.length).toBe(1);
      compileCModulesShared(modules, sharedPath);

      const hostBin = assertNativeHostBuilt();
      const res = runNativeHost(hostBin, ["--c-module", sharedPath, "--run", bundlePath], dir);
      expect(res.stderr).toBe("");
      expect(res.status).toBe(0);

      const data = parseResultJson<{
        standalone: number[],
        sameRef: boolean,
        queriedXs: number[],
        queriedYs: number[],
        gotXs: number[],
        fullPos: number[],
        fullVel: number[],
        posSlice: number[],
        emptyLen: number
      }>(res.stdout);

      expect(data.standalone).toEqual([1, 12, 23]);
      expect(data.sameRef).toBe(true);
      expect(data.queriedXs).toEqual([1, 12, 23]);
      expect(data.queriedYs).toEqual([1, 2, 3]);
      expect(data.gotXs).toEqual([1, 12, 23]);
      expect(data.fullPos).toEqual([999, 1, 12, 23, -999]);
      expect(data.fullVel).toEqual([777, 2, 4, 6, -777]);
      expect(data.posSlice).toEqual([1, 12, 23]);
      expect(data.emptyLen).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  test("validates invalid arguments with TypeError/RangeError and supports all scalar and view types", async () => {
    const dir = makeTempDir("pnp-c-native-types-");
    try {
      const simPath = join(dir, "src", "sim.c");
      const typesPath = join(dir, "src", "types.c");
      const mainPath = join(dir, "src", "main.ts");
      const bundlePath = join(dir, "bundle.js");
      const sharedPath = join(dir, `types-c-modules${nativeSharedLibExtension()}`);

      writeFileWithDirs(simPath, INTEGRATE_C_SOURCE);
      writeFileWithDirs(typesPath, ALL_TYPES_C_SOURCE);
      writeFileWithDirs(mainPath, `
        import { integrate } from "./sim.c";
        import {
          set_void_flag,
          get_void_flag,
          negate_bool,
          add_f32,
          add_f64,
          add_i8,
          add_u8,
          add_i16,
          add_u16,
          add_i32,
          add_u32,
          add_i64,
          add_u64,
          sum_and_scale_f64,
          add_views_i32,
          add_views_u32,
          add_views_i64,
          add_views_u64,
          xor_views_u8
        } from "./types.c";

        function captureError(fn: () => unknown): string {
          try {
            fn();
            return "NO_ERROR";
          } catch (err) {
            return err instanceof Error ? err.name : typeof err;
          }
        }

        // Argument validation checks
        const f32Arr = new Float32Array([1, 2]);
        const i32Arr = new Int32Array([1, 2]);
        const rawIntegrate = globalThis.__partsAndPatternsHost.cModules.bind("src/sim", "integrate");
        const errors = {
          wrongTypedArray: captureError(() => (integrate as any)(i32Arr, f32Arr, 1)),
          wrongTypedArrayReadonly: captureError(() => (integrate as any)(f32Arr, i32Arr, 1)),
          plainArray: captureError(() => (integrate as any)([1, 2], f32Arr, 1)),
          tooFewArgs: captureError(() => rawIntegrate(f32Arr, f32Arr)),
          tooManyArgs: captureError(() => rawIntegrate(f32Arr, f32Arr, 1, 2)),
          tooFewArgsShim: captureError(() => (integrate as any)(f32Arr, f32Arr)),
          nonBool: captureError(() => (negate_bool as any)(1)),
          nonBoolString: captureError(() => (negate_bool as any)("true")),
          nonNumberF32: captureError(() => (add_f32 as any)("1", 2)),
          nonNumberI8: captureError(() => (add_i8 as any)("1", 2)),
          nonIntI8: captureError(() => add_i8(1.5, 0)),
          outOfRangeI8High: captureError(() => add_i8(128, 0)),
          outOfRangeI8Low: captureError(() => add_i8(-129, 0)),
          outOfRangeU8High: captureError(() => add_u8(256, 0)),
          outOfRangeU8Low: captureError(() => add_u8(-1, 0)),
          nonIntI16: captureError(() => add_i16(2.25, 0)),
          outOfRangeI16High: captureError(() => add_i16(32768, 0)),
          outOfRangeI16Low: captureError(() => add_i16(-32769, 0)),
          outOfRangeU16High: captureError(() => add_u16(65536, 0)),
          outOfRangeU16Low: captureError(() => add_u16(-1, 0)),
          nonIntI32: captureError(() => add_i32(Number.NaN, 0)),
          outOfRangeI32High: captureError(() => add_i32(2147483648, 0)),
          outOfRangeI32Low: captureError(() => add_i32(-2147483649, 0)),
          outOfRangeU32High: captureError(() => add_u32(4294967296, 0)),
          outOfRangeU32Low: captureError(() => add_u32(-1, 0)),
          nonBigIntI64: captureError(() => (add_i64 as any)(1, 2n)),
          outOfRangeI64High: captureError(() => add_i64(9223372036854775808n, 0n)),
          outOfRangeI64Low: captureError(() => add_i64(-9223372036854775809n, 0n)),
          nonBigIntU64: captureError(() => (add_u64 as any)(1n, 2)),
          outOfRangeU64High: captureError(() => add_u64(18446744073709551616n, 0n)),
          outOfRangeU64Low: captureError(() => add_u64(-1n, 0n))
        };

        // Scalar return/param round-trips
        const voidRet = set_void_flag(42);
        const scalars = {
          voidIsUndefined: voidRet === undefined,
          voidFlag: get_void_flag(),
          negTrue: negate_bool(true),
          negFalse: negate_bool(false),
          f32: add_f32(1.5, 2.25),
          f64: add_f64(0.1, 0.2),
          i8: add_i8(-100, 30),
          u8: add_u8(200, 55),
          i16: add_i16(-30000, 1234),
          u16: add_u16(60000, 5535),
          i32: add_i32(-2000000000, 500000000),
          u32: add_u32(3000000000, 1000000000),
          i64: add_i64(9007199254740993n, 7n).toString(),
          i64Neg: add_i64(-9223372036854775800n, -8n).toString(),
          u64: add_u64(18446744073709551600n, 15n).toString()
        };

        // Multiple view types: f64, i32, u32, i64, u64, u8
        const f64Dst = new Float64Array([1.5, 2.5]);
        const f64Total = sum_and_scale_f64(f64Dst, new Float64Array([2.0, 4.0]), 0.5);

        const i32Dst = new Int32Array([-5, 10]);
        const i32Sum = add_views_i32(i32Dst, new Int32Array([-3, 25]));

        const u32Dst = new Uint32Array([10, 4000000000]);
        const u32Sum = add_views_u32(u32Dst, new Uint32Array([20, 100000000]));

        const i64Dst = new BigInt64Array([-9007199254740993n, 10n]);
        const i64Sum = add_views_i64(i64Dst, new BigInt64Array([-7n, 9007199254740993n]));

        const u64Dst = new BigUint64Array([18446744073709551000n, 5n]);
        const u64Sum = add_views_u64(u64Dst, new BigUint64Array([600n, 10n]));

        const u8Dst = new Uint8Array([0x0f, 0xf0, 0xaa]);
        const u8Sum = xor_views_u8(u8Dst, new Uint8Array([0x33, 0x0f, 0x55]));

        console.log("RESULT:" + JSON.stringify({
          errors,
          scalars,
          views: {
            f64Dst: Array.from(f64Dst),
            f64Total,
            i32Dst: Array.from(i32Dst),
            i32Sum,
            u32Dst: Array.from(u32Dst),
            u32Sum,
            i64Dst: Array.from(i64Dst, v => v.toString()),
            i64Sum: i64Sum.toString(),
            u64Dst: Array.from(u64Dst, v => v.toString()),
            u64Sum: u64Sum.toString(),
            u8Dst: Array.from(u8Dst),
            u8Sum
          }
        }));
      `);

      const modules = await bundleWithCModules(dir, mainPath, bundlePath);
      expect(modules.length).toBe(2);
      compileCModulesShared(modules, sharedPath);

      const hostBin = assertNativeHostBuilt();
      const res = runNativeHost(hostBin, ["--c-module", sharedPath, "--run", bundlePath], dir);
      expect(res.stderr).toBe("");
      expect(res.status).toBe(0);

      const data = parseResultJson<{
        errors: Record<string, string>,
        scalars: Record<string, unknown>,
        views: {
          f64Dst: number[],
          f64Total: number,
          i32Dst: number[],
          i32Sum: number,
          u32Dst: number[],
          u32Sum: number,
          i64Dst: string[],
          i64Sum: string,
          u64Dst: string[],
          u64Sum: string,
          u8Dst: number[],
          u8Sum: number
        }
      }>(res.stdout);

      expect(data.errors).toEqual({
        wrongTypedArray: "TypeError",
        wrongTypedArrayReadonly: "TypeError",
        plainArray: "TypeError",
        tooFewArgs: "TypeError",
        tooManyArgs: "TypeError",
        tooFewArgsShim: "TypeError",
        nonBool: "TypeError",
        nonBoolString: "TypeError",
        nonNumberF32: "TypeError",
        nonNumberI8: "TypeError",
        nonIntI8: "RangeError",
        outOfRangeI8High: "RangeError",
        outOfRangeI8Low: "RangeError",
        outOfRangeU8High: "RangeError",
        outOfRangeU8Low: "RangeError",
        nonIntI16: "RangeError",
        outOfRangeI16High: "RangeError",
        outOfRangeI16Low: "RangeError",
        outOfRangeU16High: "RangeError",
        outOfRangeU16Low: "RangeError",
        nonIntI32: "RangeError",
        outOfRangeI32High: "RangeError",
        outOfRangeI32Low: "RangeError",
        outOfRangeU32High: "RangeError",
        outOfRangeU32Low: "RangeError",
        nonBigIntI64: "TypeError",
        outOfRangeI64High: "RangeError",
        outOfRangeI64Low: "RangeError",
        nonBigIntU64: "TypeError",
        outOfRangeU64High: "RangeError",
        outOfRangeU64Low: "RangeError"
      });

      expect(data.scalars).toEqual({
        voidIsUndefined: true,
        voidFlag: 42,
        negTrue: false,
        negFalse: true,
        f32: 3.75,
        f64: 0.1 + 0.2,
        i8: -70,
        u8: 255,
        i16: -28766,
        u16: 65535,
        i32: -1500000000,
        u32: 4000000000,
        i64: "9007199254741000",
        i64Neg: "-9223372036854775808",
        u64: "18446744073709551615"
      });

      expect(data.views).toEqual({
        f64Dst: [2.5, 4.5],
        f64Total: 7,
        i32Dst: [-8, 35],
        i32Sum: 27,
        u32Dst: [30, 4100000000],
        u32Sum: 4100000030,
        i64Dst: ["-9007199254741000", "9007199254741003"],
        i64Sum: "3",
        u64Dst: ["18446744073709551600", "15"],
        u64Sum: "18446744073709551615",
        u8Dst: [0x3c, 0xff, 0xff],
        u8Sum: 0x3c + 0xff + 0xff
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  test("statically links C module objects into a standalone host binary and runs without --c-module", async () => {
    expect(existsSync(STATIC_HOST_ARCHIVE)).toBe(true);
    const dir = makeTempDir("pnp-c-native-static-");
    try {
      const simPath = join(dir, "src", "sim.c");
      const mainPath = join(dir, "src", "main.ts");
      const bundlePath = join(dir, "bundle.js");
      const objDir = join(dir, "c-obj");
      const staticBin = join(dir, `static-host${process.platform === "win32" ? ".exe" : ""}`);

      writeFileWithDirs(simPath, INTEGRATE_C_SOURCE);
      writeFileWithDirs(mainPath, `
        import { integrate } from "./sim.c";

        const position = new Float32Array([0, 10, 20]);
        integrate(position, new Float32Array([2, 4, 6]), 0.5);
        console.log("RESULT:" + JSON.stringify({
          position: Array.from(position),
          exports: globalThis.__partsAndPatternsHost.cModules.list()
        }));
      `);

      const modules = await bundleWithCModules(dir, mainPath, bundlePath);
      expect(modules.length).toBe(1);

      const objectFiles = compileCModulesStaticObjects(modules, objDir);
      const linked = linkStaticHostWithCModules(objectFiles, staticBin);
      expect(linked).toBe(staticBin);
      expect(existsSync(staticBin)).toBe(true);

      // Run WITHOUT --c-module flag — exports must come strictly from static linking
      const res = runNativeHost(staticBin, ["--run", bundlePath], dir);
      expect(res.stderr).toBe("");
      expect(res.status).toBe(0);

      const data = parseResultJson<{
        position: number[],
        exports: Array<{ moduleId: string, name: string }>
      }>(res.stdout);
      expect(data.position).toEqual([1, 12, 23]);
      // The host's own filter kernels are registered ahead of the game's modules.
      expect(data.exports).toEqual([
        { moduleId: "partsandpatterns:filters", name: "less_than" },
        { moduleId: "partsandpatterns:filters", name: "compare_f32" },
        { moduleId: "partsandpatterns:filters", name: "compare_f64" },
        { moduleId: "partsandpatterns:filters", name: "compare_i32" },
        { moduleId: "partsandpatterns:filters", name: "compare_u32" },
        { moduleId: "partsandpatterns:filters", name: "within_circle" },
        { moduleId: "partsandpatterns:filters", name: "within_rect" },
        { moduleId: "partsandpatterns:filters", name: "within_sphere" },
        { moduleId: "src/sim", name: "integrate" }
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("partsandpatterns build statically links imported C modules into the exported executable", () => {
    const dir = makeTempDir("pnp-c-native-build-");
    try {
      const exeName = process.platform === "win32" ? "StaticCProbe.exe" : "StaticCProbe";
      writeFileWithDirs(join(dir, "src", "sim.c"), INTEGRATE_C_SOURCE);
      writeFileWithDirs(join(dir, "partsandpatterns.config.ts"), `
        export default { build: { name: "StaticCProbe" } };
      `);
      writeFileWithDirs(join(dir, "src", "main.ts"), `
        import { createGame } from ${JSON.stringify(APP_INDEX)};
        import { integrate } from "./sim.c";

        const position = new Float32Array([0, 10, 20]);
        integrate(position, new Float32Array([2, 4, 6]), 0.5);
        console.log("RESULT:" + JSON.stringify(Array.from(position)));
        export default createGame();
      `);
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      symlinkSync(CORE_PKG_DIR, join(dir, "node_modules", "partsandpatterns"), "dir");

      const buildRes = spawnSync(process.execPath, [CLI_ENTRY, "build"], {
        cwd: dir,
        encoding: "utf8",
        timeout: 60000
      });
      expect(buildRes.status).toBe(0);
      expect(buildRes.stdout).toContain("Statically linked");
      expect(buildRes.stderr).not.toContain("requires linking the compiled .o files");

      const exportedExe = join(dir, "dist", exeName);
      expect(existsSync(exportedExe)).toBe(true);

      const runRes = runNativeHost(exportedExe, ["--frames", "3"], dir);
      expect(runRes.stderr).toBe("");
      expect(runRes.status).toBe(0);
      expect(parseResultJson<number[]>(runRes.stdout)).toEqual([1, 12, 23]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("linkStaticHostWithCModules throws a clear error when libpartsandpatterns-host-static.a is missing", () => {
    const dir = makeTempDir("pnp-c-missing-archive-");
    try {
      const dummyObj = join(dir, "dummy.o");
      writeFileSync(dummyObj, "");
      expect(() => linkStaticHostWithCModules([dummyObj], join(dir, "out"), { nativeBuildDir: dir }))
        .toThrow(/libpartsandpatterns-host-static\.a/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
