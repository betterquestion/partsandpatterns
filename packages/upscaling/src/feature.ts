import { Feature, PostUpdate, system, type Game } from "partsandpatterns/app";
import { bool, Component, defineResource, f32, i32, managed, mut, query, type Entity } from "partsandpatterns/ecs";
import { Camera3D, RenderFeature, TAA } from "partsandpatterns/render";
import { RealTime } from "partsandpatterns/time";
import { resolveController, type DynamicResolutionController, type DynamicResolutionOptions } from "./dynamic-resolution.ts";
import { UpscalingManager, type UpscalingManagerOptions } from "./manager.ts";
import type { UpscalingMethod, UpscalingQuality } from "./types.ts";

/**
 * ECS resource managing upscaling provider detection, global selection, and
 * default quality preset.
 */
export const Upscaling = defineResource<UpscalingManager>("Upscaling", () => new UpscalingManager());
export type Upscaling = UpscalingManager;

/**
 * Attach to a 3D camera entity to enable automatic hardware-aware upscaling.
 *
 * - `method`: `"auto"` (uses global `Upscaling` selection) or a specific provider ID.
 * - `quality`: quality preset, or `null` to inherit the global `Upscaling.quality()`.
 * - `dynamicResolution`: opt into frame-time scaling or use `null` for fixed quality.
 * - `sharpness`: sharpening strength for temporal providers (default `0.2`).
 * - `enabled`: toggle upscaling on/off at runtime without removing the component.
 * - `reset`: increment on camera cuts to invalidate temporal history.
 */
export const Upscaler = Component.Struct(
  "Upscaler",
  {
    method: managed<UpscalingMethod>(() => "auto"),
    quality: managed<UpscalingQuality | null>(() => null),
    dynamicResolution: managed<DynamicResolutionOptions | null>(() => null),
    sharpness: f32(0.2),
    historyWeight: f32(0.875),
    jitterScale: f32(1),
    sequenceLength: i32(8),
    enabled: bool(true),
    reset: i32(0)
  },
  {
    requires: [() => Camera3D()]
  }
);

export type UpscalingFeatureOptions = UpscalingManagerOptions;

/**
 * Registers the `Upscaling` resource and synchronizes `Upscaler` camera
 * components with `Camera3D` and `TAA` prior to `RenderFeature::render`.
 */
export class UpscalingFeature extends Feature {
  static override readonly requires = [RenderFeature];

  private readonly options: UpscalingFeatureOptions;

  constructor(options: UpscalingFeatureOptions = {}) {
    super();
    this.options = options;
  }

  override build(game: Game): void {
    if(!game.world.hasResource(Upscaling)) {
      game.insertResource(Upscaling, new UpscalingManager(this.options));
    }

    const controllers = new Map<Entity, DynamicResolutionController>();
    const managedTaaEntities = new Set<Entity>();

    game.addSystem(
      PostUpdate,
      system(
        {
          real: RealTime,
          upscaling: Upscaling,
          cameras: query({ cam: mut(Camera3D), upscaler: Upscaler })
        },
        ({ real, upscaling, cameras }) => {
          for(const { $entity: entity, cam, upscaler } of cameras) {
            if(!upscaler.enabled) {
              controllers.delete(entity);
              cam.renderScale = 1;
              cam.upscaling = "bilinear";
              if(managedTaaEntities.has(entity)) {
                if(game.world.has(entity, TAA)) {
                  game.world.remove(entity, TAA);
                }
                managedTaaEntities.delete(entity);
              }
              continue;
            }

            const provider = upscaling.resolveProvider(upscaler.method);
            const quality = upscaler.quality ?? upscaling.quality();
            const preset = provider.resolveRenderScale(quality);
            let renderScale = preset;
            if(upscaler.dynamicResolution && !cam.target) {
              const controller = resolveController(controllers.get(entity), preset, upscaler.dynamicResolution);
              controllers.set(entity, controller);
              renderScale = controller.update(real.delta);
            } else {
              controllers.delete(entity);
            }
            provider.applyCamera(game.world, entity, cam, {
              quality,
              renderScale,
              sharpness: upscaler.sharpness,
              historyWeight: upscaler.historyWeight,
              jitterScale: upscaler.jitterScale,
              sequenceLength: upscaler.sequenceLength,
              reset: upscaler.reset,
              managedTaaEntities
            });
          }

          for(const entity of controllers.keys()) {
            if(!game.world.alive(entity) || !game.world.has(entity, Upscaler)) controllers.delete(entity);
          }

          for(const entity of managedTaaEntities) {
            if(!game.world.alive(entity) || !game.world.has(entity, Upscaler)) {
              if(game.world.alive(entity) && game.world.has(entity, TAA)) {
                game.world.remove(entity, TAA);
              }
              managedTaaEntities.delete(entity);
            }
          }
        }
      ).named("UpscalingFeature::apply")
    );
  }
}
