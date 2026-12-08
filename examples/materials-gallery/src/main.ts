import { createGame } from "sdl-ts/app";
import * as Schedule from "sdl-ts/app/schedule";
import { AssetFeature } from "sdl-ts/assets";
import { DiagnosticsFeature } from "sdl-ts/diagnostics";
import { InputFeature } from "sdl-ts/input";
import { RenderFeature } from "sdl-ts/render";
import { TransformFeature } from "sdl-ts/transform";
import { setupCamera } from "./camera.ts";
import { handleQuit } from "./controls.ts";
import { setupFloor } from "./floor.ts";
import { setupSphereGrid } from "./grid.ts";
import { animateAccentLight, setupLighting } from "./lighting.ts";
import { applyMood, handleMoodControls, LightingMood } from "./mood.ts";
import { animatePulseSphere, setupPulseSphere } from "./pulse-sphere.ts";

export default createGame()
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(RenderFeature)
  .use(DiagnosticsFeature)
  .use(LightingMood)
  .addSystem(Schedule.Startup, setupCamera)
  .addSystem(Schedule.Startup, setupLighting)
  .addSystem(Schedule.Startup, setupFloor)
  .addSystem(Schedule.Startup, setupSphereGrid)
  .addSystem(Schedule.Startup, setupPulseSphere)
  .addSystem(Schedule.OnEnter(LightingMood, "day"), applyMood("day"))
  .addSystem(Schedule.OnEnter(LightingMood, "sunset"), applyMood("sunset"))
  .addSystem(Schedule.OnEnter(LightingMood, "neon"), applyMood("neon"))
  .addSystem(Schedule.Update, handleQuit)
  .addSystem(Schedule.Update, handleMoodControls)
  .addSystem(Schedule.Update, animateAccentLight)
  .addSystem(Schedule.Update, animatePulseSphere);
