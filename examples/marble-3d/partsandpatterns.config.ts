import { defineConfig } from "partsandpatterns/config";

export default defineConfig({
  entry: "src/main.ts",
  title: "partsandpatterns M5 — 3D Marble Arena (Box3D)",
  width: 1280,
  height: 720,
  plugins: ["@partsandpatterns/physics-3d"]
});
