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
      if(move) for(const { t } of movers) t.position.x += 0.25;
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

function runEdgeCases(native: boolean) {
  let calls = 0;
  function wrapped(...args: Parameters<typeof bulk>) {
    calls++;
    return bulk(...args);
  }
  Object.assign(host, { propagateTransforms: native ? wrapped : undefined });
  const game = createGame({ mode: "release" }).use(TransformFeature).start();
  const world = game.world;
  const FlatTag = Component.Tag("Flat");
  const MixedTag = Component.Tag("Mixed");

  // Pure-flat archetype entities (no ChildOf edges)
  const flatA = world.spawn(FlatTag, Transform.fromXYZ(1, 2, 3));
  const flatB = world.spawn(FlatTag, Transform.fromXYZ(4, 5, 6));
  const flatC = world.spawn(FlatTag, Transform.fromXYZ(7, 8, 9));

  // Mixed archetype: both unparented and parented entities sharing the same archetype
  const unparented1 = world.spawn(MixedTag, Transform.fromXYZ(100, 0, 0));
  const root = world.spawn(MixedTag, Transform.fromXYZ(10, 0, 0));
  const unparented2 = world.spawn(MixedTag, Transform.fromXYZ(200, 0, 0));
  const midNoTransform1 = world.spawn(ChildOf(root));
  const midNoTransform2 = world.spawn(ChildOf(midNoTransform1));
  const child = world.spawn(MixedTag, ChildOf(midNoTransform2), Transform.fromXYZ(2, 3, 0));
  const leaf = world.spawn(MixedTag, ChildOf(child), Transform.fromXYZ(0, 0, 4));
  const unparented3 = world.spawn(MixedTag, Transform.fromXYZ(300, 0, 0));

  // Second hierarchy root to test reparenting and cascading despawn
  const root2 = world.spawn(MixedTag, Transform.fromXYZ(-5, 20, 0));
  const cascadeChild = world.spawn(MixedTag, ChildOf(root2), Transform.fromXYZ(1, 1, 0));
  const cascadeMid = world.spawn(ChildOf(cascadeChild));
  const cascadeLeaf = world.spawn(MixedTag, ChildOf(cascadeMid), Transform.fromXYZ(0, 2, 1));

  const tracked = [flatA, flatB, flatC, unparented1, root, unparented2, child, leaf, unparented3, root2, cascadeChild, cascadeLeaf];
  const snapshots: number[][] = [];
  function snap() {
    game.frame(1 / 60);
    const row: number[] = [];
    for(const e of tracked) {
      if(world.alive(e)) {
        row.push(...world.get(e, GlobalTransform)!.matrix.toMat4().data);
      } else {
        row.push(-999);
      }
    }
    snapshots.push(row);
  }

  // Initial propagation
  snap();
  // Move root and an unparented entity in the same archetype
  world.advanceTick();
  world.get(root, Transform)!.position.x = 15;
  world.get(unparented2, Transform)!.position.y = 50;
  snap();
  // Attach a previously pure-flat entity to root (transitions archetype out of flatCache)
  world.addRelation(flatA, ChildOf, root);
  snap();
  // Despawn flatB (swap-removes flatC in pure-flat archetype) and unparented1 (row swap in mixed archetype)
  world.despawn(flatB);
  world.despawn(unparented1);
  snap();
  // Reparent midNoTransform1 to root2
  world.add(midNoTransform1, ChildOf(root2));
  snap();
  // Move root2 -> propagates through transform-less intermediates to child & leaf AND cascadeChild & cascadeLeaf
  world.advanceTick();
  world.get(root2, Transform)!.position.z = 7;
  snap();
  // Detach flatA back to unparented root
  world.removeRelation(flatA, ChildOf, root);
  snap();
  // Cascading despawn of root2 removes root2, midNoTransform1, midNoTransform2, child, leaf, cascadeChild, cascadeMid, cascadeLeaf
  world.despawn(root2);
  snap();
  // Idle frame after cascade
  snap();
  // Spawn fresh unparented entity into MixedTag archetype after cascade
  const reborn = world.spawn(MixedTag, Transform.fromXYZ(9, 9, 9));
  game.frame(1 / 60);
  snapshots.push([...world.get(reborn, GlobalTransform)!.matrix.toMat4().data]);

  game.destroy();
  if(native && !calls) throw new Error("No bulk calls in edge cases");
  return snapshots;
}

const edgeRef = runEdgeCases(false);
const edgeActual = runEdgeCases(true);
if(JSON.stringify(edgeRef) !== JSON.stringify(edgeActual)) throw new Error(JSON.stringify({ edgeRef, edgeActual }));

console.log(JSON.stringify(actual.map(row => row[0])));
