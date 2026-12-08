import type { StateDef } from "./state.ts";

declare const SCHEDULE_KEY_BRAND: unique symbol;

export type ScheduleKey<K extends string = string> = K & { readonly [SCHEDULE_KEY_BRAND]: true };

export const PreStartup = "PreStartup" as ScheduleKey<"PreStartup">;
export const Startup = "Startup" as ScheduleKey<"Startup">;
export const PostStartup = "PostStartup" as ScheduleKey<"PostStartup">;

export const First = "First" as ScheduleKey<"First">;
export const PreUpdate = "PreUpdate" as ScheduleKey<"PreUpdate">;
export const FixedFirst = "FixedFirst" as ScheduleKey<"FixedFirst">;
export const FixedPreUpdate = "FixedPreUpdate" as ScheduleKey<"FixedPreUpdate">;
export const FixedUpdate = "FixedUpdate" as ScheduleKey<"FixedUpdate">;
export const FixedPostUpdate = "FixedPostUpdate" as ScheduleKey<"FixedPostUpdate">;
export const FixedLast = "FixedLast" as ScheduleKey<"FixedLast">;
export const Update = "Update" as ScheduleKey<"Update">;
export const PostUpdate = "PostUpdate" as ScheduleKey<"PostUpdate">;
export const Render = "Render" as ScheduleKey<"Render">;
export const Last = "Last" as ScheduleKey<"Last">;

export function OnEnter<T extends string>(stateDef: StateDef<T>, value: T): ScheduleKey {
  return `OnEnter:${stateDef.name}:${value}` as ScheduleKey;
}

export function OnExit<T extends string>(stateDef: StateDef<T>, value: T): ScheduleKey {
  return `OnExit:${stateDef.name}:${value}` as ScheduleKey;
}
