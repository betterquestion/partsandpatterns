import { defineConfig } from "partsandpatterns/config";

export default defineConfig({
  entry: "src/main.ts",
  title: "partsandpatterns M5 — 2D Platformer (Box2D v3)",
  width: 1280,
  height: 720,
  plugins: ["@partsandpatterns/physics-2d"]
});
