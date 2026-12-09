import { currentState, nextState, state, system } from "partsandpatterns/app";
import { Component, mut, query } from "partsandpatterns/ecs";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { Color } from "partsandpatterns/math";
import { AmbientLight, Camera3D, DirectionalLight, PointLight } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";

// ---------------------------------------------------------------------------
// Lighting Mood State Machine ("day" | "sunset" | "neon")
// Press Space to cycle moods, or 1 / 2 / 3 to jump directly.
// ---------------------------------------------------------------------------

export type Mood = "day" | "sunset" | "neon";
export const LightingMood = state<Mood>("LightingMood", "day");

export const SunLight = Component.Tag("SunLight");
export const AccentLight = Component.Tag("AccentLight");
export const GalleryCamera = Component.Tag("GalleryCamera");

export interface MoodPreset {
  readonly clear: Color,
  readonly ambient: Color,
  readonly ambientBrightness: number,
  readonly sunColor: Color,
  readonly sunIlluminance: number,
  readonly sunDir: [number, number, number],
  readonly pointColor: Color,
  readonly pointIntensity: number
}

export const MOOD_PRESETS: Record<Mood, MoodPreset> = {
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

export function applyMood(mood: Mood) {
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
        Transform.lookAt(t, [0, 0, 0]);
      }

      for(const [, { l }] of points) {
        l.color.set(preset.pointColor.r, preset.pointColor.g, preset.pointColor.b, 1);
        l.intensity = preset.pointIntensity;
      }
    }
  ).named(`MaterialsGallery::enter_${mood}`);
}

export const handleMoodControls = system(
  {
    kb: Keyboard,
    mood: currentState(LightingMood),
    next: nextState(LightingMood)
  },
  ({ kb, mood, next }) => {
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
).named("MaterialsGallery::moodControls");
