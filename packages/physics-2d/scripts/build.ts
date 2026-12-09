import { resolve } from "node:path";
import { createPhysicsBuild } from "../../../scripts/build-physics.ts";

export const physics2d = createPhysicsBuild(resolve(import.meta.dir, ".."), "2d");

if(import.meta.main) {
  await physics2d.configure();
  await physics2d.build();
}
