export type Entity = number & { readonly __entityBrand: unique symbol };

export const NULL_ENTITY = 0 as Entity;

const INDEX_MODULO = 0x100000000; // 2^32
const MAX_GENERATION = 0xfffff; // 20-bit generation (1..1,048,575)

export function packEntity(index: number, generation: number): Entity {
  const gen = generation & MAX_GENERATION;
  return (gen * INDEX_MODULO + (index >>> 0)) as Entity;
}

export function entityIndex(entity: Entity): number {
  return entity >>> 0;
}

export function entityGeneration(entity: Entity): number {
  return Math.floor(entity / INDEX_MODULO);
}

export function nextGeneration(generation: number): number {
  const next = (generation + 1) & MAX_GENERATION;
  return next === 0 ? 1 : next;
}
