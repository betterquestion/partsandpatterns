import { AnimationFeature } from "./animation/index.ts";
import { Feature, type Game } from "./app/index.ts";
import { AssetFeature } from "./assets/index.ts";
import { AudioFeature } from "./audio/index.ts";
import { DiagnosticsFeature } from "./diagnostics/index.ts";
import { InputFeature } from "./input/index.ts";
import { RenderFeature } from "./render/index.ts";
import { TransformFeature } from "./transform/index.ts";
import { UiFeature } from "./ui/index.ts";

/** Built-in game features in dependency order. Physics addons remain opt-in. */
export class DefaultFeatures extends Feature {
  build(game: Game) {
    game.use(AssetFeature)
      .use(TransformFeature)
      .use(InputFeature)
      .use(AnimationFeature)
      .use(RenderFeature)
      .use(AudioFeature)
      .use(UiFeature)
      .use(DiagnosticsFeature);
  }
}
