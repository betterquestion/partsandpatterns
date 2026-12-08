import { createGame, Startup, Update } from "sdl-ts/app";
import { AssetPlugin } from "sdl-ts/assets";
import { DiagnosticsPlugin } from "sdl-ts/diagnostics";
import { InputPlugin } from "sdl-ts/input";
import { RenderPlugin } from "sdl-ts/render";
import { TransformPlugin } from "sdl-ts/transform";
import { setupSolarSystem } from "./bodies.ts";
import { setupCamera } from "./camera.ts";
import { handleQuit, handleTimeControls } from "./controls.ts";
import { drawOrbitalGizmos } from "./gizmos.ts";
import { setupLighting } from "./lighting.ts";
import { updateOrbits } from "./orbits.ts";

export default createGame({ mode: "release" })
  .use(AssetPlugin)
  .use(TransformPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .addSystem(Startup, setupLighting)
  .addSystem(Startup, setupCamera)
  .addSystem(Startup, setupSolarSystem)
  .addSystem(Update, handleQuit)
  .addSystem(Update, handleTimeControls)
  .addSystem(Update, updateOrbits)
  .addSystem(Update, drawOrbitalGizmos);
