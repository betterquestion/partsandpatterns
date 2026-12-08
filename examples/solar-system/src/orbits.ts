import { system } from "sdl-ts/app";
import { mut, query } from "sdl-ts/ecs";
import { Quat } from "sdl-ts/math";
import { Time } from "sdl-ts/time";
import { Transform } from "sdl-ts/transform";
import { OrbitSpin } from "./components.ts";
import { handleTimeControls } from "./controls.ts";

export const updateOrbits = system(
  {
    time: Time,
    spinners: query({ t: mut(Transform), spin: OrbitSpin })
  },
  ({ time, spinners }) => {
    for(const [, { t, spin }] of spinners) {
      t.rotation.multiply(Quat.fromAxisAngle([0, 1, 0], time.delta * spin.speed));
    }
  }
).named("solar::updateOrbits").after(handleTimeControls);
