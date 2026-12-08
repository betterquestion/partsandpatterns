import { createGame, OnEnter, Startup, Update } from "sdl-ts/app";
import { AssetPlugin } from "sdl-ts/assets";
import { DiagnosticsPlugin } from "sdl-ts/diagnostics";
import { InputPlugin } from "sdl-ts/input";
import { RenderPlugin } from "sdl-ts/render";
import { TransformPlugin } from "sdl-ts/transform";
import { setupCamera } from "./camera.ts";
import { handleQuit } from "./controls.ts";
import { setupFloor } from "./floor.ts";
import { setupSphereGrid } from "./grid.ts";
import { animateAccentLight, setupLighting } from "./lighting.ts";
import { applyMood, handleMoodControls, LightingMood } from "./mood.ts";
import { animatePulseSphere, setupPulseSphere } from "./pulse-sphere.ts";

export default createGame()
  .use(TransformPlugin)
  .use(AssetPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .use(LightingMood)
  .addSystem(Startup, setupCamera)
  .addSystem(Startup, setupLighting)
  .addSystem(Startup, setupFloor)
  .addSystem(Startup, setupSphereGrid)
  .addSystem(Startup, setupPulseSphere)
  .addSystem(OnEnter(LightingMood, "day"), applyMood("day"))
  .addSystem(OnEnter(LightingMood, "sunset"), applyMood("sunset"))
  .addSystem(OnEnter(LightingMood, "neon"), applyMood("neon"))
  .addSystem(Update, handleQuit)
  .addSystem(Update, handleMoodControls)
  .addSystem(Update, animateAccentLight)
  .addSystem(Update, animatePulseSphere);
