import { expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedShader, shaderKey } from "../src/cli/shader-cache.ts";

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
