import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveNativeHostArtifact } from "../src/native/index.ts";

it("matches JS extraction across layers, hidden meshes and offscreen casters", async () => {
  const outdir = mkdtempSync(join(tmpdir(), "mesh-culling-"));
  try {
    const build = await Bun.build({ entrypoints: [join(import.meta.dir, "fixtures/mesh-culling.ts")], outdir, format: "iife" });
    if(!build.success) throw new Error(String(build.logs));
    const result = Bun.spawnSync([resolveNativeHostArtifact().path, "--run", build.outputs[0]!.path]);
    if(result.exitCode) throw new Error(result.stderr.toString());
    expect(result.stdout.toString()).toContain("[[1,2],[1,0]]");
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});

it("matches JS mesh extraction, sorting, materials, layers, shadows, and mixed temporal cameras via native bulk path (#168)", async () => {
  const outdir = mkdtempSync(join(tmpdir(), "mesh-bulk-"));
  try {
    const build = await Bun.build({ entrypoints: [join(import.meta.dir, "fixtures/mesh-bulk.ts")], outdir, format: "iife" });
    if(!build.success) throw new Error(String(build.logs));
    const result = Bun.spawnSync([resolveNativeHostArtifact().path, "--run", build.outputs[0]!.path]);
    if(result.exitCode) throw new Error(result.stderr.toString() || result.stdout.toString());
    const out = JSON.parse(result.stdout.toString().trim().split("\n").pop()!);
    expect(out.ok).toBe(true);
    expect(out.noTemporalBulkCalls).toBe(2);
    expect(out.noTemporalDrawMeshCalls).toBeLessThan(out.noTemporalRefDrawMeshCalls);
    expect(out.mixedTemporalBulkCalls).toBe(1);
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
});
