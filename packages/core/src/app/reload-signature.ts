import { isMutMarker, type QueryFilter } from "../ecs/index.ts";
import { getRunConditionSignature, type RunCondition } from "./state.ts";
import type { OrderingTarget, SystemDef, SystemParamDescriptor, SystemParamsSchema, SystemSet } from "./system.ts";
import type { SystemTrigger } from "./trigger.ts";

const AUTO_SYSTEM_NAME_RE = /^System#\d+$/;

export interface ScheduleSystemKeys {
  readonly keysById: ReadonlyMap<number, string>,
  readonly keysByAncestorId: ReadonlyMap<number, string>,
  readonly orderedKeys: readonly string[]
}

export interface StoredSetConfigLike {
  readonly set: SystemSet,
  readonly beforeTargets: readonly OrderingTarget[],
  readonly afterTargets: readonly OrderingTarget[],
  readonly conditions: readonly RunCondition[]
}

export function buildScheduleSystemKeys(systems: ReadonlyArray<SystemDef<any>>): ScheduleSystemKeys {
  const keysById = new Map<number, string>();
  const keysByAncestorId = new Map<number, string>();
  const orderedKeys: string[] = [];
  const nameCounts = new Map<string, number>();
  let anonIndex = 0;

  for(let i = 0; i < systems.length; i++) {
    const sys = systems[i]!;
    let key: string;
    if(AUTO_SYSTEM_NAME_RE.test(sys.name)) {
      key = `anon:${anonIndex++}`;
    } else {
      const occ = nameCounts.get(sys.name) ?? 0;
      nameCounts.set(sys.name, occ + 1);
      key = `name:${sys.name}#${occ}`;
    }
    keysById.set(sys.id, key);
    orderedKeys.push(key);

    const ancestors = (sys as { ancestorIds?: readonly number[] }).ancestorIds;
    if(ancestors) {
      for(let a = 0; a < ancestors.length; a++) {
        keysByAncestorId.set(ancestors[a]!, key);
      }
    }
  }

  return { keysById, keysByAncestorId, orderedKeys };
}

function serializeQueryFilter(filter: QueryFilter): string {
  switch(filter.__kind) {
    case "struct":
    case "tag":
      return `comp:${filter.id}`;
    case "changed":
      return `changed:${filter.component.id}`;
    case "not":
      return `not(${serializeQueryFilter(filter.filter)})`;
    case "and":
      return `and(${filter.filters.map(serializeQueryFilter).join(",")})`;
    case "or":
      return `or(${filter.filters.map(serializeQueryFilter).join(",")})`;
  }
}

function serializeParamDescriptor(rawDesc: SystemParamDescriptor): string {
  if(typeof rawDesc === "function") return "commands";
  if(isMutMarker(rawDesc)) {
    const target = rawDesc.target as { __kind?: string, id?: number };
    return `mut:${target.__kind ?? "unknown"}:${target.id ?? -1}`;
  }
  switch(rawDesc.__kind) {
    case "resource":
      return `res:${rawDesc.id}`;
    case "query": {
      const terms = rawDesc.parsedTerms
        .map(t => `${t.key}:${t.def.id}:${t.mutable ? "m" : "r"}:${t.optional ? "o" : "q"}`)
        .sort()
        .join(",");
      const filters = rawDesc.filters.map(serializeQueryFilter).join(",");
      return `query(${terms}|${filters})`;
    }
    case "emit":
      return `emit:${rawDesc.event.resourceToken.id}`;
    case "read":
      return `read:${rawDesc.event.resourceToken.id}`;
    case "commands":
      return "commands";
    case "local":
      return `local:${rawDesc.init.toString()}`;
    case "state":
      return `state:${rawDesc.currentToken.id}`;
    case "interval":
      return "interval";
  }
}

export function serializeSystemParams(params: SystemParamsSchema): string {
  const keys = Object.keys(params).sort();
  const parts: string[] = [];
  for(let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    parts.push(`${k}=${serializeParamDescriptor(params[k]!)}`);
  }
  return parts.join(";");
}

function serializeOrderingTarget(target: OrderingTarget, keys: ScheduleSystemKeys): string {
  if(target.__kind === "system-set") {
    return `set:${target.id}:${target.name}`;
  }
  const localKey = keys.keysById.get(target.id) ?? keys.keysByAncestorId.get(target.id);
  if(localKey !== undefined) return `sys:${localKey}`;
  if(AUTO_SYSTEM_NAME_RE.test(target.name)) return "sys-ext:anon";
  return `sys-ext:${target.name}`;
}

function serializeTrigger(trigger: SystemTrigger): string {
  if(trigger.__kind === "event") return `event:${trigger.resourceToken.id}`;
  return `${trigger.__kind}:${trigger.clock}:${trigger.period}`;
}

export function serializeSystemSignature(sys: SystemDef<any>, keys: ScheduleSystemKeys, trigger?: SystemTrigger): string {
  return JSON.stringify({
    trigger: trigger && serializeTrigger(trigger),
    params: serializeSystemParams(sys.params),
    conditions: sys.conditions.map(getRunConditionSignature),
    sets: sys.sets.map(s => `${s.id}:${s.name}`),
    before: sys.beforeTargets.map(t => serializeOrderingTarget(t, keys)),
    after: sys.afterTargets.map(t => serializeOrderingTarget(t, keys))
  });
}

export function serializeScheduleSetConfigs(
  configs: ReadonlyMap<number, StoredSetConfigLike> | undefined,
  keys: ScheduleSystemKeys
): string {
  if(!configs || configs.size === 0) return "";
  const sorted = [...configs.values()].sort((a, b) => a.set.id - b.set.id);
  return JSON.stringify(
    sorted.map(cfg => ({
      set: `${cfg.set.id}:${cfg.set.name}`,
      before: cfg.beforeTargets.map(t => serializeOrderingTarget(t, keys)),
      after: cfg.afterTargets.map(t => serializeOrderingTarget(t, keys)),
      conditions: cfg.conditions.map(getRunConditionSignature)
    }))
  );
}
