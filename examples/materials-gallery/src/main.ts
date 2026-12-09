import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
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
