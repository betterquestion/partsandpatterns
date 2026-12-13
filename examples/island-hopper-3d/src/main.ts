import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { AudioFeature } from "partsandpatterns/audio";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
import { UiFeature } from "partsandpatterns/ui";
import { Physics3DFeature } from "@partsandpatterns/physics-3d";
import { setupWorld } from "./level.ts";
import { updatePlayer } from "./player.ts";
import { Controls, IslandStateRes } from "./state.ts";
import { updateCollectiblesAndWorld } from "./world.ts";

export default createGame()
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(Controls)
  .use(RenderFeature)
  .use(AudioFeature)
  .use(UiFeature)
  .use(DiagnosticsFeature)
  .use(new Physics3DFeature({ gravity: [0, -22, 0] }))
  .insertResource(IslandStateRes)
  .addSystem(Schedule.Startup, setupWorld)
  .addSystem(Schedule.Update, updatePlayer)
  .addSystem(Schedule.Update, updateCollectiblesAndWorld);
