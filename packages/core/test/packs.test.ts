import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLayout, writePacks } from "../src/cli/packs.ts";

test("packs are reproducible and preserve surviving assignments across edits", () => {
  const dir = mkdtempSync(join(tmpdir(), "packs-"));
  const root = join(dir, "assets");
  const layout = join(dir, "layout.json");
  try {
    const options = { maxPackSize: 50, packs: { music: ["*.ogg"], other: ["*.ogg"] } };
    expect(writePacks(root, join(dir, "empty")).packs).toEqual([{ name: "game-000.pak", checksum: 0 }]);
    function put(name: string, value: string) { return writeFileSync(join(root, name), value); }
    mkdirSync(root);
    put("c", "12345678");
    put("b", "12345678");
    put("a.ogg", "a".repeat(100));
    const first = writePacks(root, join(dir, "one"), options);
    expect(first.packs.map(p => p.name)).toEqual(["game-000.pak", "game-001.pak", "music-000.pak"]);
    writeFileSync(layout, JSON.stringify(first.layout));
    expect(writePacks(root, join(dir, "two"), options)).toEqual(first);
    function bytes(build: string, file: string) { return readFileSync(join(dir, build, file)); }
    for(const { name } of first.packs) expect(bytes("one", name)).toEqual(bytes("two", name));
    put("a", "12345678");
    put("b", "edited");
    rmSync(join(root, "a.ogg"));
    const third = writePacks(root, join(dir, "three"), options, readLayout(layout));
    expect(new Map(third.layout.entries).get("a")).toBe("game-002.pak");
    expect(bytes("one", "game-001.pak")).toEqual(bytes("three", "game-001.pak"));
    expect(bytes("one", "game-000.pak")).not.toEqual(bytes("three", "game-000.pak"));
    expect(third.packs.some(p => p.name.startsWith("music"))).toBe(false);
    put("a", "a".repeat(2048));
    writePacks(root, join(dir, "four"), { compression: "deflate", maxPackSize: "1KB" });
    expect(bytes("four", "game-000.pak").length).toBeLessThan(256);
    expect(() => writePacks(root, join(dir, "bad"), { maxPackSize: "0MB" })).toThrow();
    symlinkSync(layout, join(root, "link"));
    expect(() => writePacks(root, join(dir, "bad"))).toThrow(/symbolic link/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
