import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { AudioFeature } from "partsandpatterns/audio";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
import { UiFeature } from "partsandpatterns/ui";
import { updateRace } from "./race.ts";
import { Controls, RallyStateRes } from "./state.ts";
import { setupWorld } from "./track.ts";

export default createGame()
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(Controls)
  .use(RenderFeature)
  .use(AudioFeature)
  .use(UiFeature)
  .use(DiagnosticsFeature)
  .insertResource(RallyStateRes)
  .addSystem(Schedule.Startup, setupWorld)
  .addSystem(Schedule.Update, updateRace);
