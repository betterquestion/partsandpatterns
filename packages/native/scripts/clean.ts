import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

const packageDir = resolve(import.meta.dir, "..");

for(const dir of ["build", "dist", "generated"]) {
  rmSync(join(packageDir, dir), { recursive: true, force: true });
}

console.log("[@partsandpatterns/native] Cleaned build/, dist/ and generated/");
