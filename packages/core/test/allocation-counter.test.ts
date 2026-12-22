// The --count-allocations counter of the embedded QuickJS host.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { assertNativeHostBuilt } from "../src/native/index.ts";

const SCRIPT = `
const read = globalThis.__partsAndPatternsHost.readAllocations;
const before = new Float64Array(2);
const after = new Float64Array(2);

function measure(run) {
  read(before);
  run();
  read(after);
  return { count: after[0] - before[0], bytes: after[1] - before[1] };
}

// Filled up front, so that storing into it allocates nothing.
const kept = Array.from({ length: 1000 }, () => null);
let sum = 0;
let error = "";
try {
  read(new Float64Array(1));
} catch(err) {
  error = err.name;
}

console.log(JSON.stringify({
  empty: measure(() => {}),
  arithmetic: measure(() => {
    for(let i = 0; i < 100000; i++) sum += i * 0.5;
  }),
  objects: measure(() => {
    for(let i = 0; i < 1000; i++) kept[i] = { payload: i };
  }),
  // Freed as soon as they are made, so the heap does not grow.
  garbage: measure(() => {
    for(let i = 0; i < 100; i++) new ArrayBuffer(4096);
  }),
  growth: measure(() => {
    const values = [];
    for(let i = 0; i < 10000; i++) values.push(i);
  }),
  error
}));
`;

function runHost(args: readonly string[]): string {
  const result = spawnSync(assertNativeHostBuilt(), [...args], { encoding: "utf8" });
  if(result.status !== 0) throw new Error(`Native host failed (${result.status}): ${result.stderr}\n${result.stdout}`);
  return result.stdout.trim();
}

describe("native allocation counter", () => {
  test("is absent without --count-allocations", () => {
    expect(runHost(["--eval", "console.log(typeof globalThis.__partsAndPatternsHost.readAllocations)"])).toBe("undefined");
  });

  test("counts allocations and requested bytes cumulatively", () => {
    const output = JSON.parse(runHost(["--count-allocations", "--eval", SCRIPT]));
    expect(output.empty).toEqual({ count: 0, bytes: 0 });
    expect(output.arithmetic).toEqual({ count: 0, bytes: 0 });
    // The object and its property storage, plus an empty shape when no empty object keeps one alive.
    expect(output.objects.count).toBeGreaterThanOrEqual(2000);
    expect(output.objects.count).toBeLessThanOrEqual(3010);
    expect(output.objects.bytes).toBeGreaterThan(1000 * 16);
    expect(output.garbage.count).toBeGreaterThanOrEqual(100);
    expect(output.garbage.bytes).toBeGreaterThanOrEqual(100 * 4096);
    // Reallocation counts the added bytes, not each new size in full.
    expect(output.growth.count).toBeGreaterThan(5);
    expect(output.growth.count).toBeLessThan(100);
    expect(output.growth.bytes).toBeGreaterThan(10000 * 8);
    expect(output.growth.bytes).toBeLessThan(10000 * 16 * 3);
    expect(output.error).toBe("RangeError");
  });
});
