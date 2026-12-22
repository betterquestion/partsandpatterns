import type { Archetype } from "../ecs/archetype.ts";
import type { Entity, World } from "../ecs/index.ts";
import type { NativeHostGlobal } from "../platform/index.ts";
import { ChildOf } from "../transform/index.ts";
import { InheritedVisibility, Visibility, type VisibilityMode } from "./components.ts";

const NO_PARENT = 0xffffffff;

interface Batch {
  arch: Archetype,
  offset: number,
  revision: number,
  modeRevision: number,
  outputRevision: number
}

function firstTarget(targets: ReadonlySet<Entity>): Entity | undefined {
  for(const target of targets) return target;
  return undefined;
}

// Cache row addresses, never values. ChildOf can cross archetypes and skip
// entities without Visibility, so each parent is an index in the shared plan.
export class VisibilityPlan {
  private readonly batches = new Map<Archetype, Batch>();
  private readonly loc: { arch: Archetype | undefined, row: number } = { arch: undefined, row: -1 };
  private parentsCap = new Uint32Array();
  private modesCap = new Uint8Array();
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
    let count = 0;
    for(const arch of this.world._archetypes()) {
      if(!arch.has(Visibility.id)) continue;
      this.batches.set(arch, { arch, offset: count, revision: arch.rowRevision, modeRevision: -1, outputRevision: -1 });
      count += arch.count;
    }

    let total = count;
    const edges: number[] = [];
    const outgoing = this.world._outgoingRelations(ChildOf);
    if(outgoing && outgoing.size > 0) {
      const loc = this.loc;
      let extra: Map<Entity, number> | undefined;
      let queue: Entity[] | undefined;
      let queueSlots: number[] | undefined;

      const resolveParent = (entity: Entity): number => {
        if(!this.world._locateEntity(entity, loc) || !loc.arch) return NO_PARENT;
        const batch = this.batches.get(loc.arch);
        if(batch) return batch.offset + loc.row;
        let slot = extra?.get(entity);
        if(slot === undefined) {
          slot = total++;
          (extra ??= new Map()).set(entity, slot);
          (queue ??= []).push(entity);
          (queueSlots ??= []).push(slot);
        }
        return slot;
      };

      for(const [entity, targets] of outgoing) {
        if(!this.world._locateEntity(entity, loc) || !loc.arch) continue;
        const batch = this.batches.get(loc.arch);
        if(!batch) continue;
        const childSlot = batch.offset + loc.row;
        const parent = firstTarget(targets);
        if(parent === undefined) continue;
        const parentSlot = resolveParent(parent);
        if(parentSlot !== NO_PARENT) edges.push(childSlot, parentSlot);
      }

      // Give transform-only ancestors an inherited slot so the native depth guard counts every ChildOf edge.
      if(queue && queueSlots) {
        for(let i = 0; i < queue.length; i++) {
          const ancestor = queue[i]!;
          const targets = outgoing.get(ancestor);
          const parent = targets ? firstTarget(targets) : undefined;
          if(parent === undefined) continue;
          const parentSlot = resolveParent(parent);
          if(parentSlot !== NO_PARENT) edges.push(queueSlots[i]!, parentSlot);
        }
      }
    }

    if(this.modesCap.length < total) {
      const cap = Math.max(total, this.modesCap.length * 2, 16);
      this.modesCap = new Uint8Array(cap);
      this.parentsCap = new Uint32Array(cap);
    }
    this.modes = total === this.modesCap.length ? this.modesCap : this.modesCap.subarray(0, total);
    this.parents = total === this.parentsCap.length ? this.parentsCap : this.parentsCap.subarray(0, total);
    if(total > count) this.modes.fill(0, count, total);
    this.parents.fill(NO_PARENT);
    for(let i = 0; i < edges.length; i += 2) {
      this.parents[edges[i]!] = edges[i + 1]!;
    }
    this.dirty = false;
  }

  run(propagate: NonNullable<NativeHostGlobal["propagateVisibility"]>) {
    const rebuilt = !this.valid();
    if(rebuilt) this.rebuild();
    let modesChanged = false;
    for(const batch of this.batches.values()) {
      const arch = batch.arch;
      const rev = arch.getComponentRevision(Visibility.id);
      if(rebuilt || rev !== batch.modeRevision) {
        const modes = arch.columns.get(Visibility.id)!.mode as VisibilityMode[];
        const offset = batch.offset;
        for(let i = 0; i < arch.count; i++) {
          const mode = modes[i];
          this.modes[offset + i] = mode === "hidden" ? 1 : mode === "visible" ? 2 : 0;
        }
        batch.modeRevision = rev;
        modesChanged = true;
      }
    }
    for(const batch of this.batches.values()) {
      const arch = batch.arch;
      if(!arch.count) continue;
      const output = arch.columns.get(InheritedVisibility.id);
      if(!output) continue;
      const outRev = arch.getComponentRevision(InheritedVisibility.id);
      if(!rebuilt && !modesChanged && outRev === batch.outputRevision) continue;
      propagate(this.modes, this.parents, batch.offset, arch.count, output.visible as Uint8Array, arch.changedTicks.get(InheritedVisibility.id)!, this.world.changeTick);
      batch.outputRevision = outRev;
    }
  }
}
