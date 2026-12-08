import { createGame } from "sdl-ts/app";
import * as Schedule from "sdl-ts/app/schedule";
import { AssetFeature } from "sdl-ts/assets";
import { DiagnosticsFeature } from "sdl-ts/diagnostics";
import { InputFeature } from "sdl-ts/input";
import { RenderFeature } from "sdl-ts/render";
import { TransformFeature } from "sdl-ts/transform";
import { setupSolarSystem } from "./bodies.ts";
import { setupCamera } from "./camera.ts";
import { handleQuit, handleTimeControls } from "./controls.ts";
import { drawOrbitalGizmos } from "./gizmos.ts";
import { setupLighting } from "./lighting.ts";
import { updateOrbits } from "./orbits.ts";

export default createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(InputFeature)
  .use(RenderFeature)
  .use(DiagnosticsFeature)
  .addSystem(Schedule.Startup, setupLighting)
  .addSystem(Schedule.Startup, setupCamera)
  .addSystem(Schedule.Startup, setupSolarSystem)
  .addSystem(Schedule.Update, handleQuit)
  .addSystem(Schedule.Update, handleTimeControls)
  .addSystem(Schedule.Update, updateOrbits)
  .addSystem(Schedule.Update, drawOrbitalGizmos);
