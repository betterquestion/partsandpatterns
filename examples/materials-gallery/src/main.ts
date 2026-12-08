import { createGame, currentState, nextState, OnEnter, Startup, state, system, Update } from "sdl-ts/app";
import { AssetPlugin, Assets } from "sdl-ts/assets";
import { DiagnosticsPlugin, Gizmos } from "sdl-ts/diagnostics";
import { Commands, Component, mut, query, type Handle } from "sdl-ts/ecs";
import { InputPlugin, Keyboard, ScanCode } from "sdl-ts/input";
import { Color, Quat } from "sdl-ts/math";
import { PlatformResource } from "sdl-ts/platform";
import {
  AmbientLight,
  Camera3D,
  camera3D,
  CastShadows,
  createPlaneMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  PointLight,
  ReceiveShadows,
  RenderPlugin,
  StandardMaterial,
  Texture,
  type StandardMaterialData,
  type TextureData
} from "sdl-ts/render";
import { Time } from "sdl-ts/time";
import { Transform, TransformPlugin } from "sdl-ts/transform";

// ---------------------------------------------------------------------------
// Lighting Mood State Machine ("day" | "sunset" | "neon")
// Press Space to cycle moods, or 1 / 2 / 3 to jump directly.
// ---------------------------------------------------------------------------

type Mood = "day" | "sunset" | "neon";
const LightingMood = state<Mood>("LightingMood", "day");

const SunLight = Component.Tag("SunLight");
const AccentLight = Component.Tag("AccentLight");
const GalleryCamera = Component.Tag("GalleryCamera");
const PulseSphere = Component.Tag("PulseSphere");

interface MoodPreset {
  readonly clear: Color,
  readonly ambient: Color,
  readonly ambientBrightness: number,
  readonly sunColor: Color,
  readonly sunIlluminance: number,
  readonly sunDir: [number, number, number],
  readonly pointColor: Color,
  readonly pointIntensity: number
}

const MOOD_PRESETS: Record<Mood, MoodPreset> = {
  day: {
    clear: Color.srgb(0.11, 0.15, 0.22),
    ambient: Color.linear(0.38, 0.45, 0.58),
    ambientBrightness: 0.5,
    sunColor: Color.linear(1.0, 0.97, 0.92),
    sunIlluminance: 18000,
    sunDir: [6, 9, 5],
    pointColor: Color.linear(0.35, 0.72, 1.0),
    pointIntensity: 1100
  },
  sunset: {
    clear: Color.srgb(0.14, 0.08, 0.12),
    ambient: Color.linear(0.45, 0.24, 0.2),
    ambientBrightness: 0.32,
    sunColor: Color.linear(1.0, 0.58, 0.28),
    sunIlluminance: 15000,
    sunDir: [-8, 5, 4],
    pointColor: Color.linear(1.0, 0.45, 0.25),
    pointIntensity: 1300
  },
  neon: {
    clear: Color.srgb(0.03, 0.03, 0.08),
    ambient: Color.linear(0.14, 0.12, 0.35),
    ambientBrightness: 0.22,
    sunColor: Color.linear(0.55, 0.35, 1.0),
    sunIlluminance: 8500,
    sunDir: [4, 7, -6],
    pointColor: Color.linear(0.15, 1.0, 0.85),
    pointIntensity: 1900
  }
};

function makeFloorChecker(size = 256, cells = 12): TextureData {
  const pixels = new Uint8Array(size * size * 4);
  const cellPx = size / cells;
  for(let y = 0; y < size; y++) {
    for(let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const even = (Math.floor(x / cellPx) + Math.floor(y / cellPx)) % 2 === 0;
      const shade = even ? 185 : 108;
      pixels[idx] = shade;
      pixels[idx + 1] = shade + 6;
      pixels[idx + 2] = shade + 14;
      pixels[idx + 3] = 255;
    }
  }
  return { width: size, height: size, pixels };
}

function applyMood(mood: Mood) {
  return system(
    {
      ambient: mut(AmbientLight),
      cameras: query({ c: mut(Camera3D) }).where(GalleryCamera),
      suns: query({ l: mut(DirectionalLight), t: mut(Transform) }).where(SunLight),
      points: query({ l: mut(PointLight) }).where(AccentLight)
    },
    ({ ambient, cameras, suns, points }) => {
      const preset = MOOD_PRESETS[mood];
      ambient.color = preset.ambient;
      ambient.brightness = preset.ambientBrightness;

      for(const [, { c }] of cameras) {
        c.clearColor.set(preset.clear.r, preset.clear.g, preset.clear.b, 1);
      }

      for(const [, { l, t }] of suns) {
        l.color.set(preset.sunColor.r, preset.sunColor.g, preset.sunColor.b, 1);
        l.illuminance = preset.sunIlluminance;
        const [sx, sy, sz] = preset.sunDir;
        t.position.set(sx, sy, sz);
        t.lookAt([0, 0, 0]);
      }

      for(const [, { l }] of points) {
        l.color.set(preset.pointColor.r, preset.pointColor.g, preset.pointColor.b, 1);
        l.intensity = preset.pointIntensity;
      }
    }
  ).named(`MaterialsGallery::enter_${mood}`);
}

// Track the live-mutated hero material handle
let pulseMaterialHandle: Handle<StandardMaterialData> | null = null;

export default createGame()
  .use(TransformPlugin)
  .use(AssetPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .use(LightingMood)
  .addSystem(
    Startup,
    system(
      {
        meshes: Assets(Mesh),
        materials: Assets(Material),
        textures: Assets(Texture),
        commands: Commands
      },
      ({ meshes, materials, textures, commands }) => {
        const sphereMesh = meshes.add(createSphereMesh(0.58, 32, 20));
        const heroSphereMesh = meshes.add(createSphereMesh(0.72, 36, 24));
        const floorMesh = meshes.add(createPlaneMesh(20, 14));
        const floorTex = textures.add(makeFloorChecker());

        // Camera framing the 5x3 PBR sphere grid
        commands.spawn(
          GalleryCamera(),
          ...camera3D({
            transform: Transform.fromXYZ(0, 5.2, 8.8).lookingAt(0, 0.35, -0.3),
            clearColor: MOOD_PRESETS.day.clear
          })
        );

        // Shadow-casting directional light
        const [sx, sy, sz] = MOOD_PRESETS.day.sunDir;
        commands.spawn(
          SunLight(),
          DirectionalLight({
            color: MOOD_PRESETS.day.sunColor,
            illuminance: MOOD_PRESETS.day.sunIlluminance,
            shadows: true
          }),
          Transform.fromXYZ(sx, sy, sz).lookingAt(0, 0, 0)
        );

        // Orbiting accent point light
        commands.spawn(
          AccentLight(),
          PointLight({
            color: MOOD_PRESETS.day.pointColor,
            intensity: MOOD_PRESETS.day.pointIntensity,
            range: 14
          }),
          Transform.fromXYZ(0, 2.4, 2.5)
        );

        // Checkerboard ground plane receiving shadows
        const floorMat = materials.add(
          StandardMaterial({
            baseColor: Color.white(),
            baseColorTexture: floorTex,
            roughness: 0.72,
            metallic: 0.08
          })
        );
        commands.spawn(
          Mesh3D({ mesh: floorMesh }),
          MeshMaterial({ material: floorMat }),
          ReceiveShadows(),
          Transform.fromXYZ(0, -0.65, 0)
        );

        // 5x3 PBR matrix:
        // Columns (X): roughness 0.08 -> 0.95
        // Rows (Z): metallic 0.0 (crimson ceramic), 0.45 (emerald alloy), 0.85 (gold metal)
        const roughnessSteps = [0.08, 0.28, 0.5, 0.72, 0.95];
        const rowConfigs: Array<{ z: number, metallic: number, color: Color }> = [
          { z: -2.2, metallic: 0.0, color: Color.srgb(0.86, 0.24, 0.28) },
          { z: 0.0, metallic: 0.45, color: Color.srgb(0.22, 0.74, 0.58) },
          { z: 2.2, metallic: 0.85, color: Color.srgb(0.95, 0.78, 0.32) }
        ];

        for(let r = 0; r < rowConfigs.length; r++) {
          const row = rowConfigs[r]!;
          for(let c = 0; c < roughnessSteps.length; c++) {
            const x = (c - 2) * 1.65;
            const roughness = roughnessSteps[c]!;
            const mat = materials.add(
              StandardMaterial({
                baseColor: row.color,
                metallic: row.metallic,
                roughness
              })
            );
            commands.spawn(
              Mesh3D({ mesh: sphereMesh }),
              MeshMaterial({ material: mat }),
              CastShadows(),
              ReceiveShadows(),
              Transform.fromXYZ(x, 0.05, row.z)
            );
          }
        }

        // Elevated pulsing hero sphere demonstrating live Assets(Material).getMut()
        pulseMaterialHandle = materials.add(
          StandardMaterial({
            baseColor: Color.srgb(0.55, 0.78, 1.0),
            emissive: Color.linear(0.15, 0.35, 0.75),
            metallic: 0.85,
            roughness: 0.18
          })
        );
        commands.spawn(
          PulseSphere(),
          Mesh3D({ mesh: heroSphereMesh }),
          MeshMaterial({ material: pulseMaterialHandle }),
          CastShadows(),
          ReceiveShadows(),
          Transform.fromXYZ(0, 2.05, -2.2)
        );
      }
    ).named("MaterialsGallery::setup")
  )
  .addSystem(OnEnter(LightingMood, "day"), applyMood("day"))
  .addSystem(OnEnter(LightingMood, "sunset"), applyMood("sunset"))
  .addSystem(OnEnter(LightingMood, "neon"), applyMood("neon"))
  .addSystem(
    Update,
    system(
      {
        kb: Keyboard,
        platform: PlatformResource,
        mood: currentState(LightingMood),
        next: nextState(LightingMood)
      },
      ({ kb, platform, mood, next }) => {
        if(kb.justPressed(ScanCode.Escape)) {
          platform.application.requestQuit();
          return;
        }
        if(kb.justPressed(ScanCode.Digit1)) {
          next.set("day");
        } else if(kb.justPressed(ScanCode.Digit2)) {
          next.set("sunset");
        } else if(kb.justPressed(ScanCode.Digit3)) {
          next.set("neon");
        } else if(kb.justPressed(ScanCode.Space)) {
          const order: Mood[] = ["day", "sunset", "neon"];
          const nextMood = order[(order.indexOf(mood.current) + 1) % order.length]!;
          next.set(nextMood);
        }
      }
    ).named("MaterialsGallery::moodControls")
  )
  .addSystem(
    Update,
    system(
      {
        time: Time,
        materials: Assets(Material),
        gizmos: Gizmos,
        points: query({ t: mut(Transform), l: PointLight }).where(AccentLight),
        hero: query({ t: mut(Transform) }).where(PulseSphere)
      },
      ({ time, materials, gizmos, points, hero }) => {
        const elapsed = time.elapsed;

        // Sweep accent point light across the grid
        const lx = Math.cos(elapsed * 0.9) * 4.4;
        const ly = 2.1 + Math.sin(elapsed * 1.8) * 0.55;
        const lz = Math.sin(elapsed * 0.9) * 2.8;
        for(const [, { t, l }] of points) {
          t.position.set(lx, ly, lz);
          gizmos.sphere([lx, ly, lz], 0.2, l.color.toColor(), 14);
        }

        // Bob hero sphere and animate its roughness + emissive glow live
        for(const [, { t }] of hero) {
          t.position.set(0, 2.05 + Math.sin(elapsed * 2.1) * 0.25, -2.2);
          const q = Quat.fromAxisAngle([0, 1, 0], elapsed * 0.7);
          t.rotation.set(q.x, q.y, q.z, q.w);
        }

        if(pulseMaterialHandle !== null) {
          const mat = materials.getMut(pulseMaterialHandle);
          if(mat) {
            const pulse = 0.5 + 0.5 * Math.sin(elapsed * 2.5);
            mat.roughness = 0.1 + pulse * 0.55;
            mat.emissive = Color.linear(0.12 + pulse * 0.35, 0.25 + pulse * 0.5, 0.75);
          }
        }
      }
    ).named("MaterialsGallery::animate")
  );
