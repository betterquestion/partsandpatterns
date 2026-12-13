import { FixedUpdate, type FiberContext, type FiberOp } from "../app/index.ts";
import { Color, Quat, Vec2, Vec3 } from "../math/index.ts";
import { FixedTime, RealTime, Time } from "../time/index.ts";
import { clamp01, lerp, lerpColor, lerpVec2, lerpVec3, slerpQuat, type EaseFn } from "./easing.ts";

export interface TweenOptions {
  /** When true, advances using unscaled RealTime instead of VirtualClock Time. */
  readonly realtime?: boolean
}

/**
 * Runs an eased 0..1 progression inside a Fiber over `duration` seconds.
 * Automatically uses `FixedTime.dt` on `FixedUpdate` fibers or `Time.delta` on `Update` fibers
 * (or `RealTime.delta` with `{ realtime: true }`), and cancels cleanly if the Fiber or its
 * bound entity is despawned.
 */
export function* tween(
  ctx: FiberContext,
  duration: number,
  ease: EaseFn,
  apply: (easedT: number) => void,
  options: TweenOptions = {}
): FiberOp<void> {
  if(duration <= 0) {
    apply(ease(1));
    return;
  }

  let elapsed = 0;
  let lastRealElapsed = options.realtime ? ctx.resource(RealTime).elapsed : 0;
  apply(ease(0));

  while(elapsed < duration) {
    yield* ctx.nextFrame();
    let dt: number;
    if(options.realtime) {
      const realNow = ctx.resource(RealTime).elapsed;
      dt = Math.max(0, realNow - lastRealElapsed);
      lastRealElapsed = realNow;
    } else if(ctx.schedule === FixedUpdate) {
      dt = ctx.resource(FixedTime).dt;
    } else {
      dt = ctx.resource(Time).delta;
    }
    if(dt <= 0) continue;
    elapsed += dt;
    const u = clamp01(elapsed / duration);
    apply(ease(u));
  }
}

export type Interpolatable = number | Vec2 | Vec3 | Color | Quat;

function defaultInterpolate<T extends Interpolatable>(from: T, to: T, t: number): T {
  if(typeof from === "number" && typeof to === "number") {
    return lerp(from, to, t) as T;
  }
  if(from instanceof Vec2 && to instanceof Vec2) {
    return lerpVec2(from, to, t) as T;
  }
  if(from instanceof Vec3 && to instanceof Vec3) {
    return lerpVec3(from, to, t) as T;
  }
  if(from instanceof Color && to instanceof Color) {
    return lerpColor(from, to, t) as T;
  }
  if(from instanceof Quat && to instanceof Quat) {
    return slerpQuat(from, to, t) as T;
  }
  throw new Error("tweenValue: unsupported value type; pass a custom interpolate function");
}

/**
 * Interpolates a typed value (`number`, `Vec2`, `Vec3`, `Color`, `Quat`, or custom)
 * from `from` to `to` inside a Fiber using the given easing curve.
 */
export function* tweenValue<T>(
  ctx: FiberContext,
  from: T,
  to: T,
  duration: number,
  ease: EaseFn,
  apply: (value: T) => void,
  interpolate?: (from: T, to: T, t: number) => T,
  options?: TweenOptions
): FiberOp<void> {
  const interp = interpolate ?? (defaultInterpolate as unknown as (a: T, b: T, t: number) => T);
  yield* tween(ctx, duration, ease, t => {
    apply(interp(from, to, t));
  }, options);
}
