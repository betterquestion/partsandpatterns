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

function logHandler(err: unknown, source: ErrorSource): void {
  console.error(`[partsandpatterns] Error in ${source.kind}:`, source, err);
}

const devOverlayHandler = Object.assign(
  function handleDevOverlayError(err: unknown, source: ErrorSource): void {
    console.error(`[partsandpatterns:devOverlay] Simulation paused due to error in ${source.kind}:`, source, err);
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
