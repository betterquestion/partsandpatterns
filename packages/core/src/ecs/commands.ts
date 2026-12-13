import type { AnyComponentDef, RelationDef, Spawnable } from "./component.ts";
import type { Entity } from "./entity.ts";
import type { World } from "./world.ts";

type CommandOp =
  | { readonly kind: "spawn", readonly entity: Entity, readonly components: readonly Spawnable[] }
  | { readonly kind: "despawn", readonly entity: Entity }
  | { readonly kind: "add", readonly entity: Entity, readonly components: readonly Spawnable[] }
  | { readonly kind: "remove", readonly entity: Entity, readonly components: readonly AnyComponentDef[] }
  | { readonly kind: "removeRelation", readonly entity: Entity, readonly relation: RelationDef, readonly target: Entity };

export class Commands {
  private readonly world: World;
  private readonly queue: CommandOp[] = [];

  constructor(world: World) {
    this.world = world;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  spawn(...components: Spawnable[]): Entity {
    const entity = this.world._reserveEntity();
    this.queue.push({ kind: "spawn", entity, components });
    return entity;
  }

  despawn(entity: Entity): void {
    this.queue.push({ kind: "despawn", entity });
  }

  add(entity: Entity, ...components: Spawnable[]): void {
    this.queue.push({ kind: "add", entity, components });
  }

  remove(entity: Entity, ...components: AnyComponentDef[]): void {
    this.queue.push({ kind: "remove", entity, components });
  }

  removeRelation(entity: Entity, relation: RelationDef, target: Entity): void {
    this.queue.push({ kind: "removeRelation", entity, relation, target });
  }

  flush(): void {
    if(this.queue.length === 0) return;
    const ops = this.queue.splice(0, this.queue.length);
    for(let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      try {
        switch(op.kind) {
          case "spawn":
            this.world._commitReservedEntity(op.entity, op.components);
            break;
          case "despawn":
            this.world.despawn(op.entity);
            break;
          case "add":
            if(this.world.alive(op.entity)) {
              this.world.add(op.entity, ...op.components);
            }
            break;
          case "remove":
            if(this.world.alive(op.entity)) {
              this.world.remove(op.entity, ...op.components);
            }
            break;
          case "removeRelation":
            if(this.world.alive(op.entity)) {
              this.world.removeRelation(op.entity, op.relation, op.target);
            }
            break;
        }
      } catch (err) {
        for(let j = i + 1; j < ops.length; j++) {
          const rem = ops[j]!;
          if(rem.kind === "spawn") {
            this.world._releaseReservedEntity(rem.entity);
          }
        }
        throw err;
      }
    }
  }
}

export interface CommandsToken {
  readonly __kind: "commands"
}

export const CommandsParam: CommandsToken = { __kind: "commands" };
