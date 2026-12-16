import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveNativeHostArtifact } from "../src/native/index.ts";

it("matches visibility and change ticks across mode edits, reparenting and row swaps", async () => {
  const outdir = mkdtempSync(join(tmpdir(), "visibility-test-"));
  try {
    const build = await Bun.build({ entrypoints: [join(import.meta.dir, "fixtures/visibility-bulk.ts")], outdir, format: "iife" });
    if(!build.success) throw new Error(String(build.logs));
    const result = Bun.spawnSync([resolveNativeHostArtifact().path, "--run", build.outputs[0]!.path]);
    if(result.exitCode) throw new Error(result.stderr.toString());
    expect(result.stdout.toString()).toContain("[0,0,0]");
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});
