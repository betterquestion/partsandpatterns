import { Archetype, archetypeKey, type Transition } from "./archetype.ts";
import {
  createEntityCursorView,
  type AnyComponentDef,
  type RelationDef,
  type RelationInstance,
  type Spawnable,
  type StructComponentDef,
  type ViewOf
} from "./component.ts";
import { entityGeneration, entityIndex, nextGeneration, packEntity, type Entity } from "./entity.ts";
import { Query, type QueryDescriptor, type QueryShape } from "./query.ts";
import type { ResourceToken } from "./resource.ts";

/**
 * What one add() call resolves its inputs to. Reused between calls: nothing is allocated once it
 * has grown to the largest call.
 */
interface Resolution {
  /** Components to write: explicit ones in input order, then those `requires` brings in. */
  readonly defs: AnyComponentDef[],
  readonly inits: Array<Record<string, unknown> | undefined>, // parallel to defs
  readonly relations: RelationInstance[],
  /** `requires` expansion: the chain being expanded, and what is done. */
  readonly visiting: AnyComponentDef[],
  readonly visited: AnyComponentDef[]
}

// A later duplicate replaces the init and keeps the position.
function setComponent(out: Resolution, def: AnyComponentDef, init: Record<string, unknown> | undefined): void {
  const at = out.defs.indexOf(def);
  if(at === -1) {
    out.defs.push(def);
    out.inits.push(init);
  } else {
    out.inits[at] = init;
  }
}

function collectInputs(inputs: readonly Spawnable[], out: Resolution): void {
  for(let i = 0; i < inputs.length; i++) {
    const item = inputs[i]!;
    if(Array.isArray(item)) {
      collectInputs(item, out);
      continue;
    }
    const input = item as Exclude<Spawnable, readonly Spawnable[]>;
    if(input.__kind === "relation-instance") {
      out.relations.push(input);
    } else if(input.__kind === "struct-instance") {
      setComponent(out, input.component, input.init as Record<string, unknown> | undefined);
    } else if(input.__kind === "tag-instance") {
      setComponent(out, input.component, undefined);
    } else if(input.__kind === "tag") {
      setComponent(out, input, undefined);
    }
  }
}

// Recursively resolves `requires` with cycle detection. The factories run on every call, because
// what they return may differ each time, so their results are never cached.
function expandRequires(def: AnyComponentDef, out: Resolution): void {
  if(out.visited.indexOf(def) !== -1) return;
  if(out.visiting.indexOf(def) !== -1) {
    throw new Error(`Circular component requirement detected involving "${def.name}"`);
  }
  out.visiting.push(def);

  const requires = def.requires;
  for(let i = 0; i < requires.length; i++) {
    const req = requires[i]!();
    if(req.__kind === "relation-instance") {
      out.relations.push(req);
      continue;
    }
    const reqDef: AnyComponentDef =
      req.__kind === "struct-instance" || req.__kind === "tag-instance" ? req.component : req;
    const reqInit = req.__kind === "struct-instance" ? (req.init as Record<string, unknown> | undefined) : undefined;

    // Explicit inputs and earlier requirers win over this default.
    if(out.defs.indexOf(reqDef) === -1) {
      out.defs.push(reqDef);
      out.inits.push(reqInit);
    }
    expandRequires(reqDef, out);
  }

  out.visiting.pop();
  out.visited.push(def);
}

/** Drops the components `requires` brought in that the entity has. The first `explicitCount` stay. */
function dropPresent(out: Resolution, explicitCount: number, arch: Archetype): void {
  const { defs, inits } = out;
  let kept = explicitCount;
  for(let i = explicitCount; i < defs.length; i++) {
    if(arch.has(defs[i]!.id)) continue;
    defs[kept] = defs[i]!;
    inits[kept] = inits[i];
    kept++;
  }
  defs.length = kept;
  inits.length = kept;
}

// Insertion sort, since inputs tend to arrive nearly in order.
function insertSorted(ids: number[], id: number): void {
  let at = ids.length;
  ids.push(id);
  while(at > 0 && ids[at - 1]! > id) {
    ids[at] = ids[at - 1]!;
    at--;
  }
  ids[at] = id;
}

export type RelationChangeKind = "add" | "remove";
export type RelationChangeListener = (source: Entity, target: Entity, kind: RelationChangeKind) => void;
export type ComponentRemoveListener = (entity: Entity) => void;

export class World {
  private generations: Uint32Array = new Uint32Array(64);
  private aliveFlags: Uint8Array = new Uint8Array(64);
  private entityArchetypes: Array<Archetype | undefined> = Array.from({ length: 64 });
  private entityRows: Int32Array = new Int32Array(64);
  private freeList: number[] = [];
  private nextIndex = 1; // index 0 reserved for NULL_ENTITY

  private readonly archetypes = new Map<string, Archetype>();
  private readonly emptyArchetype: Archetype;
  private _archetypeVersion = 0;

  // One per level of re-entrancy: a factory or listener may add components while add() runs.
  private readonly resolutions: Resolution[] = [];
  private resolutionDepth = 0;
  // Scratch for one lookup. Emptied before filling, in case a bad input made an earlier call throw.
  private readonly transitionIds: number[] = [];

  private readonly resources = new Map<number, unknown>();

  // Relation storage: relationId -> Map<source, Set<target>> and incoming Map<target, Set<source>>
  private readonly relationDefs = new Map<number, RelationDef>();
  private readonly outgoingRelations = new Map<number, Map<Entity, Set<Entity>>>();
  private readonly incomingRelations = new Map<number, Map<Entity, Set<Entity>>>();
  private readonly relationChangeListeners = new Map<number, Set<RelationChangeListener>>();
  private readonly componentRemoveListeners = new Map<number, Set<ComponentRemoveListener>>();

  /** @internal Direct field access for hot-path ECS cursor writes (avoids getter call overhead in QuickJS). */
  _changeTick = 1;
  private _entityCount = 0;

  constructor() {
    this.emptyArchetype = new Archetype("", []);
    this.archetypes.set("", this.emptyArchetype);
  }

  get changeTick(): number {
    return this._changeTick;
  }

  get archetypeVersion(): number {
    return this._archetypeVersion;
  }

  get entityCount(): number {
    return this._entityCount;
  }

  get archetypeCount(): number {
    return this.archetypes.size;
  }

  advanceTick(): number {
    this._changeTick = (this._changeTick + 1) >>> 0;
    return this._changeTick;
  }

  /** Internal helper for setting the 32-bit change tick (e.g. wrap-around testing). */
  _setChangeTick(tick: number): void {
    this._changeTick = tick >>> 0;
  }

  _archetypes(): IterableIterator<Archetype> {
    return this.archetypes.values();
  }

  private ensureEntityCapacity(index: number): void {
    if(index < this.generations.length) return;
    let newCap = this.generations.length;
    while(newCap <= index) newCap *= 2;

    const nextGen = new Uint32Array(newCap);
    nextGen.set(this.generations);
    this.generations = nextGen;

    const nextAlive = new Uint8Array(newCap);
    nextAlive.set(this.aliveFlags);
    this.aliveFlags = nextAlive;

    const nextRows = new Int32Array(newCap);
    nextRows.set(this.entityRows);
    this.entityRows = nextRows;

    this.entityArchetypes.length = newCap;
  }

  private getOrCreateArchetype(defs: readonly AnyComponentDef[]): Archetype {
    const key = archetypeKey(defs.map(d => d.id));
    let arch = this.archetypes.get(key);
    if(!arch) {
      arch = new Archetype(key, defs);
      this.archetypes.set(key, arch);
      this._archetypeVersion++;
    }
    return arch;
  }

  /** Follows the cached path for the ids collected in transitionIds. */
  private findTransition(root: Transition): Transition {
    const ids = this.transitionIds;
    let node = root;
    for(let i = 0; i < ids.length; i++) node = node.step(ids[i]!);
    return node;
  }

  /** Gives the entity a row in `arch`, without taking it out of another one. */
  private placeEntity(entity: Entity, arch: Archetype): number {
    const idx = entityIndex(entity);
    const row = arch.allocateRow(entity, this._changeTick);
    this.entityArchetypes[idx] = arch;
    this.entityRows[idx] = row;
    return row;
  }

  private moveEntity(entity: Entity, from: Archetype, fromRow: number, to: Archetype): number {
    const row = this.placeEntity(entity, to);
    from.copyRowTo(fromRow, to, row);
    const moved = from.swapRemove(fromRow);
    if(moved !== null) {
      this.entityRows[entityIndex(moved)] = fromRow;
    }
    return row;
  }

  /** Reserves an entity ID immediately for deferred Commands.spawn() without making it alive or queryable. */
  _reserveEntity(): Entity {
    let index: number;
    if(this.freeList.length > 0) {
      index = this.freeList.pop()!;
    } else {
      index = this.nextIndex++;
      this.ensureEntityCapacity(index);
      this.generations[index] = 1;
    }
    this.aliveFlags[index] = 2;
    this.entityArchetypes[index] = undefined;
    this.entityRows[index] = -1;
    return packEntity(index, this.generations[index]!);
  }

  private isReserved(entity: Entity): boolean {
    const idx = entityIndex(entity);
    if(idx === 0 || idx >= this.generations.length) return false;
    return this.aliveFlags[idx] === 2 && this.generations[idx] === entityGeneration(entity);
  }

  /** Releases an uncommitted reserved entity ID back to the free list with a bumped generation. */
  _releaseReservedEntity(entity: Entity): void {
    if(!this.isReserved(entity)) return;
    const idx = entityIndex(entity);
    this.aliveFlags[idx] = 0;
    this.entityArchetypes[idx] = undefined;
    this.entityRows[idx] = -1;
    this.generations[idx] = nextGeneration(this.generations[idx]!);
    this.freeList.push(idx);
  }

  _commitReservedEntity(entity: Entity, inputs: readonly Spawnable[]): void {
    if(!this.isReserved(entity)) return;
    const idx = entityIndex(entity);
    this.aliveFlags[idx] = 1;
    this._entityCount++;
    if(inputs.length === 0) {
      this.placeEntity(entity, this.emptyArchetype);
      return;
    }
    try {
      this.addInputs(entity, inputs);
    } catch (err) {
      // User code may have despawned it already, and its index may belong to another entity.
      if(this.alive(entity)) {
        if(this.entityArchetypes[idx] === undefined) this.placeEntity(entity, this.emptyArchetype);
        this.despawn(entity);
      }
      throw err;
    }
  }

  alive(entity: Entity): boolean {
    const idx = entityIndex(entity);
    if(idx === 0 || idx >= this.generations.length) return false;
    return this.aliveFlags[idx] === 1 && this.generations[idx] === entityGeneration(entity);
  }

  spawn(...inputs: Spawnable[]): Entity {
    const entity = this._reserveEntity();
    this._commitReservedEntity(entity, inputs);
    return entity;
  }

  add(entity: Entity, ...inputs: Spawnable[]): void {
    if(!this.alive(entity)) {
      throw new Error(`Cannot add components to dead entity ${entity}`);
    }
    if(inputs.length === 0) return;
    this.addInputs(entity, inputs);
  }

  // An entity being spawned has no row yet. It gets one in the empty archetype only if user code
  // can run before its components are known, and otherwise goes straight to where it belongs.
  //
  // `requires` and `managed` default factories may change the world. Where the entity is stored has
  // to be looked up again after each of them.
  //
  // What can be checked is checked before the entity changes. Plain values are written before any
  // default factory runs, so that one that throws leaves no component unwritten.
  private addInputs(entity: Entity, inputs: readonly Spawnable[]): void {
    const idx = entityIndex(entity);
    let oldArch = this.entityArchetypes[idx] ?? this.emptyArchetype;
    let oldRow = this.entityRows[idx]!; // -1 without a row

    const depth = this.resolutionDepth++;
    const resolution = this.resolutions[depth] ??= { defs: [], inits: [], relations: [], visiting: [], visited: [] };
    const { defs, inits, relations } = resolution;
    try {
      collectInputs(inputs, resolution);
      const explicitCount = defs.length;
      let expanded = false;
      for(let i = 0; i < explicitCount; i++) {
        const def = defs[i]!;
        if(def.requires.length > 0) {
          if(oldRow < 0) oldRow = this.placeEntity(entity, oldArch);
          expandRequires(def, resolution);
          expanded = true;
        }
      }
      if(expanded) {
        this.assertSurvived(entity);
        oldArch = this.entityArchetypes[idx]!;
        oldRow = this.entityRows[idx]!;
        if(oldArch !== this.emptyArchetype) dropPresent(resolution, explicitCount, oldArch);
      }

      // Links made by this call all start at the entity, so they cannot close a cycle for each other.
      for(let i = 0; i < relations.length; i++) {
        const rel = relations[i]!;
        this.assertRelationAllowed(entity, rel.relation, rel.target);
      }

      const ids = this.transitionIds;
      ids.length = 0;
      for(let i = 0; i < defs.length; i++) {
        const id = defs[i]!.id;
        if(!oldArch.has(id)) insertSorted(ids, id);
      }

      let targetArch = oldArch;
      let targetRow = oldRow;
      if(ids.length > 0) {
        const transition = this.findTransition(oldArch.added);
        targetArch = transition.target ??= this.getOrCreateArchetype([
          ...oldArch.components.values(),
          ...defs.filter(def => !oldArch.has(def.id))
        ]);
        if(oldRow < 0) {
          targetRow = this.placeEntity(entity, targetArch);
          // As if it had passed through the empty archetype.
          this.emptyArchetype.rowRevision += 2;
        } else {
          targetRow = this.moveEntity(entity, oldArch, oldRow, targetArch);
        }
      } else if(oldRow < 0) {
        targetRow = this.placeEntity(entity, oldArch);
      }

      let hasManaged = false;
      let at = 0;
      try {
        for(; at < defs.length; at++) {
          const def = defs[at]!;
          if(def.__kind === "struct") {
            targetArch.writeComponent(def, targetRow, inits[at], this._changeTick);
            if(def.managedFieldNames.length > 0) hasManaged = true;
          } else {
            targetArch.markChanged(def.id, targetRow, this._changeTick);
          }
        }
      } catch (err) {
        // An invalid value. New rows still hold what an earlier entity left there.
        for(; at < defs.length; at++) {
          const def = defs[at]!;
          if(def.__kind === "struct" && !oldArch.has(def.id)) {
            targetArch.writeComponent(def, targetRow, undefined, this._changeTick);
          }
        }
        throw err;
      }

      if(hasManaged) {
        for(let i = 0; i < defs.length; i++) {
          const def = defs[i]!;
          if(def.__kind === "struct") this.writeManagedDefaults(entity, def, inits[i]);
        }
      }

      for(let i = 0; i < relations.length; i++) {
        const rel = relations[i]!;
        // Checked above, but a default factory or a listener may have changed the world since.
        if(hasManaged || i > 0) this.assertRelationAllowed(entity, rel.relation, rel.target);
        this.linkRelation(entity, rel.relation, rel.target);
      }
    } finally {
      // Emptied, so that no init object outlives the call.
      defs.length = 0;
      inits.length = 0;
      // Rarely used, and truncating costs more than looking.
      if(relations.length > 0) relations.length = 0;
      if(resolution.visiting.length > 0) resolution.visiting.length = 0;
      if(resolution.visited.length > 0) resolution.visited.length = 0;
      this.resolutionDepth = depth;
    }
  }

  private assertSurvived(entity: Entity): void {
    if(!this.alive(entity)) {
      throw new Error(`Entity ${entity} was despawned while components were being added to it`);
    }
  }

  /** Makes the defaults that `Archetype.writeComponent()` left out. */
  private writeManagedDefaults(entity: Entity, def: StructComponentDef, init: Record<string, unknown> | undefined): void {
    const idx = entityIndex(entity);
    for(let i = 0; i < def.managedFieldNames.length; i++) {
      const fieldName = def.managedFieldNames[i]!;
      if(init && init[fieldName] !== undefined) continue;
      if(!this.entityArchetypes[idx]!.has(def.id)) return; // removed by an earlier factory
      const value = (def.schema[fieldName]!.defaultValue as () => unknown)();
      this.assertSurvived(entity);
      const arch = this.entityArchetypes[idx]!;
      const cols = arch.columns.get(def.id);
      if(!cols) return; // removed by this one
      (cols[fieldName] as unknown[])[this.entityRows[idx]!] = value;
      arch.bumpComponentRevision(def.id);
    }
  }

  remove(entity: Entity, ...defs: AnyComponentDef[]): void {
    if(!this.alive(entity) || defs.length === 0) return;
    const idx = entityIndex(entity);
    const oldArch = this.entityArchetypes[idx]!;
    const oldRow = this.entityRows[idx]!;

    const ids = this.transitionIds;
    ids.length = 0;
    for(let i = 0; i < defs.length; i++) {
      const def = defs[i]!;
      if(oldArch.has(def.id) && defs.indexOf(def) === i) insertSorted(ids, def.id);
    }
    if(ids.length === 0) return;

    const transition = this.findTransition(oldArch.removed);
    const newArch = transition.target ??= this.getOrCreateArchetype(
      Array.from(oldArch.components.values()).filter(kept => !defs.some(def => def.id === kept.id))
    );
    this.moveEntity(entity, oldArch, oldRow, newArch);

    for(let i = 0; i < defs.length; i++) {
      const def = defs[i]!;
      if(oldArch.has(def.id) && defs.indexOf(def) === i) this.notifyComponentRemove(def.id, entity);
    }
  }

  has(entity: Entity, def: AnyComponentDef): boolean {
    if(!this.alive(entity)) return false;
    return this.entityArchetypes[entityIndex(entity)]!.has(def.id);
  }

  /** Low-level zero-alloc archetype & row lookup for hot internal engine systems (e.g. TransformFeature). */
  _locateEntity(entity: Entity, out: { arch: Archetype | undefined, row: number }): boolean {
    if(!this.alive(entity)) {
      out.arch = undefined;
      out.row = -1;
      return false;
    }
    const idx = entityIndex(entity);
    out.arch = this.entityArchetypes[idx];
    out.row = this.entityRows[idx]!;
    return out.arch !== undefined;
  }

  get<C extends StructComponentDef<any>>(entity: Entity, def: C): ViewOf<C> | undefined {
    if(!this.alive(entity)) return undefined;
    const idx = entityIndex(entity);
    const arch = this.entityArchetypes[idx]!;
    if(!arch.has(def.id)) return undefined;
    const location = {
      arch,
      cols: arch.columns.get(def.id)!,
      row: this.entityRows[idx]!,
      onWrite: () => location.arch.markChanged(def.id, location.row, this._changeTick)
    };
    return createEntityCursorView(def, () => {
      if(!this.alive(entity)) return undefined;
      const current = this.entityArchetypes[idx];
      const cols = current?.columns.get(def.id);
      if(!current || !cols) return undefined;
      location.arch = current;
      location.cols = cols;
      location.row = this.entityRows[idx]!;
      return location;
    }) as ViewOf<C>;
  }

  despawn(entity: Entity): boolean {
    if(!this.alive(entity)) return false;

    // Collect cascade targets before removing this entity
    let toCascade: Entity[] | undefined;
    // Looked at first, because iterating even an empty map allocates.
    if(this.incomingRelations.size > 0) {
      for(const [relId, incMap] of this.incomingRelations) {
        const sources = incMap.get(entity);
        if(!sources || sources.size === 0) continue;
        const relDef = this.relationDefs.get(relId)!;
        const outMap = this.outgoingRelations.get(relId)!;
        for(const src of sources) {
          const removed = outMap.get(src)?.delete(entity) ?? false;
          if(outMap.get(src)?.size === 0) outMap.delete(src);
          if(relDef.onTargetDespawn === "cascade") {
            (toCascade ??= []).push(src);
          } else if(removed) {
            this.notifyRelationChange(relId, src, entity, "remove");
          }
        }
        incMap.delete(entity);
      }
    }

    // Remove outgoing relations from this entity
    if(this.outgoingRelations.size > 0) {
      for(const [relId, outMap] of this.outgoingRelations) {
        const targets = outMap.get(entity);
        if(!targets) continue;
        const incMap = this.incomingRelations.get(relId)!;
        for(const target of targets) {
          const incSet = incMap.get(target);
          if(incSet) {
            incSet.delete(entity);
            if(incSet.size === 0) incMap.delete(target);
          }
        }
        outMap.delete(entity);
      }
    }

    const idx = entityIndex(entity);
    const arch = this.entityArchetypes[idx]!;
    const row = this.entityRows[idx]!;
    const moved = arch.swapRemove(row);
    if(moved !== null) {
      this.entityRows[entityIndex(moved)] = row;
    }

    this.aliveFlags[idx] = 0;
    this.entityArchetypes[idx] = undefined;
    this.entityRows[idx] = -1;
    this.generations[idx] = nextGeneration(this.generations[idx]!);
    this.freeList.push(idx);
    this._entityCount--;

    if(toCascade) {
      for(const child of toCascade) {
        this.despawn(child);
      }
    }

    return true;
  }

  // --- Relations ---

  addRelation(source: Entity, relation: RelationDef, target: Entity): void {
    this.assertRelationAllowed(source, relation, target);
    this.linkRelation(source, relation, target);
  }

  private assertRelationAllowed(source: Entity, relation: RelationDef, target: Entity): void {
    if(!this.alive(source)) {
      throw new Error(`Cannot add relation "${relation.name}" from dead entity ${source}`);
    }
    if(!this.alive(target)) {
      throw new Error(`Cannot add relation "${relation.name}" to dead entity ${target}`);
    }
    if(relation.acyclic && source === target) {
      throw new Error(`Self-referential relation "${relation.name}" on entity ${source} is not allowed`);
    }

    const outMap = relation.acyclic ? this.outgoingRelations.get(relation.id) : undefined;
    if(outMap) {
      // Cycle detection: check if `source` is reachable from `target`
      const stack: Entity[] = [target];
      const visited = new Set<Entity>();
      while(stack.length > 0) {
        const curr = stack.pop()!;
        if(visited.has(curr)) continue;
        visited.add(curr);
        const nextTargets = outMap.get(curr);
        if(!nextTargets) continue;
        for(const next of nextTargets) {
          if(next === source) {
            throw new Error(`Cycle detected in relation "${relation.name}" between entities ${source} and ${target}`);
          }
          stack.push(next);
        }
      }
    }
  }

  /** Adds a relation that assertRelationAllowed() accepts. */
  private linkRelation(source: Entity, relation: RelationDef, target: Entity): void {
    this.relationDefs.set(relation.id, relation);
    let outMap = this.outgoingRelations.get(relation.id);
    if(!outMap) {
      outMap = new Map();
      this.outgoingRelations.set(relation.id, outMap);
    }
    let incMap = this.incomingRelations.get(relation.id);
    if(!incMap) {
      incMap = new Map();
      this.incomingRelations.set(relation.id, incMap);
    }

    let targets = outMap.get(source);
    if(!targets) {
      targets = new Set();
      outMap.set(source, targets);
    }

    let replacedTargets: Entity[] | null = null;
    if(relation.exclusive && targets.size > 0) {
      for(const oldTarget of targets) {
        if(oldTarget !== target) {
          targets.delete(oldTarget);
          incMap.get(oldTarget)?.delete(source);
          if(!replacedTargets) replacedTargets = [];
          replacedTargets.push(oldTarget);
        }
      }
    }

    const added = !targets.has(target);
    targets.add(target);

    let sources = incMap.get(target);
    if(!sources) {
      sources = new Set();
      incMap.set(target, sources);
    }
    sources.add(source);

    if(replacedTargets) {
      for(let i = 0; i < replacedTargets.length; i++) {
        this.notifyRelationChange(relation.id, source, replacedTargets[i]!, "remove");
      }
    }
    if(added) {
      this.notifyRelationChange(relation.id, source, target, "add");
    }
  }

  removeRelation(source: Entity, relation: RelationDef, target: Entity): void {
    const outMap = this.outgoingRelations.get(relation.id);
    const outSet = outMap?.get(source);
    const removed = outSet?.delete(target) ?? false;
    if(outSet) {
      if(outSet.size === 0) outMap!.delete(source);
    }
    const incMap = this.incomingRelations.get(relation.id);
    const incSet = incMap?.get(target);
    if(incSet) {
      incSet.delete(source);
      if(incSet.size === 0) incMap!.delete(target);
    }
    if(removed) {
      this.notifyRelationChange(relation.id, source, target, "remove");
    }
  }

  /**
   * Calls `listener` when a living source gains or loses a target, including when the target is
   * despawned under `onTargetDespawn: "remove"`. Despawning the source, directly or by a cascade,
   * does not call it, although its relations are removed.
   */
  onRelationChange(relation: RelationDef, listener: RelationChangeListener): () => void {
    let listeners = this.relationChangeListeners.get(relation.id);
    if(!listeners) {
      listeners = new Set();
      this.relationChangeListeners.set(relation.id, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /** Calls `listener` when `remove()` takes the component off an entity. Despawning the entity does not. */
  onComponentRemove(def: AnyComponentDef, listener: ComponentRemoveListener): () => void {
    let listeners = this.componentRemoveListeners.get(def.id);
    if(!listeners) {
      listeners = new Set();
      this.componentRemoveListeners.set(def.id, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  private notifyRelationChange(relationId: number, source: Entity, target: Entity, kind: RelationChangeKind): void {
    const listeners = this.relationChangeListeners.get(relationId);
    if(!listeners || listeners.size === 0) return;
    for(const listener of listeners) {
      listener(source, target, kind);
    }
  }

  private notifyComponentRemove(componentId: number, entity: Entity): void {
    const listeners = this.componentRemoveListeners.get(componentId);
    if(!listeners || listeners.size === 0) return;
    for(const listener of listeners) {
      listener(entity);
    }
  }

  /** Internal live relation views. Use sources/targets for snapshots during mutation. */
  _sources(target: Entity, relation: RelationDef): ReadonlySet<Entity> | undefined {
    return this.incomingRelations.get(relation.id)?.get(target);
  }

  _firstTarget(source: Entity, relation: RelationDef): Entity | undefined {
    return this.outgoingRelations.get(relation.id)?.get(source)?.values().next().value;
  }

  _outgoingRelations(relation: RelationDef): ReadonlyMap<Entity, ReadonlySet<Entity>> | undefined {
    return this.outgoingRelations.get(relation.id);
  }

  targets(source: Entity, relation: RelationDef): readonly Entity[] {
    const set = this.outgoingRelations.get(relation.id)?.get(source);
    return set ? [...set] : [];
  }

  sources(target: Entity, relation: RelationDef): readonly Entity[] {
    const set = this.incomingRelations.get(relation.id)?.get(target);
    return set ? [...set] : [];
  }

  hasRelation(source: Entity, relation: RelationDef, target?: Entity): boolean {
    const set = this.outgoingRelations.get(relation.id)?.get(source);
    if(!set || set.size === 0) return false;
    return target === undefined ? true : set.has(target);
  }

  // --- Queries ---

  query<S extends QueryShape>(descriptor: QueryDescriptor<S>): Query<S> {
    return new Query(this, descriptor);
  }

  // --- Resources ---

  insertResource<T>(token: ResourceToken<T, any>, value: T): this {
    this.resources.set(token.id, value);
    return this;
  }

  getResource<T>(token: ResourceToken<T, any>): T | undefined {
    return this.resources.get(token.id) as T | undefined;
  }

  requireResource<T>(token: ResourceToken<T, any>): T {
    if(!this.resources.has(token.id)) {
      throw new Error(`Resource "${token.name}" is not registered in World`);
    }
    return this.resources.get(token.id) as T;
  }

  hasResource(token: ResourceToken<any, any>): boolean {
    return this.resources.has(token.id);
  }

  removeResource(token: ResourceToken<any, any>): boolean {
    return this.resources.delete(token.id);
  }
}
