import { createGame, system, Update } from "../../src/app/index.ts";
import { Profiler } from "../../src/diagnostics/index.ts";
import { Component, mut, query } from "../../src/ecs/index.ts";
import { getNativeHostGlobal } from "../../src/platform/index.ts";
import { ChildOf, GlobalTransform, Transform, TransformFeature, TransformStats } from "../../src/transform/index.ts";

const host = getNativeHostGlobal()!;
const bulk = host.propagateTransforms!;
if(!bulk) throw new Error("Missing native transforms");
const Moving = Component.Tag("Moving");

function run(native: boolean, count: number) {
  let calls = 0;
  function wrapped(...args: Parameters<typeof bulk>) {
    calls++;
    return bulk(...args);
  }
  Object.assign(host, { propagateTransforms: native ? wrapped : undefined });
  const profiler = new Profiler({ now: host.nowMs });
  let move = true;
  const game = createGame({ mode: "release" }).use(TransformFeature).use(profiler)
    .addSystem(Update, system({ movers: query({ t: mut(Transform) }).where(Moving) }, ({ movers }) => {
      if(move) for(const [, { t }] of movers) t.position.x += 0.25;
    })).start();
  const world = game.world;
  const root = world.spawn(Moving, Transform({ scale: [-2, 3, 1], rotation: { x: 0, y: 0, z: 0.6, w: 0.8 } }));
  const mid = world.spawn(ChildOf(root));
  const leaf = world.spawn(Transform.fromXYZ(1, 2, 3), ChildOf(mid));
  const other = world.spawn(Transform.fromXYZ(7, 8, 9));
  for(let i = 3; i < count; i++) world.spawn(Transform.fromXYZ(i, 2, 3), ChildOf(root));
  const snapshots: number[][] = [];
  function frame() {
    game.frame(1 / 60);
    snapshots.push([world.requireResource(TransformStats).lastUpdatedCount, ...world.get(leaf, GlobalTransform)!.matrix.toMat4().data]);
  }
  frame();
  frame();
  move = false;
  frame();
  world.add(mid, ChildOf(other));
  frame();
  world.add(other, Moving);
  move = true;
  frame();
  world.remove(other, Transform);
  frame();
  world.add(mid, ChildOf(root));
  frame();
  if(count >= 10000) {
    for(let i = 0; i < 33; i++) game.frame(1 / 60);
    const ms = profiler.recentFrames(30).map(f => f.spans.find(s => s.name === "TransformFeature::propagate")!.durationMs);
    console.log(JSON.stringify({ count, native, ms, mean: ms.reduce((a, b) => a + b) / ms.length }));
  }
  game.destroy();
  if(native && !calls) throw new Error("No bulk calls");
  return snapshots;
}

const count = (globalThis as { bench?: boolean }).bench ? 10000 : 100;
const reference = run(false, count);
const actual = run(true, count);
if(JSON.stringify(reference) !== JSON.stringify(actual)) throw new Error(JSON.stringify({ reference, actual }));
console.log(JSON.stringify(actual.map(row => row[0])));
