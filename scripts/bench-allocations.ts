// Allocation figures for the benchmarks. Timings come from a host without --count-allocations; the
// same bundle then runs again with it, and the script measures allocations instead of time.
//
// In the embedded script, include ALLOCATION_PROBE_SOURCE. `countingAllocations` is true in the
// second run, where measureAllocations(label, sample) records one variant. `sample` performs one
// pass and returns countAllocations() of the measured part. Print `allocationResults` as the
// last line of JSON. In the benchmark itself, call collectAllocations() with the same bundle.
import { spawnSync } from "node:child_process";

export interface Allocations {
  readonly allocations: number,
  readonly bytes: number
}

/** Per operation, by the label given to measureAllocations. Null on a host that cannot count. */
export type AllocationResults = Readonly<Record<string, Allocations>> | null;

export const ALLOCATION_PROBE_SOURCE = `
const readAllocations = globalThis.__partsAndPatternsHost?.readAllocations;
const countingAllocations = typeof readAllocations === "function";
const allocationResults = {};
const allocationsBefore = new Float64Array(2);
const allocationsAfter = new Float64Array(2);

// The reads allocate nothing, and the result is built after the second one.
function countAllocations(run, argument) {
  readAllocations(allocationsBefore);
  run(argument);
  readAllocations(allocationsAfter);
  return {
    allocations: allocationsAfter[0] - allocationsBefore[0],
    bytes: allocationsAfter[1] - allocationsBefore[1]
  };
}

// Averages a few passes after warming up. \`operations\` is how many one pass performs.
function measureAllocations(label, sample, operations = 1) {
  const WARMUP = 2;
  const PASSES = 3;
  let allocations = 0;
  let bytes = 0;
  for(let pass = -WARMUP; pass < PASSES; pass++) {
    const counted = sample();
    if(pass < 0) continue;
    allocations += counted.allocations;
    bytes += counted.bytes;
  }
  const divisor = PASSES * operations;
  allocationResults[label] = { allocations: allocations / divisor, bytes: bytes / divisor };
}
`;

function runHost(hostBin: string, args: readonly string[]): string {
  const result = spawnSync(hostBin, [...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if(result.status !== 0) {
    throw new Error(`Native host failed (exit ${result.status ?? "unknown"}):\n${result.stderr}\n${result.stdout}`);
  }
  return result.stdout.trim().split("\n").at(-1)!;
}

export function collectAllocations(hostBin: string, bundlePath: string): AllocationResults {
  // An older host ignores the flag and would repeat the whole timed run, so ask it first.
  const probe = "console.log(typeof globalThis.__partsAndPatternsHost?.readAllocations)";
  if(runHost(hostBin, ["--count-allocations", "--eval", probe]) !== "function") return null;
  return JSON.parse(runHost(hostBin, ["--count-allocations", "--run", bundlePath])) as Record<string, Allocations>;
}

export const ALLOCATION_HEADER = "Allocs/op".padStart(12) + "Bytes/op".padStart(12);

function formatFigure(value: number): string {
  return String(Math.round(value * 100) / 100).padStart(12);
}

export function formatAllocations(counted: Allocations | null): string {
  if(!counted) return "-".padStart(12) + "-".padStart(12);
  return formatFigure(counted.allocations) + formatFigure(counted.bytes);
}

export function allocationNote(results: AllocationResults): string {
  return results
    ? "Allocs/op and Bytes/op: QuickJS allocations and requested bytes, from a separate untimed run"
    : "Allocation per operation: not available (the native host cannot count allocations)";
}
