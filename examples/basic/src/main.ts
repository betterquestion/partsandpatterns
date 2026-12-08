import { createGame } from "sdl-ts/app";
import * as Schedule from "sdl-ts/app/schedule";
import { AssetPlugin } from "sdl-ts/assets";
import { DiagnosticsPlugin } from "sdl-ts/diagnostics";
import { InputPlugin } from "sdl-ts/input";
import { RenderPlugin } from "sdl-ts/render";
import { TransformPlugin } from "sdl-ts/transform";
import { setupCamera, updateOrbitCamera } from "./camera.ts";
import { handleQuit } from "./controls.ts";
import { drawGizmos } from "./gizmos.ts";
import { setupLighting } from "./lighting.ts";
import { handleSpinBoost, rotateSpinners, setupScene } from "./scene.ts";

export default createGame({ mode: "release" })
  .use(AssetPlugin)
  .use(TransformPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .addSystem(Schedule.Startup, setupLighting)
  .addSystem(Schedule.Startup, setupCamera)
  .addSystem(Schedule.Startup, setupScene)
  .addSystem(Schedule.Update, handleQuit)
  .addSystem(Schedule.Update, handleSpinBoost)
  .addSystem(Schedule.Update, rotateSpinners)
  .addSystem(Schedule.Update, updateOrbitCamera)
  .addSystem(Schedule.Update, drawGizmos);
