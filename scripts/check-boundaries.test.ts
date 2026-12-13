import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkBoundaries } from "./check-boundaries.ts";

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
});
