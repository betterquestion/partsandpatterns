import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { AudioFeature } from "partsandpatterns/audio";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
import { UiFeature } from "partsandpatterns/ui";
import { updateSparklesAndGizmos } from "./effects.ts";
import { handleInput } from "./input.ts";
import { setupScene } from "./setup.ts";
import { stepBoard } from "./simulation.ts";
import { AssetsRes, BoardRes } from "./state.ts";

export default createGame()
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(RenderFeature)
  .use(AudioFeature)
  .use(UiFeature)
  .use(DiagnosticsFeature)
  .insertResource(AssetsRes)
  .insertResource(BoardRes)
  .addSystem(Schedule.Startup, setupScene)
  .addSystem(Schedule.Update, handleInput)
  .addSystem(Schedule.Update, stepBoard)
  .addSystem(Schedule.Update, updateSparklesAndGizmos);
