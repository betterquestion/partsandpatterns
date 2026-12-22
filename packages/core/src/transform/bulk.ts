import type { Entity, RelationDef, World } from "../ecs/index.ts";
import type { Archetype } from "../ecs/archetype.ts";
import type { NativeHostGlobal } from "../platform/index.ts";

const NO_PARENT = 0xffffffff;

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

interface CachedFlatBatch {
  revision: number,
  rows: Uint32Array
}

function firstTarget(targets: ReadonlySet<Entity>): Entity | undefined {
  for(const target of targets) return target;
  return undefined;
}

function fillFlatRows(count: number): Uint32Array {
  const rows = new Uint32Array(count * 2);
  let out = 0;
  for(let row = 0; row < count; row++) {
    rows[out++] = row;
    rows[out++] = NO_PARENT;
  }
  return rows;
}

// Cache only row addresses. Column values and dirty ticks stay in ECS memory.
export class TransformPlan {
  private readonly revisions = new Map<Archetype, number>();
  private readonly batches: Batch[] = [];
  private flatCache = new Map<Archetype, CachedFlatBatch>();
  private readonly loc: { arch: Archetype | undefined, row: number } = { arch: undefined, row: -1 };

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
    const prevFlat = this.flatCache;
    const nextFlat = new Map<Archetype, CachedFlatBatch>();
    const loc = this.loc;

    const outgoing = world._outgoingRelations(this.relation);
    let nodes: Map<Entity, Node> | undefined;
    let hierarchyRows: Map<Archetype, number[]> | undefined;

    if(outgoing && outgoing.size > 0) {
      const nodeMap = nodes = new Map<Entity, Node>();
      const hRowsMap = hierarchyRows = new Map<Archetype, number[]>();
      function getOrCreateNode(entity: Entity, arch: Archetype, row: number): Node {
        let node = nodeMap.get(entity);
        if(!node) {
          node = { arch, row, depth: -1 };
          nodeMap.set(entity, node);
          let rows = hRowsMap.get(arch);
          if(!rows) hRowsMap.set(arch, rows = []);
          rows.push(row);
        }
        return node;
      }

      for(const [source, targets] of outgoing) {
        if(!world._locateEntity(source, loc) || !loc.arch) continue;
        if(!loc.arch.columns.has(this.local) || !loc.arch.columns.has(this.global)) continue;

        const node = getOrCreateNode(source, loc.arch, loc.row);
        let ancestor = firstTarget(targets);
        let hops = 0;
        let seen: Set<Entity> | undefined;
        while(ancestor !== undefined && ancestor !== source) {
          if(!world._locateEntity(ancestor, loc) || !loc.arch) break;
          if(loc.arch.columns.has(this.local) && loc.arch.columns.has(this.global)) {
            node.parent = getOrCreateNode(ancestor, loc.arch, loc.row);
            break;
          }
          if(++hops > 1) {
            (seen ??= new Set()).add(ancestor);
          }
          const nextTargets = outgoing.get(ancestor);
          ancestor = nextTargets ? firstTarget(nextTargets) : undefined;
          if(ancestor !== undefined && seen?.has(ancestor)) break;
        }
      }
    }

    // Emit flat root batches directly per archetype without per-entity Map/parent lookups.
    for(const arch of world._archetypes()) {
      if(!arch.columns.has(this.local) || !arch.columns.has(this.global)) continue;
      this.revisions.set(arch, arch.rowRevision);
      const count = arch.count;
      if(count === 0) continue;

      const hRows = hierarchyRows?.get(arch);
      if(!hRows) {
        const cached = prevFlat.get(arch);
        const rows = cached && cached.revision === arch.rowRevision
          ? cached.rows
          : fillFlatRows(count);
        nextFlat.set(arch, { revision: arch.rowRevision, rows });
        this.batches.push({ arch, parent: arch, rows });
      } else if(hRows.length < count) {
        const skip = new Uint8Array(count);
        for(let i = 0; i < hRows.length; i++) skip[hRows[i]!] = 1;
        const rows = new Uint32Array((count - hRows.length) * 2);
        let out = 0;
        for(let row = 0; row < count; row++) {
          if(skip[row]) continue;
          rows[out++] = row;
          rows[out++] = NO_PARENT;
        }
        this.batches.push({ arch, parent: arch, rows });
      }
    }
    this.flatCache = nextFlat;

    if(!nodes || nodes.size === 0) return;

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
      rows.push(node.row, node.parent?.row ?? NO_PARENT);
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
    this.flatCache.clear();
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
