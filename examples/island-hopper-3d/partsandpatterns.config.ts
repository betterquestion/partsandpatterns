import { defineConfig } from "partsandpatterns/config";

export default defineConfig({
  entry: "src/main.ts",
  title: "partsandpatterns — Island Hopper 3D (Kenney 3D + Box3D Physics)",
  width: 1280,
  height: 720,
  plugins: ["@partsandpatterns/physics-3d"]
});
