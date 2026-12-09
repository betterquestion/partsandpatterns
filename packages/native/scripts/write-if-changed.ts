import { existsSync, readFileSync, writeFileSync } from "node:fs";

export function writeIfChanged(path: string, contents: string) {
  if(existsSync(path) && readFileSync(path, "utf8") === contents) return;
  writeFileSync(path, contents, "utf8");
}
