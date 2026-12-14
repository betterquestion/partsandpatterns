import { expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveNativeHostArtifact } from "../src/native/index.ts";

it("keeps sync and worker reads and nested saves beneath their configured roots", () => {
  const tmp = mkdtempSync(join(tmpdir(), "pp-sandbox-"));
  const root = join(tmp, "game");
  const outside = join(tmp, "game-other");
  try {
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(join(outside, "original"), "unchanged");
    symlinkSync(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    if(process.platform !== "win32") {
      symlinkSync(join(outside, "original"), join(root, "leaf"));
      symlinkSync(join(outside, "created"), join(root, "dangling"));
    }

    const script = `
const fs = globalThis.__partsAndPatternsHost.fs;
const data = new Uint8Array([7, 8]);
function rejects(fn) {
  try { fn(); } catch { return; }
  throw Error("unexpected sandbox access");
}
for (const path of ["linked/original", "linked/nested/file", "../game-other/original", "C:file"]) {
  if (fs.assetExists(path)) throw Error(path);
  rejects(() => fs.readAssetText(path));
  rejects(() => fs.readSaveBytes(path));
  rejects(() => fs.writeSaveBytes(path, data));
}
${process.platform === "win32" ? "" : `
rejects(() => fs.readAssetBytes("leaf"));
rejects(() => fs.writeSaveBytes("leaf", data));
rejects(() => fs.writeSaveBytes("dangling", data));`}
fs.writeSaveBytes("slot/./sprite..2.png", data);
if (fs.readSaveBytes("slot/sprite..2.png")[1] !== 8) throw Error("round trip");
fs.readAssetBytesAsync("linked/original").then(
  () => console.log("unexpected worker access"),
  () => console.log("blocked")
);`;
    const result = Bun.spawnSync(
      [resolveNativeHostArtifact().path, "--assets", root, "--save-dir", root, "--eval", script],
      { stdout: "pipe", stderr: "pipe" }
    );
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe("blocked");
    expect(readFileSync(join(outside, "original"), "utf8")).toBe("unchanged");
    expect(existsSync(join(outside, "created"))).toBe(false);
    expect(existsSync(join(outside, "nested"))).toBe(false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
