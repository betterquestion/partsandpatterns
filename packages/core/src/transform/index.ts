import { getNativeHostGlobal } from "../platform/index.ts";
import { TransformPlan } from "./bulk.ts";
import { defineSystemSet, Feature, PostUpdate, system, type Game } from "../app/index.ts";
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
  type Mutable,
  type ReadonlyViewOf,
  type StructComponentInstance,
  type World
} from "../ecs/index.ts";
import { Mat4, Quat, Vec3, type Vec3Like } from "../math/index.ts";

export const ChildOf = Component.Relation("ChildOf", { onTargetDespawn: "cascade", exclusive: true });

export const GlobalTransform = Component.Struct("GlobalTransform", {
  matrix: mat4()
});
export type GlobalTransform = ReadonlyViewOf<typeof GlobalTransform>;

const BaseTransform = Component.Struct(
  "Transform",
  {
    position: vec3(0, 0, 0),
    rotation: quat(0, 0, 0, 1),
    scale: vec3(1, 1, 1)
  },
  {
    requires: [() => GlobalTransform()]
  }
);

type TransformSchema = typeof BaseTransform.schema;

export interface TransformInstance extends StructComponentInstance<TransformSchema> {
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
  mutableViewMethods: {
    lookAt(this: Mutable<typeof BaseTransform>, target: Vec3Like, up?: Vec3Like) {
      Transform.lookAt(this, target, up);
    }
  },
  fromXYZ(x: number, y: number, z: number): TransformInstance {
    return makeTransformInstance({ position: [x, y, z] });
  },
  lookingAt(x: number, y: number, z: number, up: Vec3Like = [0, 1, 0]): TransformInstance {
    const rot = Quat.lookRotation([x, y, z], up);
    return makeTransformInstance({ rotation: rot });
  },
  translate(t: Mutable<typeof BaseTransform>, dx: number, dy: number, dz: number): void {
    t.position.add(dx, dy, dz);
  },
  lookAt(t: Mutable<typeof BaseTransform>, target: Vec3Like, up: Vec3Like = [0, 1, 0]): void {
    const tx = Array.isArray(target) ? target[0] : (target as { x: number }).x;
    const ty = Array.isArray(target) ? target[1] : (target as { y: number }).y;
    const tz = Array.isArray(target) ? target[2] : (target as { z: number }).z;
    const dx = tx - t.position.x;
    const dy = ty - t.position.y;
    const dz = tz - t.position.z;
    const rot = Quat.lookRotation([dx, dy, dz], up);
    t.rotation.copy(rot);
  }
});
export type Transform = ReadonlyViewOf<typeof Transform>;

export interface TransformPropagationStats {
  lastUpdatedCount: number,
  totalUpdatedCount: number
}

export const TransformStats = defineResource<TransformPropagationStats>("TransformStats", () => ({
  lastUpdatedCount: 0,
  totalUpdatedCount: 0
}));
export type TransformStats = Readonly<TransformPropagationStats>;

// Reusable scratch buffers for zero-alloc propagation
const scratchLocalMat = new Mat4();
const scratchWorldMat = new Mat4();
const scratchParentMat = new Mat4();
const scratchPos = new Vec3();
const scratchRot = new Quat();
const scratchScale = new Vec3();
const scratchLoc: { arch: ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A | undefined : never, row: number } = {
  arch: undefined,
  row: -1
};
const scratchDirtySet = new Set<Entity>();
const scratchRoots = new Set<Entity>();
const scratchVisited = new Set<Entity>();
const scratchAncestors = new Set<Entity>();
const matrixStack: Mat4[] = [];

function getStackMat(depth: number): Mat4 {
  while(matrixStack.length <= depth) {
    matrixStack.push(new Mat4());
  }
  return matrixStack[depth]!;
}

function resolveAncestorGlobalTransform(world: World, entity: Entity, out: Mat4): Mat4 | null {
  let curr = entity;
  scratchAncestors.clear();
  scratchAncestors.add(curr);
  while(true) {
    const parent = world._firstTarget(curr, ChildOf);
    if(parent === undefined) return null;
    if(scratchAncestors.has(parent)) return null;
    scratchAncestors.add(parent);
    if(world._locateEntity(parent, scratchLoc) && scratchLoc.arch) {
      const parentTransformCols = scratchLoc.arch.columns.get(Transform.id);
      const parentGlobalCols = scratchLoc.arch.columns.get(GlobalTransform.id);
      if(parentTransformCols && parentGlobalCols) {
        const gBuf = parentGlobalCols.matrix as Float32Array;
        const gOff = scratchLoc.row * 16;
        out.data.set(gBuf.subarray(gOff, gOff + 16));
        return out;
      }
    }
    curr = parent;
  }
}

function propagateSubtree(
  world: World,
  entity: Entity,
  parentMat: Mat4 | null,
  depth: number
): number {
  if(scratchVisited.has(entity)) return 0;
  scratchVisited.add(entity);

  if(!world._locateEntity(entity, scratchLoc) || !scratchLoc.arch) return 0;
  const arch = scratchLoc.arch;
  const row = scratchLoc.row;

  const transformCols = arch.columns.get(Transform.id);
  const globalCols = arch.columns.get(GlobalTransform.id);
  if(!transformCols || !globalCols) {
    // Walk through transform-less intermediate entities preserving the nearest ancestor matrix
    const children = world._sources(entity, ChildOf);
    if(!children) return 0;
    let updated = 0;
    for(const child of children) {
      updated += propagateSubtree(world, child, parentMat, depth);
    }
    return updated;
  }

  const posBuf = transformCols.position as Float32Array;
  const rotBuf = transformCols.rotation as Float32Array;
  const scaleBuf = transformCols.scale as Float32Array;
  const pOff = row * 3;
  const rOff = row * 4;

  scratchPos.set(posBuf[pOff]!, posBuf[pOff + 1]!, posBuf[pOff + 2]!);
  scratchRot.set(rotBuf[rOff]!, rotBuf[rOff + 1]!, rotBuf[rOff + 2]!, rotBuf[rOff + 3]!);
  scratchScale.set(scaleBuf[pOff]!, scaleBuf[pOff + 1]!, scaleBuf[pOff + 2]!);
  Mat4.fromTRSInto(scratchPos, scratchRot, scratchScale, scratchLocalMat);

  const globalMatBuf = globalCols.matrix as Float32Array;
  const gOff = row * 16;
  let updated = 1;

  if(parentMat) {
    parentMat.multiplyInto(scratchLocalMat, scratchWorldMat);
    globalMatBuf.set(scratchWorldMat.data, gOff);
  } else {
    globalMatBuf.set(scratchLocalMat.data, gOff);
  }
  arch.markChanged(GlobalTransform.id, row, world.changeTick);

  const children = world._sources(entity, ChildOf);
  if(children?.size) {
    const stackMat = getStackMat(depth);
    stackMat.data.set(globalMatBuf.subarray(gOff, gOff + 16));
    for(const child of children) {
      updated += propagateSubtree(world, child, stackMat, depth + 1);
    }
  }

  return updated;
}

export function propagateTransforms(world: World, dirtyEntities: ReadonlySet<Entity>): number {
  if(dirtyEntities.size === 0) return 0;

  scratchRoots.clear();
  scratchVisited.clear();

  // Find highest dirty ancestor for each dirty entity so we propagate top-down once per dirty subtree
  for(const entity of dirtyEntities) {
    let curr = entity;
    let topDirty = entity;
    scratchAncestors.clear();
    while(!scratchAncestors.has(curr)) {
      scratchAncestors.add(curr);
      const parent = world._firstTarget(curr, ChildOf);
      if(parent === undefined) break;
      if(dirtyEntities.has(parent)) {
        topDirty = parent;
      }
      curr = parent;
    }
    scratchRoots.add(topDirty);
  }

  let total = 0;

  for(const root of scratchRoots) {
    const parentMat = resolveAncestorGlobalTransform(world, root, scratchParentMat);
    total += propagateSubtree(world, root, parentMat, 0);
  }

  return total;
}

export const TransformPropagateSet = defineSystemSet("TransformPropagate");

export class TransformFeature extends Feature {
  build(game: Game): void {
    game.insertResource(TransformStats, { lastUpdatedCount: 0, totalUpdatedCount: 0 });

    const plan = new TransformPlan(Transform.id, GlobalTransform.id, ChildOf);
    let last: number | undefined;
    const dirtyHierarchy = new Set<Entity>();
    game.world.onRelationChange(ChildOf, source => {
      dirtyHierarchy.add(source);
    });
    game.world.onComponentRemove(Transform, entity => {
      dirtyHierarchy.add(entity);
    });

    const propagateSystem = system(
      {
        dirty: query({ t: Transform, g: mut(GlobalTransform) }).where(changed(Transform)),
        stats: mut(TransformStats)
      },
      ({ dirty, stats }) => {
        const native = getNativeHostGlobal()?.propagateTransforms;
        if(dirtyHierarchy.size) plan.invalidate();
        if(native && (!dirtyHierarchy.size || last === undefined)) {
          const updated = plan.run(game.world, native, last);
          last = game.world.changeTick;
          dirtyHierarchy.clear();
          stats.lastUpdatedCount = updated;
          stats.totalUpdatedCount += updated;
          return;
        }
        last = game.world.changeTick;
        scratchDirtySet.clear();
        for(const { $entity: entity } of dirty) {
          scratchDirtySet.add(entity);
        }
        if(dirtyHierarchy.size > 0) {
          for(const entity of dirtyHierarchy) {
            if(game.world.alive(entity)) {
              scratchDirtySet.add(entity);
            }
          }
          dirtyHierarchy.clear();
        }
        const updated = propagateTransforms(game.world, scratchDirtySet);
        stats.lastUpdatedCount = updated;
        stats.totalUpdatedCount += updated;
      }
    ).named("TransformFeature::propagate").inSet(TransformPropagateSet);

    game.addSystem(PostUpdate, propagateSystem);
  }
}
