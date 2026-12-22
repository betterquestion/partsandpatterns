import { describe, expect, it } from "bun:test";
import {
  bool,
  changed,
  color,
  Component,
  entityRef,
  f32,
  handle,
  i32,
  managed,
  mat4,
  mut,
  optional,
  quat,
  query,
  u32,
  vec2,
  vec3,
  vec4,
  World,
  type AnyComponentDef,
  type Entity
} from "../src/ecs/index.ts";
import { lessThan } from "../src/math/index.ts";

const Value = Component.Struct("ChunksValue", { n: f32(0), v: vec3(0, 0, 0), label: managed(() => "none") });
const Extra = Component.Struct("ChunksExtra", { n: f32(0) });
const Flag = Component.Tag("ChunksFlag");
const Mark = Component.Tag("ChunksMark");

function archetypeWith(world: World, ...defs: AnyComponentDef[]) {
  for(const arch of world._archetypes()) {
    if(arch.componentIds.length === defs.length && defs.every(def => arch.has(def.id))) return arch;
  }
  throw new Error("No such archetype");
}

function spawnValues(world: World, count: number, ...extra: Parameters<World["spawn"]>) {
  return Array.from({ length: count }, (_, i) => world.spawn(Value({ n: i }), ...extra));
}

describe("Query.chunks()", () => {
  it("slices live rows and returns managed columns directly", () => {
    const world = new World();
    const entities = spawnValues(world, 3);
    spawnValues(world, 1, Extra(), Flag);
    const source = world.query(query({ value: Value, extra: optional(Extra), flag: optional(Flag) }));

    const [plain, flagged] = [...source.chunks()];
    const arch = archetypeWith(world, Value);
    expect(plain!.count).toBe(3);
    expect([...plain!.entities]).toEqual(entities);
    expect(Object.keys(plain!.columns)).toEqual(["value", "extra", "flag"]);
    expect(Object.keys(plain!.columns.value)).toEqual(["n", "v", "label"]);
    expect([...plain!.columns.value.n]).toEqual([0, 1, 2]);
    expect(plain!.columns.value.v.length).toBe(9);
    expect(plain!.columns.value.label).toBe(arch.columns.get(Value.id)!.label as string[]);
    expect(plain!.columns.value.label.length).toBe(arch.capacity);
    expect(plain!.columns.extra).toBeUndefined();
    expect(plain!.columns.flag).toBeUndefined();
    expect(flagged!.columns.extra!.n.length).toBe(1);
    // Tags have no columns, present or not.
    expect(flagged!.columns.flag).toBeUndefined();

    // Views of the live buffers, not copies.
    arch.columns.get(Value.id)!.n![1] = 42;
    expect(plain!.columns.value.n[1]).toBe(42);
  });

  it("views every column type over the archetype's own buffer", () => {
    const Kinds = Component.Struct("ChunksKinds", {
      f: f32(1),
      u: u32(2),
      i: i32(-3),
      h: handle(),
      flag: bool(true),
      e: entityRef(),
      v2: vec2(1, 2),
      v4: vec4(),
      q: quat(),
      c: color(1, 1, 1, 1),
      m: mat4()
    });
    const world = new World();
    world.spawn(Kinds());
    world.spawn(Kinds());
    const arch = archetypeWith(world, Kinds);
    const [chunk] = [...world.query(query({ kinds: Kinds })).chunks()];
    const columns = chunk!.columns.kinds as unknown as Record<string, Float32Array>;
    for(const fieldName of Kinds.fieldNames) {
      const column = columns[fieldName]!;
      const backing = arch.columns.get(Kinds.id)![fieldName] as Float32Array;
      expect(column.constructor).toBe(backing.constructor);
      expect(column.buffer).toBe(backing.buffer);
      expect(column.byteOffset).toBe(backing.byteOffset);
      expect(column.length).toBe(2 * Kinds.schema[fieldName as keyof typeof Kinds.schema].stride);
      expect([...column]).toEqual([...backing.subarray(0, column.length)]);
    }
    expect(chunk!.entities.constructor).toBe(Float64Array);
    expect(chunk!.entities.buffer).toBe(arch.entities.buffer);
  });

  it("marks the live rows of mutable columns on every scan with the current tick", () => {
    const world = new World();
    spawnValues(world, 3, Extra());
    const arch = archetypeWith(world, Value, Extra);
    const values = arch.changedTicks.get(Value.id)!;
    const extras = arch.changedTicks.get(Extra.id)!;
    const source = world.query(query({ value: mut(Value), extra: Extra }));
    const extraTicks = [...extras];

    for(const tick of [7, 9, 9, 4]) {
      world._setChangeTick(tick);
      values.fill(0);
      for(const _ of source.chunks());
      expect([...values.subarray(0, 4)]).toEqual([tick, tick, tick, 0]);
      expect([...extras]).toEqual(extraTicks);
    }

    // Calling chunks() marks nothing until a chunk is yielded.
    values.fill(0);
    const iterator = source.chunks();
    expect(values[0]).toBe(0);
    world._setChangeTick(11);
    iterator.next();
    expect(values[0]).toBe(11);
  });

  it("leaves chunks that were not yielded unmarked, on a repeat scan too", () => {
    const world = new World();
    spawnValues(world, 2);
    spawnValues(world, 2, Flag);
    const source = world.query(query({ value: mut(Value) }));
    const changedValues = world.query(query({ value: Value }).where(changed(Value)));
    for(let scan = 0; scan < 2; scan++) {
      changedValues._setLastRunTick(world.changeTick);
      world.advanceTick();
      for(const _ of source.chunks()) break;
      expect(changedValues.count()).toBe(2);
    }
  });

  it("starts lazily and skips archetypes that are empty when reached", () => {
    const world = new World();
    const [first] = spawnValues(world, 1);
    const flagged = spawnValues(world, 1, Flag);
    const source = world.query(query({ value: Value }));
    for(const _ of source.chunks());

    const iterator = source.chunks();
    world.despawn(first!);
    world.spawn(Value(), Flag);
    const only = iterator.next().value!;
    expect(only.count).toBe(2);
    expect(only.entities[0]).toBe(flagged[0]!);
    expect(iterator.next().done).toBe(true);
  });

  it("visits the archetypes matching when chunks() was called", () => {
    const world = new World();
    spawnValues(world, 1);
    const source = world.query(query({ value: Value }));
    const before = source.chunks();
    world.spawn(Value(), Flag);
    const during = source.chunks();
    during.next();
    world.spawn(Value(), Mark);
    expect([...before].length).toBe(1);
    expect([...during].length).toBe(1);
    expect([...source.chunks()].length).toBe(3);
  });

  it("reads each archetype when reached, leaving yielded chunks as they were", () => {
    const world = new World();
    const first = spawnValues(world, 2);
    const second = spawnValues(world, 2, Flag);
    const third = spawnValues(world, 1, Mark);
    const source = world.query(query({ value: Value }));
    for(const _ of source.chunks());

    const iterator = source.chunks();
    const a = iterator.next().value!;
    const column = a.columns.value.n;
    // Grow the second archetype, empty the third, and shrink the first.
    spawnValues(world, 30, Flag);
    world.despawn(third[0]!);
    world.despawn(first[0]!);
    const b = iterator.next().value!;
    expect(b.count).toBe(32);
    expect(b.entities.length).toBe(32);
    expect(b.columns.value.v.length).toBe(96);
    expect(iterator.next().done).toBe(true);
    expect(a.count).toBe(2);
    expect(a.entities.length).toBe(2);
    expect(a.columns.value.n).toBe(column);
    expect(column.length).toBe(2);
    expect(b.entities[0]).toBe(second[0]!);
  });

  it("can yield an entity twice when a component is added during iteration", () => {
    const world = new World();
    const [entity] = spawnValues(world, 1);
    spawnValues(world, 1, Flag);
    const source = world.query(query({ value: Value }));
    const counts: number[] = [];
    for(const chunk of source.chunks()) {
      counts.push(chunk.count);
      world.add(entity!, Flag);
    }
    expect(counts).toEqual([1, 2]);
  });

  it("never changes a chunk it has yielded", () => {
    const world = new World();
    const entities = spawnValues(world, 2);
    const source = world.query(query({ value: mut(Value) }));
    const held = [...source.chunks()][0]!;
    const { entities: ids, columns } = held;
    const { n, v, label } = columns.value;
    function check() {
      expect(held.count).toBe(2);
      expect(held.entities).toBe(ids);
      expect(held.columns).toBe(columns);
      expect(held.columns.value.n).toBe(n);
      expect(held.columns.value.v).toBe(v);
      expect(held.columns.value.label).toBe(label);
      expect([ids.length, n.length, v.length, label.length]).toEqual([2, 2, 6, 16]);
    }
    world.spawn(Value());
    for(const _ of source.chunks());
    check();
    spawnValues(world, 40);
    for(const _ of source.chunks());
    check();
    for(const entity of entities) world.despawn(entity);
    for(const _ of source.chunks());
    check();
  });

  it("keeps nested and interleaved iterations independent", () => {
    const world = new World();
    spawnValues(world, 1);
    spawnValues(world, 2, Flag);
    const source = world.query(query({ value: Value }));
    for(let pass = 0; pass < 2; pass++) {
      const seen: number[] = [];
      for(const outer of source.chunks()) {
        for(const inner of source.chunks()) seen.push(outer.count * 10 + inner.count);
      }
      expect(seen).toEqual([11, 12, 21, 22]);

      const left = source.chunks();
      const right = source.chunks();
      const l1 = left.next();
      const r1 = right.next();
      const l2 = left.next();
      expect(l1.value!.count).toBe(1);
      expect(r1.value!.count).toBe(1);
      expect(l2.value!.count).toBe(2);
      expect(right.next().value!.count).toBe(2);
      expect(left.next().done).toBe(true);
      expect(right.next().done).toBe(true);
    }
  });

  it("behaves as a generator object", () => {
    const world = new World();
    spawnValues(world, 1);
    spawnValues(world, 2, Flag);
    const source = world.query(query({ value: Value }));

    const iterator = source.chunks();
    expect(iterator[Symbol.iterator]()).toBe(iterator);
    expect(iterator.next().done).toBe(false);
    const rest: number[] = [];
    for(const chunk of iterator) rest.push(chunk.count);
    expect(rest).toEqual([2]);

    const completed = iterator.next();
    expect(completed).toEqual({ value: undefined, done: true });
    spawnValues(world, 1);
    expect(iterator.next().done).toBe(true);
    expect([...iterator]).toEqual([]);

    const broken = source.chunks();
    for(const _ of broken) break;
    expect(broken.next().done).toBe(true);

    const unstarted = source.chunks();
    expect(unstarted.return!()).toEqual({ value: undefined, done: true });
    expect(unstarted.next().done).toBe(true);

    const thrown = source.chunks();
    thrown.next();
    expect(() => thrown.throw!(new Error("stop"))).toThrow("stop");
    expect(thrown.next().done).toBe(true);

    const threw = source.chunks();
    expect(() => {
      for(const _ of threw) throw new Error("body");
    }).toThrow("body");
    expect(threw.next().done).toBe(true);

    // Iterator helpers, inherited from Iterator.prototype.
    const helpers = source.chunks() as unknown as { map(f: (c: { count: number }) => number): Iterable<number> };
    expect(Array.from(helpers.map(c => c.count))).toEqual([2, 2]);
  });

  it("rejects row-level filters and where() views when called", () => {
    const world = new World();
    spawnValues(world, 1, Extra());
    const filtered = world.query(query({ value: Value }).where(changed(Value)));
    expect(() => filtered.chunks()).toThrow("does not support row-level filters such as changed(...)");
    const view = world.query(query({ extra: Extra })).where(({ extra }) => lessThan(extra.n, 1));
    expect(() => (view as unknown as typeof filtered).chunks()).toThrow("not available on a where() view");
  });
});

describe("Query.chunks() reuse", () => {
  function scan() {
    const world = new World();
    const entities = spawnValues(world, 3);
    spawnValues(world, 2, Flag);
    const source = world.query(query({ value: mut(Value) }));
    function chunks() {
      return [...source.chunks()];
    }
    return { world, entities, source, chunks, arch: archetypeWith(world, Value) };
  }

  it("yields the same chunk while its archetype is unchanged", () => {
    const { world, chunks } = scan();
    const [first, second] = chunks();
    // Another archetype, and writes, leave the chunks alone.
    world.spawn(Value(), Mark);
    first!.columns.value.n[0] = 5;
    const again = chunks();
    expect(again[0]).toBe(first!);
    expect(again[1]).toBe(second!);
    expect(again.length).toBe(3);
  });

  it("builds a new chunk when the count changes, for that archetype only", () => {
    const { world, chunks } = scan();
    const [first, second] = chunks();
    world.spawn(Value({ n: 9 }));
    const [grown, same] = chunks();
    expect(grown).not.toBe(first!);
    expect(same).toBe(second!);
    expect(grown!.count).toBe(4);
    expect([...grown!.columns.value.n]).toEqual([0, 1, 2, 9]);
  });

  it("builds views of the new buffers when an archetype grows", () => {
    const { world, chunks, arch } = scan();
    const [first] = chunks();
    const capacity = arch.capacity;
    const added = spawnValues(world, capacity);
    for(const entity of added) world.despawn(entity);
    // The same count as before, in new buffers.
    expect(arch.count).toBe(first!.count);
    const [grown] = chunks();
    expect(grown).not.toBe(first!);
    expect(grown!.entities.buffer).toBe(arch.entities.buffer);
    expect(grown!.columns.value.n.buffer).toBe((arch.columns.get(Value.id)!.n as Float32Array).buffer);
    expect(grown!.columns.value.label).toBe(arch.columns.get(Value.id)!.label as string[]);
  });

  it("shows current rows after a swap-remove that keeps the count", () => {
    const { world, entities, chunks } = scan();
    const [first] = chunks();
    world.despawn(entities[0]!);
    const added = world.spawn(Value({ n: 7 }));
    const [after] = chunks();
    expect(after!.count).toBe(3);
    expect([...after!.entities]).toEqual([entities[2]!, entities[1]!, added]);
    expect([...after!.columns.value.n]).toEqual([2, 1, 7]);
    expect(after).toBe(first!);
  });

  it("skips an emptied archetype and shows the respawned rows", () => {
    const { world, entities, chunks } = scan();
    const [first] = chunks();
    function despawnAll(list: readonly Entity[]) {
      for(const entity of list) world.despawn(entity);
    }
    despawnAll(entities);
    expect(chunks().map(chunk => chunk.count)).toEqual([2]);
    // As many rows as before, so the chunk still fits.
    const respawned = spawnValues(world, 3);
    const [same] = chunks();
    expect(same).toBe(first!);
    expect([...same!.entities]).toEqual(respawned);
    despawnAll(respawned);
    const fewer = spawnValues(world, 2);
    const [smaller] = chunks();
    expect([...smaller!.entities]).toEqual(fewer);
    expect(first!.count).toBe(3);
  });

  it("does not reuse a chunk whose count was overwritten", () => {
    const { chunks } = scan();
    const [first] = chunks();
    (first as { count: number }).count = 0;
    expect(chunks()[0]!.count).toBe(3);
  });

  it("keeps each query's chunks to itself", () => {
    const { world, chunks } = scan();
    const other = [...world.query(query({ value: Value })).chunks()];
    expect(chunks()[0]).not.toBe(other[0]!);
  });
});
