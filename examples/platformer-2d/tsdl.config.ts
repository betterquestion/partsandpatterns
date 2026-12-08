import { defineConfig } from "sdl-ts/config";

export default defineConfig({
  entry: "src/main.ts",
  title: "sdl-ts M5 — 2D Platformer (Box2D v3)",
  width: 1280,
  height: 720,
  plugins: ["@sdl-ts/physics-2d"]
});
