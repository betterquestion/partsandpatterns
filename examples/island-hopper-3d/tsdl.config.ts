import { defineConfig } from "sdl-ts/config";

export default defineConfig({
  entry: "src/main.ts",
  title: "sdl-ts — Island Hopper 3D (Kenney 3D + Box3D Physics)",
  width: 1280,
  height: 720,
  plugins: ["@sdl-ts/physics-3d"]
});
