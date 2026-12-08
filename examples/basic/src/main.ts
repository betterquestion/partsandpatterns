import { createGame, Startup, Update } from "sdl-ts/app";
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
  .addSystem(Startup, setupLighting)
  .addSystem(Startup, setupCamera)
  .addSystem(Startup, setupScene)
  .addSystem(Update, handleQuit)
  .addSystem(Update, handleSpinBoost)
  .addSystem(Update, rotateSpinners)
  .addSystem(Update, updateOrbitCamera)
  .addSystem(Update, drawGizmos);
