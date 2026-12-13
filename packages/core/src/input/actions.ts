import { Feature, type Game } from "../app/index.ts";
import { defineResource, type ExclusiveReadonly, type ResourceToken } from "../ecs/index.ts";
import { Vec2 } from "../math/index.ts";
import { GamepadAxis, GamepadButton, MouseButton, ScanCode, type GamepadAxisValue, type GamepadButtonValue, type MouseButtonValue, type ScanCodeValue } from "./codes.ts";
import {
  Gamepads,
  Keyboard,
  Mouse,
  type ReadonlyGamepadsState,
  type ReadonlyKeyboardState,
  type ReadonlyMouseState
} from "./devices.ts";
import { InputFeature } from "./feature.ts";

export type DigitalBinding = ScanCodeValue | MouseButtonValue | GamepadButtonValue | GamepadAxisValue;

export interface DigitalActionDef {
  readonly kind: "digital",
  readonly bindings: readonly DigitalBinding[],
  readonly triggerThreshold: number
}

export interface DirectionalKeys {
  readonly up: ScanCodeValue,
  readonly down: ScanCodeValue,
  readonly left: ScanCodeValue,
  readonly right: ScanCodeValue
}

export interface Axis2DActionDef {
  readonly kind: "axis2D",
  readonly directional: readonly DirectionalKeys[],
  readonly sticks: ReadonlyArray<"LeftStick" | "RightStick">
}

export type ActionBindingDef = DigitalActionDef | Axis2DActionDef;
export type ActionSchema = Record<string, ActionBindingDef>;

const MOUSE_BUTTON_SET = new Set<string>(Object.values(MouseButton));
const GAMEPAD_BUTTON_SET = new Set<string>(Object.values(GamepadButton));
const GAMEPAD_AXIS_SET = new Set<string>(Object.values(GamepadAxis));
const SCAN_CODE_SET = new Set<string>(Object.values(ScanCode));

export function digital(...bindings: DigitalBinding[]): DigitalActionDef {
  return {
    kind: "digital",
    bindings,
    triggerThreshold: 0.5
  };
}

export function axis2D(config: Record<string, DirectionalKeys | "LeftStick" | "RightStick">): Axis2DActionDef {
  const directional: DirectionalKeys[] = [];
  const sticks: Array<"LeftStick" | "RightStick"> = [];
  for(const entry of Object.values(config)) {
    if(typeof entry === "string") {
      sticks.push(entry);
    } else {
      directional.push(entry);
    }
  }
  return {
    kind: "axis2D",
    directional,
    sticks
  };
}

export function defineActions<S extends ActionSchema>(schema: S): S {
  return schema;
}

export class ActionMap<S extends ActionSchema = ActionSchema> {
  private schema: Record<string, ActionBindingDef>;
  private readonly keyboard: ReadonlyKeyboardState;
  private readonly mouse: ReadonlyMouseState;
  private readonly gamepads: ReadonlyGamepadsState;

  constructor(
    schema: S,
    keyboard: ReadonlyKeyboardState,
    mouse: ReadonlyMouseState,
    gamepads: ReadonlyGamepadsState
  ) {
    this.schema = { ...schema };
    this.keyboard = keyboard;
    this.mouse = mouse;
    this.gamepads = gamepads;
  }

  private getDigital(name: keyof S): DigitalActionDef {
    const def = this.schema[name as string];
    if(!def || def.kind !== "digital") {
      throw new Error(`Action "${String(name)}" is not a digital action`);
    }
    return def;
  }

  private getAxis2D(name: keyof S): Axis2DActionDef {
    const def = this.schema[name as string];
    if(!def || def.kind !== "axis2D") {
      throw new Error(`Action "${String(name)}" is not an axis2D action`);
    }
    return def;
  }

  down(name: keyof S): boolean {
    const def = this.getDigital(name);
    for(const b of def.bindings) {
      if(MOUSE_BUTTON_SET.has(b) && this.mouse.down(b as MouseButtonValue)) return true;
      if(GAMEPAD_BUTTON_SET.has(b)) {
        for(const gp of this.gamepads.all()) {
          if(gp.down(b)) return true;
        }
      }
      if(GAMEPAD_AXIS_SET.has(b)) {
        if(!Number.isFinite(def.triggerThreshold)) continue;
        for(const gp of this.gamepads.all()) {
          if(gp.axis(b) >= def.triggerThreshold) return true;
        }
      }
      if(SCAN_CODE_SET.has(b) || (!MOUSE_BUTTON_SET.has(b) && !GAMEPAD_BUTTON_SET.has(b) && !GAMEPAD_AXIS_SET.has(b))) {
        if(this.keyboard.down(b)) return true;
      }
    }
    return false;
  }

  pressed(name: keyof S, fixed = false): boolean {
    const def = this.getDigital(name);
    for(const b of def.bindings) {
      if(MOUSE_BUTTON_SET.has(b)) {
        const hit = fixed
          ? this.mouse.fixedJustPressed(b as MouseButtonValue)
          : this.mouse.justPressed(b as MouseButtonValue);
        if(hit) return true;
        continue;
      }
      if(GAMEPAD_BUTTON_SET.has(b)) {
        for(const gp of this.gamepads.all()) {
          if(fixed ? gp.fixedJustPressed(b) : gp.justPressed(b)) return true;
        }
        continue;
      }
      if(GAMEPAD_AXIS_SET.has(b)) {
        for(const gp of this.gamepads.all()) {
          const hit = fixed
            ? gp.fixedAxisJustPressed(b, def.triggerThreshold)
            : gp.axisJustPressed(b, def.triggerThreshold);
          if(hit) return true;
        }
        continue;
      }
      if(fixed ? this.keyboard.fixedJustPressed(b) : this.keyboard.justPressed(b)) return true;
    }
    return false;
  }

  released(name: keyof S, fixed = false): boolean {
    const def = this.getDigital(name);
    for(const b of def.bindings) {
      if(MOUSE_BUTTON_SET.has(b)) {
        const hit = fixed
          ? this.mouse.fixedJustReleased(b as MouseButtonValue)
          : this.mouse.justReleased(b as MouseButtonValue);
        if(hit) return true;
        continue;
      }
      if(GAMEPAD_BUTTON_SET.has(b)) {
        for(const gp of this.gamepads.all()) {
          if(fixed ? gp.fixedJustReleased(b) : gp.justReleased(b)) return true;
        }
        continue;
      }
      if(GAMEPAD_AXIS_SET.has(b)) {
        for(const gp of this.gamepads.all()) {
          const hit = fixed
            ? gp.fixedAxisJustReleased(b, def.triggerThreshold)
            : gp.axisJustReleased(b, def.triggerThreshold);
          if(hit) return true;
        }
        continue;
      }
      if(fixed ? this.keyboard.fixedJustReleased(b) : this.keyboard.justReleased(b)) return true;
    }
    return false;
  }

  vec2(name: keyof S, out = new Vec2()): Vec2 {
    const def = this.getAxis2D(name);
    let x = 0;
    let y = 0;

    for(const d of def.directional) {
      if(this.keyboard.down(d.right)) x += 1;
      if(this.keyboard.down(d.left)) x -= 1;
      if(this.keyboard.down(d.up)) y += 1;
      if(this.keyboard.down(d.down)) y -= 1;
    }

    for(const stick of def.sticks) {
      const axisX = stick === "LeftStick" ? GamepadAxis.LeftStickX : GamepadAxis.RightStickX;
      const axisY = stick === "LeftStick" ? GamepadAxis.LeftStickY : GamepadAxis.RightStickY;
      for(const gp of this.gamepads.all()) {
        x += gp.axis(axisX);
        y += gp.axis(axisY);
      }
    }

    const lenSq = x * x + y * y;
    if(lenSq > 1) {
      const inv = 1 / Math.sqrt(lenSq);
      x *= inv;
      y *= inv;
    }
    return out.set(x, y);
  }

  rebindDigital(name: keyof S, bindings: readonly DigitalBinding[]): void {
    const prev = this.getDigital(name);
    this.schema[name as string] = { ...prev, bindings: [...bindings] };
  }

  serializeBindings(): string {
    return JSON.stringify(this.schema);
  }

  loadBindings(json: string): void {
    const parsed = JSON.parse(json) as Record<string, ActionBindingDef>;
    this.schema = { ...this.schema, ...parsed };
  }
}

export type ReadonlyActionMap<S extends ActionSchema> = ExclusiveReadonly<ActionMap<S>, "rebindDigital" | "loadBindings">;

export interface ActionResourceHandle<S extends ActionSchema>
  extends Feature, ResourceToken<ActionMap<S>, ReadonlyActionMap<S>> {
  readonly token: ResourceToken<ActionMap<S>, ReadonlyActionMap<S>>,
  readonly feature: Feature
}

export function createActionResource<S extends ActionSchema>(name: string, schema: S): ActionResourceHandle<S> {
  const token = defineResource<ActionMap<S>, ReadonlyActionMap<S>>(`Actions<${name}>`);

  class ActionMapFeature extends Feature implements ActionResourceHandle<S> {
    static override readonly requires = [InputFeature];

    readonly __kind = token.__kind;
    readonly id = token.id;
    readonly name = token.name;
    readonly token = token;
    readonly feature: Feature = this;

    build(game: Game): void {
      const kb = game.world.requireResource(Keyboard);
      const ms = game.world.requireResource(Mouse);
      const gps = game.world.requireResource(Gamepads);
      game.insertResource(token, new ActionMap(schema, kb, ms, gps));
    }
  }
  Object.defineProperty(ActionMapFeature, "name", { value: `ActionMapFeature:${name}` });

  return new ActionMapFeature();
}
