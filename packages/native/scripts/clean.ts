import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dir, "..");

for(const dir of ["build", "dist"]) {
  rmSync(join(packageDir, dir), { recursive: true, force: true });
}

console.log("[@partsandpatterns/native] Cleaned build/ and dist/");
