import type { Archetype } from "../ecs/archetype.ts";
import type { Entity, World } from "../ecs/index.ts";
import type { NativeHostGlobal } from "../platform/index.ts";
import { ChildOf } from "../transform/index.ts";
import { InheritedVisibility, Visibility, type VisibilityMode } from "./components.ts";

const NO_PARENT = 0xffffffff;

interface Batch {
  arch: Archetype,
  offset: number,
  revision: number
}

// Cache row addresses, never values. ChildOf can cross archetypes and skip
// entities without Visibility, so each parent is an index in the shared plan.
export class VisibilityPlan {
  private readonly batches = new Map<Archetype, Batch>();
  private parents = new Uint32Array();
  private modes = new Uint8Array();
  private dirty = true;

  constructor(private readonly world: World) {
    world.onRelationChange(ChildOf, () => { this.dirty = true; });
  }

  private valid() {
    if(this.dirty) return false;
    for(const arch of this.world._archetypes()) {
      if(arch.has(Visibility.id) && this.batches.get(arch)?.revision !== arch.rowRevision) return false;
    }
    return true;
  }

  private rebuild() {
    this.batches.clear();
    const indices = new Map<Entity, number>();
    for(const arch of this.world._archetypes()) {
      if(!arch.has(Visibility.id)) continue;
      this.batches.set(arch, { arch, offset: indices.size, revision: arch.rowRevision });
      for(let row = 0; row < arch.count; row++) indices.set(arch.entities[row] as Entity, indices.size);
    }
    // Map iteration also visits appended ancestors. Give transform-only nodes
    // an inherited slot so the native depth guard counts every ChildOf edge.
    const parents: number[] = [];
    for(const entity of indices.keys()) {
      const parent = this.world._firstTarget(entity, ChildOf);
      if(parent === undefined) {
        parents.push(NO_PARENT);
      } else {
        if(!indices.has(parent)) indices.set(parent, indices.size);
        parents.push(indices.get(parent)!);
      }
    }
    this.modes = new Uint8Array(indices.size);
    this.parents = new Uint32Array(parents);
    this.dirty = false;
  }

  run(propagate: NonNullable<NativeHostGlobal["propagateVisibility"]>) {
    if(!this.valid()) this.rebuild();
    for(const { arch, offset } of this.batches.values()) {
      const modes = arch.columns.get(Visibility.id)!.mode as VisibilityMode[];
      for(let i = 0; i < arch.count; i++) {
        const mode = modes[i];
        this.modes[offset + i] = mode === "hidden" ? 1 : mode === "visible" ? 2 : 0;
      }
    }
    for(const { arch, offset } of this.batches.values()) {
      const output = arch.columns.get(InheritedVisibility.id);
      if(!output || !arch.count) continue;
      propagate(this.modes, this.parents, offset, arch.count, output.visible as Uint8Array, arch.changedTicks.get(InheritedVisibility.id)!, this.world.changeTick);
    }
  }
}
