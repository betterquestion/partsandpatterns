import { createGame } from "../../src/app/index.ts";
import { AssetFeature } from "../../src/assets/index.ts";
import { changed, Component, mut, query } from "../../src/ecs/index.ts";
import { getNativeHostGlobal } from "../../src/platform/index.ts";
import { InheritedVisibility, RenderFeature, Visibility } from "../../src/render/index.ts";
import { ChildOf, TransformFeature } from "../../src/transform/index.ts";

const host = getNativeHostGlobal()!;
const bulk = host.propagateVisibility!;
if(!bulk) throw new Error("Missing visibility binding");

function run(native: boolean) {
  let calls = 0;
  function wrapped(...args: Parameters<typeof bulk>) {
    calls++;
    bulk(...args);
  }
  Object.assign(host, { propagateVisibility: native ? wrapped : undefined });
  const game = createGame({ mode: "release" }).use(AssetFeature).use(TransformFeature).use(RenderFeature).start();
  const world = game.world;
  const tag = Component.Tag("Alternate");
  const hidden = world.spawn(Visibility({ mode: "hidden" }));
  const other = world.spawn(Visibility());
  const middle = world.spawn(ChildOf(hidden));
  const child = world.spawn(Visibility(), ChildOf(middle), tag);
  const leaf = world.spawn(Visibility(), ChildOf(child));
  const dirty = world.query(query({ v: InheritedVisibility }).where(changed(InheritedVisibility)));
  const snapshots: number[][] = [];
  function frame() {
    game.frame(1 / 60);
    snapshots.push([Number(world.get(child, InheritedVisibility)!.visible), Number(world.get(leaf, InheritedVisibility)!.visible), dirty.count()]);
    dirty._setLastRunTick(world.changeTick);
  }
  frame();
  frame();
  world.get(child, Visibility)!.mode = "visible";
  frame();
  world.get(child, Visibility)!.mode = "inherited";
  world.add(middle, ChildOf(other));
  frame();
  world.add(other, tag);
  world.get(other, Visibility)!.mode = "hidden";
  frame();
  world.remove(other, Visibility);
  frame();
  world.removeRelation(middle, ChildOf, other);
  world.despawn(hidden);
  frame();
  game.destroy();
  if(native && !calls) throw new Error("No native propagation");
  return snapshots;
}

const expected = run(false);
const actual = run(true);
if(JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error(JSON.stringify({ expected, actual }));

function runEdgeCases(native: boolean) {
  let calls = 0;
  function wrapped(...args: Parameters<typeof bulk>) {
    calls++;
    bulk(...args);
  }
  Object.assign(host, { propagateVisibility: native ? wrapped : undefined });
  const game = createGame({ mode: "release" }).use(AssetFeature).use(TransformFeature).use(RenderFeature).start();
  const world = game.world;
  const FlatTag = Component.Tag("VisFlat");
  const MixedTag = Component.Tag("VisMixed");

  // Unparented entities sharing pure-flat archetype
  const flatA = world.spawn(FlatTag, Visibility());
  const flatB = world.spawn(FlatTag, Visibility({ mode: "hidden" }));
  const flatC = world.spawn(FlatTag, Visibility());

  // Mixed archetype: unparented + nested hierarchy with multiple vis-less intermediates
  const unparented = world.spawn(MixedTag, Visibility());
  const hiddenRoot = world.spawn(MixedTag, Visibility({ mode: "hidden" }));
  const visibleRoot = world.spawn(MixedTag, Visibility({ mode: "visible" }));
  const inheritedRoot = world.spawn(MixedTag, Visibility({ mode: "inherited" }));
  const mid1 = world.spawn(ChildOf(hiddenRoot));
  const mid2 = world.spawn(ChildOf(mid1));
  const child = world.spawn(MixedTag, ChildOf(mid2), Visibility());
  const grandChild = world.spawn(MixedTag, ChildOf(child), Visibility());
  const underInheritedRoot = world.spawn(MixedTag, ChildOf(inheritedRoot), Visibility());
  const vislessRoot = world.spawn();
  const vislessMid = world.spawn(ChildOf(vislessRoot));
  const underVisless = world.spawn(MixedTag, ChildOf(vislessMid), Visibility());

  // Second subtree for cascading despawn
  const cascadeRoot = world.spawn(MixedTag, Visibility({ mode: "hidden" }));
  const cascadeMid = world.spawn(ChildOf(cascadeRoot));
  const cascadeLeaf = world.spawn(MixedTag, ChildOf(cascadeMid), Visibility());

  const tracked = [flatA, flatB, flatC, unparented, hiddenRoot, visibleRoot, inheritedRoot, child, grandChild, underInheritedRoot, underVisless, cascadeRoot, cascadeLeaf];
  const dirty = world.query(query({ v: InheritedVisibility }).where(changed(InheritedVisibility)));
  const snapshots: number[][] = [];
  function snap() {
    game.frame(1 / 60);
    const row: number[] = [];
    for(const e of tracked) {
      row.push(world.alive(e) ? Number(world.get(e, InheritedVisibility)!.visible) : -1);
    }
    row.push(dirty.count());
    dirty._setLastRunTick(world.changeTick);
    snapshots.push(row);
  }

  // Initial propagation (child, grandChild, cascadeLeaf hidden; underInheritedRoot, underVisless visible)
  snap();
  // Flip inheritedRoot to hidden (regression test: no self-cycle in child->parent edges!)
  world.get(inheritedRoot, Visibility)!.mode = "hidden";
  snap();
  // Flip hiddenRoot to visible, child stays inherited -> becomes visible
  world.get(hiddenRoot, Visibility)!.mode = "visible";
  snap();
  // Despawn flatB (row swap in pure-flat archetype) and unparented (row swap in mixed archetype)
  world.despawn(flatB);
  world.despawn(unparented);
  snap();
  // Reparent mid1 under inheritedRoot (now hidden)
  world.add(mid1, ChildOf(inheritedRoot));
  snap();
  // Remove Visibility from inheritedRoot -> becomes vis-less ancestor, descendants turn visible
  world.remove(inheritedRoot, Visibility);
  snap();
  // Attach flatA under cascadeRoot (hidden)
  world.addRelation(flatA, ChildOf, cascadeRoot);
  snap();
  // Cascading despawn of cascadeRoot removes cascadeRoot, cascadeMid, cascadeLeaf, and flatA
  world.despawn(cascadeRoot);
  snap();
  // Attach flatC under vislessRoot and give vislessRoot Visibility(hidden)
  world.addRelation(flatC, ChildOf, vislessRoot);
  world.add(vislessRoot, Visibility({ mode: "hidden" }));
  snap();
  // Detach vislessMid from vislessRoot -> underVisless becomes visible again
  world.removeRelation(vislessMid, ChildOf, vislessRoot);
  snap();

  game.destroy();
  if(native && !calls) throw new Error("No native propagation in edge cases");
  return snapshots;
}

const edgeExpected = runEdgeCases(false);
const edgeActual = runEdgeCases(true);
if(JSON.stringify(edgeExpected) !== JSON.stringify(edgeActual)) throw new Error(JSON.stringify({ edgeExpected, edgeActual }));

console.log(JSON.stringify(actual));

function rejectsInvalidColumns(parents: Uint32Array, count: number) {
  try {
    bulk(new Uint8Array(1), parents, 0, count, new Uint8Array(1), new Uint32Array(1), 1);
  } catch (error) {
    if(error instanceof RangeError) return;
    throw error;
  }
  throw new Error("Expected invalid visibility input to fail");
}
rejectsInvalidColumns(new Uint32Array([1]), 1);
rejectsInvalidColumns(new Uint32Array([0]), 2);

function runInvalidationPaths(native: boolean) {
  let calls = 0;
  function wrapped(...args: Parameters<typeof bulk>) {
    calls++;
    bulk(...args);
  }
  Object.assign(host, { propagateVisibility: native ? wrapped : undefined });
  const game = createGame({ mode: "release" }).use(AssetFeature).use(TransformFeature).use(RenderFeature).start();
  const world = game.world;
  const FlatTag = Component.Tag("VisInvFlat");
  const root = world.spawn(FlatTag, Visibility({ mode: "visible" }));
  const child = world.spawn(FlatTag, Visibility({ mode: "inherited" }), ChildOf(root));
  const peer = world.spawn(FlatTag, Visibility({ mode: "visible" }));
  const mutVisQuery = world.query(query({ v: mut(Visibility) }));
  const mutIvQuery = world.query(query({ iv: mut(InheritedVisibility) }));
  const dirty = world.query(query({ v: InheritedVisibility }).where(changed(InheritedVisibility)));
  const tracked = [root, child, peer];
  const snapshots: number[][] = [];
  const callCounts: number[] = [];

  function snap() {
    game.frame(1 / 60);
    const row: number[] = [];
    for(const e of tracked) {
      row.push(world.alive(e) ? Number(world.get(e, InheritedVisibility)!.visible) : -1);
    }
    row.push(dirty.count());
    dirty._setLastRunTick(world.changeTick);
    snapshots.push(row);
    callCounts.push(calls);
  }

  // Initial build + propagation
  snap();
  // Steady-state frame: native propagate should be completely skipped
  snap();
  // Mutating Visibility.mode via world.get
  world.get(root, Visibility)!.mode = "hidden";
  snap();
  // Steady-state frame after world.get
  snap();
  // Mutating Visibility.mode via query({ v: mut(Visibility) })
  const rootRow = mutVisQuery.get(root)!;
  rootRow.v.mode = "visible";
  snap();
  // Steady-state frame after mut() query write
  snap();
  // Read-only iteration of mut(Visibility) must not invalidate
  for(const row of mutVisQuery) {
    void row.v.mode;
  }
  snap();
  // Mutating Visibility.mode via world.add overwrite on same archetype
  world.add(root, Visibility({ mode: "hidden" }));
  snap();
  // Mutating InheritedVisibility directly via world.get -> restored next frame
  world.get(child, InheritedVisibility)!.visible = true;
  snap();
  // Mutating InheritedVisibility directly via query({ iv: mut(InheritedVisibility) }) -> restored next frame
  mutIvQuery.get(child)!.iv.visible = true;
  snap();
  // Mutating Visibility via chunks() -> propagates next frame
  for(const chunk of mutVisQuery.chunks()) {
    for(let i = 0; i < chunk.count; i++) {
      if(chunk.entities[i] === root) chunk.columns.v.mode[i] = "visible";
    }
  }
  snap();
  // Reparent child under peer after hiding peer
  world.get(peer, Visibility)!.mode = "hidden";
  world.add(child, ChildOf(peer));
  snap();
  // Despawn root (row-swap in FlatTag archetype)
  world.despawn(root);
  snap();

  game.destroy();
  if(native) {
    // Steady frames (indices 1, 3, 5, 6) must not invoke native propagate
    for(const steadyIdx of [1, 3, 5, 6]) {
      if(callCounts[steadyIdx] !== callCounts[steadyIdx - 1]) {
        throw new Error(`Expected steady frame ${steadyIdx} to skip propagate: ${JSON.stringify(callCounts)}`);
      }
    }
    // Mutating frames must invoke native propagate
    for(const dirtyIdx of [2, 4, 7, 8, 9, 10, 11, 12]) {
      if(callCounts[dirtyIdx]! <= callCounts[dirtyIdx - 1]!) {
        throw new Error(`Expected dirty frame ${dirtyIdx} to run propagate: ${JSON.stringify(callCounts)}`);
      }
    }
  }
  return snapshots;
}

const invExpected = runInvalidationPaths(false);
const invActual = runInvalidationPaths(true);
if(JSON.stringify(invExpected) !== JSON.stringify(invActual)) {
  throw new Error(JSON.stringify({ invExpected, invActual }));
}
