import { system } from "partsandpatterns/app";
import { mut, query } from "partsandpatterns/ecs";
import { Quat } from "partsandpatterns/math";
import { Time } from "partsandpatterns/time";
import { Transform } from "partsandpatterns/transform";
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
