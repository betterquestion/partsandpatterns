import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveNativeHostArtifact } from "../src/native/index.ts";

it("matches JS hierarchy propagation through reparenting, removal and row swaps", async () => {
  const outdir = mkdtempSync(join(tmpdir(), "transform-test-"));
  try {
    const build = await Bun.build({ entrypoints: [join(import.meta.dir, "fixtures/transform-bulk.ts")], outdir, format: "iife" });
    if(!build.success) throw new Error(String(build.logs));
    const result = Bun.spawnSync([resolveNativeHostArtifact().path, "--run", build.outputs[0]!.path]);
    if(result.exitCode) throw new Error(result.stderr.toString());
    expect(result.stdout.toString()).toContain("[100,99,0,1,100,99,99]");
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});
