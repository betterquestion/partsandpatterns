import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkBoundaries, checkRepoHygiene } from "./check-boundaries.ts";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string>, extraDirs: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "partsandpatterns-boundaries-"));
  tempDirs.push(dir);

  for(const relDir of extraDirs) {
    mkdirSync(join(dir, relDir), { recursive: true });
  }
  for(const [relPath, content] of Object.entries(files)) {
    const fullPath = join(dir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }

  return dir;
}

afterEach(() => {
  while(tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("scripts/check-boundaries", () => {
  it("passes on a valid fixture including comments, strings, and method calls named require", () => {
    const dir = createFixture({
      "packages/core/src/index.ts": "export * from \"./ecs/index.ts\";\n",
      "packages/core/src/math/index.ts": "export const pi = 3.14;\n",
      "packages/core/src/ecs/index.ts": [
        "import { pi } from \"../math/index.ts\";",
        "// import(\"node:fs\") and Bun.file(\"ignored\") and import.meta.dir",
        "export const msg = \"require('node:path') and Bun.spawn and import.meta.dir\";",
        "export function check(ctx: { require(name: string): number }) { return ctx.require(\"x\") + pi; }"
      ].join("\n") + "\n",
      "packages/core/src/platform/native-host.ts": "import fs from \"node:fs\";\nexport const ok = Boolean(fs);\n",
      "packages/physics-2d/src/index.ts": "export const dim = 2;\n",
      "packages/physics-3d/src/index.ts": "export const dim = 3;\n"
    });

    const result = checkBoundaries(dir);
    expect(result.violations).toEqual([]);
    expect(result.coreFiles).toBe(4);
    expect(result.packageFiles).toBe(6);
  });

  it("fails when a packages/core/src subdirectory is missing from ALLOWED_DEPS", () => {
    const dir = createFixture(
      { "packages/core/src/undeclared/index.ts": "export const x = 1;\n" },
      ["packages/core/src/empty-undeclared"]
    );

    const result = checkBoundaries(dir);
    expect(result.violations).toContain(
      "packages/core/src/undeclared: undeclared core module \"undeclared\" is missing from ALLOWED_DEPS"
    );
    expect(result.violations).toContain(
      "packages/core/src/empty-undeclared: undeclared core module \"empty-undeclared\" is missing from ALLOWED_DEPS"
    );
  });

  it("fails on Bun-only APIs in physics-2d and physics-3d package sources", () => {
    const dir = createFixture({
      "packages/physics-2d/src/backend.ts": "export const f = Bun.file(\"x\");\n",
      "packages/physics-3d/src/backend.ts": "export const d = import.meta.dir;\n"
    });

    const result = checkBoundaries(dir);
    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toContain("packages/physics-2d/src/backend.ts");
    expect(result.violations[1]).toContain("packages/physics-3d/src/backend.ts");
  });

  it("catches dynamic import() and require() for DAG and host-only boundary violations", () => {
    const dir = createFixture({
      "packages/core/src/math/index.ts": [
        "export async function badDynamic() { return import(\"../render/index.ts\"); }",
        "export async function badDirImport() { return import(\"../render\"); }",
        "export function badRequire() { return require(\"../ecs/index.ts\"); }",
        "export function badResolve() { return require.resolve(\"node:fs\"); }",
        "export async function badHost() { return import(`@partsandpatterns/native`); }",
        "export type BadType = import(\"../app/index.ts\").App;"
      ].join("\n") + "\n"
    });

    const result = checkBoundaries(dir);
    expect(result.violations).toEqual([
      "packages/core/src/math/index.ts: module \"math\" cannot import from \"render\" (allowed: [])",
      "packages/core/src/math/index.ts: module \"math\" cannot import from \"render\" (allowed: [])",
      "packages/core/src/math/index.ts: module \"math\" cannot import from \"ecs\" (allowed: [])",
      "packages/core/src/math/index.ts: forbidden host-only import \"node:fs\" in runtime module \"math\"",
      "packages/core/src/math/index.ts: forbidden host-only import \"@partsandpatterns/native\" in runtime module \"math\"",
      "packages/core/src/math/index.ts: module \"math\" cannot import from \"app\" (allowed: [])"
    ]);
  });

  it("forbids core tests from importing examples or sibling packages", () => {
    const dir = createFixture({
      "packages/core/test/nested/bad.test.ts": [
        "import game from \"../../../../examples/basic/src/main.ts\";",
        "import { dim } from \"../../../physics-2d/src/index.ts\";",
        "export async function lazy() { return import(\"../../../upscaling/src/index.ts\"); }",
        "import host from \"@partsandpatterns/native\";"
      ].join("\n") + "\n"
    });

    expect(checkBoundaries(dir).violations).toEqual([
      "../../../../examples/basic/src/main.ts",
      "../../../physics-2d/src/index.ts",
      "../../../upscaling/src/index.ts",
      "@partsandpatterns/native"
    ].map(spec => `packages/core/test/nested/bad.test.ts: core tests cannot import "${spec}" from examples/ or a sibling package`));
  });

  it("allows core tests to import core sources, fixtures, and third-party modules", () => {
    const dir = createFixture({
      "packages/core/test/fixtures/scene/src/main.ts": "import { createGame } from \"../../../../src/app/index.ts\";\n",
      "packages/core/test/ok.test.ts": [
        "import { it } from \"bun:test\";",
        "import { createGame } from \"partsandpatterns/app\";",
        "import scene from \"./fixtures/scene/src/main.ts\";",
        "const source = \"import game from '../../../examples/basic/src/main.ts';\";"
      ].join("\n") + "\n"
    });

    expect(checkBoundaries(dir).violations).toEqual([]);
  });
});

describe("scripts/check-boundaries repository hygiene", () => {
  const license = "MIT License\n\nCopyright (c) 2026 betterquestion\n";
  const mit = JSON.stringify({ license: "MIT" });
  const scripts = {
    start: "bun partsandpatterns",
    build: "bun partsandpatterns build",
    clean: "bun -e \"rmSync('dist', { recursive: true, force: true })\""
  };

  it("passes with a MIT license, MIT manifests, and standard example scripts", () => {
    const dir = createFixture({
      LICENSE: license,
      "package.json": mit,
      "packages/core/package.json": mit,
      "packages/physics-shared/src/index.ts": "export {};\n",
      "examples/basic/package.json": JSON.stringify({ scripts }),
      "examples/test/examples.test.ts": "export {};\n"
    });

    expect(checkRepoHygiene(dir)).toEqual([]);
  });

  it("fails when the root LICENSE is missing", () => {
    const dir = createFixture({ "package.json": mit });

    expect(checkRepoHygiene(dir)).toEqual(["LICENSE: missing root license file"]);
  });

  it("fails when the root LICENSE text or a workspace license field is wrong", () => {
    const dir = createFixture({
      LICENSE: "Apache License\n",
      "package.json": mit,
      "packages/core/package.json": JSON.stringify({ license: "ISC" }),
      "packages/native/package.json": "{}"
    });

    expect(checkRepoHygiene(dir)).toEqual([
      "LICENSE: missing \"MIT License\"",
      "LICENSE: missing \"Copyright (c) 2026 betterquestion\"",
      "packages/core/package.json: \"license\" must be \"MIT\"",
      "packages/native/package.json: \"license\" must be \"MIT\""
    ]);
  });

  it("fails when an example is missing its manifest or standard scripts", () => {
    const dir = createFixture(
      {
        LICENSE: license,
        "examples/basic/package.json": JSON.stringify({ scripts: { ...scripts, start: "bun run main.ts", clean: "true" } }),
        "examples/bare/package.json": "{}"
      },
      ["examples/empty"]
    );

    expect(checkRepoHygiene(dir)).toEqual([
      "examples/bare/package.json: script \"start\" must be \"bun partsandpatterns\"",
      "examples/bare/package.json: script \"build\" must be \"bun partsandpatterns build\"",
      "examples/bare/package.json: script \"clean\" must remove dist with rmSync('dist', ...)",
      "examples/basic/package.json: script \"start\" must be \"bun partsandpatterns\"",
      "examples/basic/package.json: script \"clean\" must remove dist with rmSync('dist', ...)",
      "examples/empty/package.json: missing example package.json"
    ]);
  });
});
