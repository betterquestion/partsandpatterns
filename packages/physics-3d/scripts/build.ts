import { resolve } from "node:path";
import { createPhysicsBuild } from "../../../scripts/build-physics.ts";

export const physics3d = createPhysicsBuild(resolve(import.meta.dir, ".."), "3d");

if(import.meta.main) {
  await physics3d.configure();
  await physics3d.build();
}
