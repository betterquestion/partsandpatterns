import { PostUpdate, system, type Game, type Plugin } from "../app/index.ts";
import {
  changed,
  Component,
  defineResource,
  mat4,
  mut,
  quat,
  query,
  vec3,
  type ComponentInit,
  type Entity,
  type StructComponentInstance,
  type World
} from "../ecs/index.ts";
import { Mat4, Quat, Vec3, type Vec3Like } from "../math/index.ts";

export const ChildOf = Component.Relation("ChildOf", { onTargetDespawn: "cascade" });

export const GlobalTransform = Component.Struct("GlobalTransform", {
  matrix: mat4()
});

const BaseTransform = Component.Struct(
  "Transform",
  {
    position: vec3(0, 0, 0),
    rotation: quat(0, 0, 0, 1),
    scale: vec3(1, 1, 1)
  },
  {
    requires: [() => GlobalTransform()],
    methods: {
      translate(dx: number, dy: number, dz: number): void {
        this.position.add(dx, dy, dz);
      },
      lookAt(target: Vec3Like, up: Vec3Like = [0, 1, 0]): void {
        const tx = Array.isArray(target) ? target[0] : (target as { x: number }).x;
        const ty = Array.isArray(target) ? target[1] : (target as { y: number }).y;
        const tz = Array.isArray(target) ? target[2] : (target as { z: number }).z;
        const dx = tx - this.position.x;
        const dy = ty - this.position.y;
        const dz = tz - this.position.z;
        const rot = Quat.lookRotation([dx, dy, dz], up);
        this.rotation.copy(rot);
      }
    }
  }
);

type TransformSchema = typeof BaseTransform.schema;
type TransformMethods = NonNullable<typeof BaseTransform.methods>;

export interface TransformInstance extends StructComponentInstance<TransformSchema, TransformMethods> {
  lookingAt(x: number, y: number, z: number, up?: Vec3Like): TransformInstance
}

function makeTransformInstance(init?: ComponentInit<TransformSchema>): TransformInstance {
  const base = BaseTransform(init);
  return {
    ...base,
    lookingAt(tx: number, ty: number, tz: number, up: Vec3Like = [0, 1, 0]): TransformInstance {
      const pos = init?.position;
      const px = pos ? (Array.isArray(pos) ? pos[0] : (pos as { x: number }).x) : 0;
      const py = pos ? (Array.isArray(pos) ? pos[1] : (pos as { y: number }).y) : 0;
      const pz = pos ? (Array.isArray(pos) ? pos[2] : (pos as { z: number }).z) : 0;
      const rot = Quat.lookRotation([tx - px, ty - py, tz - pz], up);
      return makeTransformInstance({
        ...init,
        rotation: rot
      });
    }
  };
}

export const Transform = Object.assign(BaseTransform, {
  fromXYZ(x: number, y: number, z: number): TransformInstance {
    return makeTransformInstance({ position: [x, y, z] });
  },
  lookingAt(x: number, y: number, z: number, up: Vec3Like = [0, 1, 0]): TransformInstance {
    const rot = Quat.lookRotation([x, y, z], up);
    return makeTransformInstance({ rotation: rot });
  }
});

export interface TransformPropagationStats {
  lastUpdatedCount: number,
  totalUpdatedCount: number
}

export const TransformStats = defineResource<TransformPropagationStats>("TransformStats", () => ({
  lastUpdatedCount: 0,
  totalUpdatedCount: 0
}));

// Reusable scratch buffers for zero-alloc propagation
const scratchLocalMat = new Mat4();
const scratchWorldMat = new Mat4();
const scratchParentMat = new Mat4();
const scratchPos = new Vec3();
const scratchRot = new Quat();
const scratchScale = new Vec3();

function computeLocalMatrix(world: World, entity: Entity, out: Mat4): boolean {
  const t = world.get(entity, Transform);
  if(!t) return false;
  t.position.toVec3(scratchPos);
  t.rotation.toQuat(scratchRot);
  t.scale.toVec3(scratchScale);
  Mat4.fromTRSInto(scratchPos, scratchRot, scratchScale, out);
  return true;
}

function propagateSubtree(
  world: World,
  entity: Entity,
  parentMat: Mat4 | null,
  visited: Set<Entity>
): number {
  if(visited.has(entity)) return 0;
  visited.add(entity);

  const globalComp = world.get(entity, GlobalTransform);
  if(!globalComp || !computeLocalMatrix(world, entity, scratchLocalMat)) {
    return 0;
  }

  let updated = 1;
  if(parentMat) {
    parentMat.multiplyInto(scratchLocalMat, scratchWorldMat);
    globalComp.matrix.copy(scratchWorldMat);
  } else {
    globalComp.matrix.copy(scratchLocalMat);
  }

  const children = world.sources(entity, ChildOf);
  if(children.length > 0) {
    // Copy current world matrix before recursing because scratchWorldMat is shared
    const currentMat = globalComp.matrix.toMat4();
    for(let i = 0; i < children.length; i++) {
      updated += propagateSubtree(world, children[i]!, currentMat, visited);
    }
  }

  return updated;
}

export function propagateTransforms(world: World, dirtyEntities: ReadonlySet<Entity>): number {
  if(dirtyEntities.size === 0) return 0;

  // Find highest dirty ancestor for each dirty entity so we propagate top-down once per dirty subtree
  const roots = new Set<Entity>();
  for(const entity of dirtyEntities) {
    let curr = entity;
    let topDirty = entity;
    while(true) {
      const parents = world.targets(curr, ChildOf);
      if(parents.length === 0) break;
      const parent = parents[0]!;
      if(dirtyEntities.has(parent)) {
        topDirty = parent;
      }
      curr = parent;
    }
    roots.add(topDirty);
  }

  const visited = new Set<Entity>();
  let total = 0;

  for(const root of roots) {
    const parents = world.targets(root, ChildOf);
    let parentMat: Mat4 | null = null;
    if(parents.length > 0) {
      const parentGlobal = world.get(parents[0]!, GlobalTransform);
      if(parentGlobal) {
        parentGlobal.matrix.toMat4(scratchParentMat);
        parentMat = scratchParentMat;
      }
    }
    total += propagateSubtree(world, root, parentMat, visited);
  }

  return total;
}

export const TransformPlugin: Plugin = {
  name: "TransformPlugin",
  build(game: Game): void {
    game.insertResource(TransformStats, { lastUpdatedCount: 0, totalUpdatedCount: 0 });

    const propagateSystem = system(
      {
        dirty: query({ t: Transform, g: mut(GlobalTransform) }).where(changed(Transform)),
        stats: mut(TransformStats)
      },
      ({ dirty, stats }) => {
        const dirtySet = new Set<Entity>();
        for(const [entity] of dirty) {
          dirtySet.add(entity);
        }
        const updated = propagateTransforms(game.world, dirtySet);
        stats.lastUpdatedCount = updated;
        stats.totalUpdatedCount += updated;
      }
    ).named("TransformPlugin::propagate");

    game.addSystem(PostUpdate, propagateSystem);
  }
};
