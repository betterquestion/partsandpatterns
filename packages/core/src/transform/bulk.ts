import type { Entity, RelationDef, World } from "../ecs/index.ts";
import type { Archetype } from "../ecs/archetype.ts";
import type { NativeHostGlobal } from "../platform/index.ts";

interface Node {
  arch: Archetype,
  row: number,
  parent?: Node,
  depth: number
}

interface Batch {
  arch: Archetype,
  parent: Archetype,
  rows: Uint32Array
}

// Cache only row addresses. Column values and dirty ticks stay in ECS memory.
export class TransformPlan {
  private readonly revisions = new Map<Archetype, number>();
  private readonly batches: Batch[] = [];

  constructor(private readonly local: number, private readonly global: number, private readonly relation: RelationDef) {}

  private valid(world: World) {
    for(const arch of world._archetypes()) {
      if(arch.columns.has(this.local) && arch.columns.has(this.global) && this.revisions.get(arch) !== arch.rowRevision) return false;
    }
    return true;
  }

  private rebuild(world: World) {
    this.revisions.clear();
    this.batches.length = 0;
    const nodes = new Map<Entity, Node>();
    for(const arch of world._archetypes()) {
      if(!arch.columns.has(this.local) || !arch.columns.has(this.global)) continue;
      this.revisions.set(arch, arch.rowRevision);
      for(let row = 0; row < arch.count; row++) {
        nodes.set(arch.entities[row] as Entity, { arch, row, depth: -1 });
      }
    }
    for(const [entity, node] of nodes) {
      let ancestor = world._firstTarget(entity, this.relation);
      while(ancestor !== undefined) {
        node.parent = nodes.get(ancestor);
        if(node.parent) break;
        ancestor = world._firstTarget(ancestor, this.relation);
      }
    }

    // ChildOf is acyclic. Resolve depths iteratively even for deep scenes.
    const levels: Array<Map<Archetype, Map<Archetype, number[]>>> = [];
    const path: Node[] = [];
    for(const node of nodes.values()) {
      let current: Node | undefined = node;
      while(current && current.depth < 0) {
        path.push(current);
        current = current.parent;
      }
      while(path.length) {
        const next = path.pop()!;
        next.depth = (next.parent?.depth ?? -1) + 1;
      }
      const level = levels[node.depth] ??= new Map();
      const parent = node.parent?.arch ?? node.arch;
      let groups = level.get(node.arch);
      if(!groups) level.set(node.arch, groups = new Map());
      let rows = groups.get(parent);
      if(!rows) groups.set(parent, rows = []);
      rows.push(node.row, node.parent?.row ?? 0xffffffff);
    }
    for(const level of levels) {
      for(const [arch, groups] of level) {
        for(const [parent, rows] of groups) this.batches.push({ arch, parent, rows: new Uint32Array(rows) });
      }
    }
  }

  invalidate() {
    this.revisions.clear();
    this.batches.length = 0;
  }

  run(world: World, propagate: NonNullable<NativeHostGlobal["propagateTransforms"]>, last?: number) {
    if(!this.valid(world)) this.rebuild(world);
    let updated = 0;
    for(const { arch, parent, rows } of this.batches) {
      const t = arch.columns.get(this.local)!;
      updated += propagate(
        t.position as Float32Array, t.rotation as Float32Array, t.scale as Float32Array,
        arch.columns.get(this.global)!.matrix as Float32Array, parent.columns.get(this.global)!.matrix as Float32Array,
        arch.changedTicks.get(this.local)!, arch.changedTicks.get(this.global)!, parent.changedTicks.get(this.global)!,
        last ?? 0, world.changeTick, last === undefined, rows
      );
    }
    return updated;
  }
}
