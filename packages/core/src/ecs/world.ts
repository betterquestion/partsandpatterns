import { Archetype, archetypeKey } from "./archetype.ts";
import {
  createEntityCursorView,
  flattenSpawnables,
  type AnyComponentDef,
  type ComponentInput,
  type RelationDef,
  type RelationInstance,
  type Spawnable,
  type StructComponentDef,
  type ViewOf
} from "./component.ts";
import { entityGeneration, entityIndex, nextGeneration, packEntity, type Entity } from "./entity.ts";
import { Query, type QueryDescriptor, type QueryShape } from "./query.ts";
import type { ResourceToken } from "./resource.ts";

interface NormalizedInput {
  readonly components: Map<number, { def: AnyComponentDef, init?: Record<string, unknown> }>,
  readonly relations: RelationInstance[]
}

function normalizeComponentInputs(
  inputs: readonly ComponentInput[],
  existingComponentIds?: ReadonlySet<number>
): NormalizedInput {
  const components = new Map<number, { def: AnyComponentDef, init?: Record<string, unknown> }>();
  const relations: RelationInstance[] = [];
  const explicitIds = new Set<number>();

  // First pass: record explicit inputs so they always override `requires` defaults
  for(const input of inputs) {
    if(input.__kind === "relation-instance") {
      relations.push(input);
    } else if(input.__kind === "struct-instance") {
      components.set(input.component.id, { def: input.component, init: input.init as Record<string, unknown> | undefined });
      explicitIds.add(input.component.id);
    } else if(input.__kind === "tag-instance") {
      components.set(input.component.id, { def: input.component });
      explicitIds.add(input.component.id);
    } else if(input.__kind === "tag") {
      components.set(input.id, { def: input });
      explicitIds.add(input.id);
    }
  }

  // Second pass: recursively resolve `requires` with cycle detection
  const visiting = new Set<number>();
  const visited = new Set<number>();

  function expandRequires(def: AnyComponentDef): void {
    if(visited.has(def.id)) return;
    if(visiting.has(def.id)) {
      throw new Error(`Circular component requirement detected involving "${def.name}"`);
    }
    visiting.add(def.id);

    for(const factory of def.requires) {
      const req = factory();
      if(req.__kind === "relation-instance") {
        relations.push(req);
        continue;
      }
      const reqDef: AnyComponentDef =
        req.__kind === "struct-instance" || req.__kind === "tag-instance" ? req.component : req;
      const reqInit = req.__kind === "struct-instance" ? (req.init as Record<string, unknown> | undefined) : undefined;

      if(!explicitIds.has(reqDef.id) && !components.has(reqDef.id) && !existingComponentIds?.has(reqDef.id)) {
        components.set(reqDef.id, { def: reqDef, init: reqInit });
      }
      expandRequires(reqDef);
    }

    visiting.delete(def.id);
    visited.add(def.id);
  }

  const initialEntries = Array.from(components.values());
  for(const entry of initialEntries) {
    expandRequires(entry.def);
  }

  return { components, relations };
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
    const row = this.emptyArchetype.allocateRow(entity, this._changeTick);
    this.entityArchetypes[idx] = this.emptyArchetype;
    this.entityRows[idx] = row;
    if(inputs.length > 0) {
      try {
        this.add(entity, ...inputs);
      } catch (err) {
        this.despawn(entity);
        throw err;
      }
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

    const flatInputs = flattenSpawnables(inputs);
    if(flatInputs.length === 0) return;

    const idx = entityIndex(entity);
    const oldArch = this.entityArchetypes[idx]!;
    const oldRow = this.entityRows[idx]!;

    const { components, relations } = normalizeComponentInputs(flatInputs, oldArch.componentSet);

    if(components.size > 0) {
      const mergedDefs = new Map<number, AnyComponentDef>(oldArch.components);
      let archetypeChanged = false;
      for(const [id, entry] of components) {
        if(!mergedDefs.has(id)) {
          mergedDefs.set(id, entry.def);
          archetypeChanged = true;
        }
      }

      let targetArch = oldArch;
      let targetRow = oldRow;

      if(archetypeChanged) {
        targetArch = this.getOrCreateArchetype([...mergedDefs.values()]);
        targetRow = targetArch.allocateRow(entity, this._changeTick);
        oldArch.copyRowTo(oldRow, targetArch, targetRow);
        const moved = oldArch.swapRemove(oldRow);
        if(moved !== null) {
          this.entityRows[entityIndex(moved)] = oldRow;
        }
        this.entityArchetypes[idx] = targetArch;
        this.entityRows[idx] = targetRow;
      }

      for(const entry of components.values()) {
        if(entry.def.__kind === "struct") {
          targetArch.writeComponent(entry.def, targetRow, entry.init, this._changeTick);
        } else {
          targetArch.markChanged(entry.def.id, targetRow, this._changeTick);
        }
      }
    }

    for(const rel of relations) {
      this.addRelation(entity, rel.relation, rel.target);
    }
  }

  remove(entity: Entity, ...defs: AnyComponentDef[]): void {
    if(!this.alive(entity) || defs.length === 0) return;
    const idx = entityIndex(entity);
    const oldArch = this.entityArchetypes[idx]!;
    const oldRow = this.entityRows[idx]!;

    const remainingDefs = new Map<number, AnyComponentDef>(oldArch.components);
    const removedIds: number[] = [];
    for(const def of defs) {
      if(remainingDefs.delete(def.id)) {
        removedIds.push(def.id);
      }
    }
    if(removedIds.length === 0) return;

    const newArch = this.getOrCreateArchetype([...remainingDefs.values()]);
    const newRow = newArch.allocateRow(entity, this._changeTick);
    oldArch.copyRowTo(oldRow, newArch, newRow);
    const moved = oldArch.swapRemove(oldRow);
    if(moved !== null) {
      this.entityRows[entityIndex(moved)] = oldRow;
    }
    this.entityArchetypes[idx] = newArch;
    this.entityRows[idx] = newRow;

    for(let i = 0; i < removedIds.length; i++) {
      this.notifyComponentRemove(removedIds[i]!, entity);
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
    if(!this.alive(source)) {
      throw new Error(`Cannot add relation "${relation.name}" from dead entity ${source}`);
    }
    if(!this.alive(target)) {
      throw new Error(`Cannot add relation "${relation.name}" to dead entity ${target}`);
    }
    if(relation.acyclic && source === target) {
      throw new Error(`Self-referential relation "${relation.name}" on entity ${source} is not allowed`);
    }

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

    if(relation.acyclic) {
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
