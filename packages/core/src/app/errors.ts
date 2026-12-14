import type { Entity } from "../ecs/index.ts";
import type { ScheduleKey } from "./schedule.ts";

export type ErrorSource =
  | { readonly kind: "system", readonly name: string, readonly schedule: ScheduleKey }
  | { readonly kind: "fiber", readonly name: string, readonly entity?: Entity }
  | { readonly kind: "commands", readonly schedule: ScheduleKey };

export type ErrorHandlerFn = (err: unknown, source: ErrorSource) => void;

export interface DevOverlayErrorHandler {
  (err: unknown, source: ErrorSource): void,
  readonly __devOverlay: true
}

function rethrowHandler(err: unknown): void {
  throw err;
}

function reportError(prefix: string, source: ErrorSource, err: unknown) {
  const label = source.kind === "commands" ? source.schedule : source.name;
  const stack = err instanceof Error ? err.stack : undefined;
  // QuickJS stringifies objects and omits the error message from its stack.
  const detail = stack && !stack.includes(String(err)) ? String(err) + "\n" + stack : stack ?? err;
  console.error(prefix, source.kind, label, detail);
}

function logHandler(err: unknown, source: ErrorSource): void {
  reportError("[partsandpatterns] Error in", source, err);
}

const devOverlayHandler = Object.assign(
  function handleDevOverlayError(err: unknown, source: ErrorSource): void {
    reportError("[partsandpatterns:devOverlay] Simulation paused due to error in", source, err);
  },
  { __devOverlay: true as const }
);

export const ErrorHandler = {
  rethrow: rethrowHandler as ErrorHandlerFn,
  log: logHandler as ErrorHandlerFn,
  devOverlay: devOverlayHandler as DevOverlayErrorHandler
} as const;

export function isDevOverlayHandler(fn: ErrorHandlerFn): fn is DevOverlayErrorHandler {
  return (fn as { __devOverlay?: boolean }).__devOverlay === true;
}
