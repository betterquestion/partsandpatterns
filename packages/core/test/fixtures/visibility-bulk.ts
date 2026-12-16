import { createGame } from "../../src/app/index.ts";
import { AssetFeature } from "../../src/assets/index.ts";
import { changed, Component, query } from "../../src/ecs/index.ts";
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
