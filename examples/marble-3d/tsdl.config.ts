import { defineConfig } from "sdl-ts/config";

export default defineConfig({
  entry: "src/main.ts",
  title: "sdl-ts M5 — 3D Marble Arena (Box3D)",
  width: 1280,
  height: 720,
  plugins: ["@sdl-ts/physics-3d"]
});
