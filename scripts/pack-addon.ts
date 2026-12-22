// Usage: bun scripts/pack-addon.ts <upscaling|physics-2d|physics-3d>
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ADDONS, archiveName, getPackage, readManifest, repoRoot } from "./release-packages.ts";

/** Packs an add-on into out/ and returns the path. */
export function packAddon(id: string, root = repoRoot): string {
  if(!ADDONS.includes(id)) throw new Error(`Choose an add-on to pack: ${ADDONS.join(", ")}`);
  const { dir, native } = getPackage(id);
  const source = join(root, dir);
  const manifest = readManifest(id, root);
  const output = join(root, "out", archiveName(id, manifest.version));

  const stage = mkdtempSync(join(tmpdir(), "partsandpatterns-pack-"));
  try {
    cpSync(join(source, "src"), join(stage, "src"), { recursive: true });
    cpSync(join(source, "README.md"), join(stage, "README.md"));
    cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));

    if(native?.sharedSource) {
      cpSync(join(root, native.sharedSource), join(stage, "src/shared"), { recursive: true });
      const importPath = `../../${native.sharedSource.replace(/^packages\//, "")}/`;
      for(const file of readdirSync(join(stage, "src"))) {
        if(!file.endsWith(".ts")) continue;
        const path = join(stage, "src", file);
        writeFileSync(path, readFileSync(path, "utf8").replaceAll(`"${importPath}`, "\"./shared/"));
      }
    }
    if(native?.library) {
      if(process.platform !== "linux" || process.arch !== "x64") throw new Error("Native add-ons can only be packed on Linux x64.");
      const library = join(source, native.library);
      if(!existsSync(library)) throw new Error(`${library} is missing. Run "bun run build:physics" first.`);
      const cache = readFileSync(join(source, "build/CMakeCache.txt"), "utf8");
      if(!/^CMAKE_BUILD_TYPE:\w+=Release$/m.test(cache)) throw new Error(`${library} is not a Release build. Run "BUILD_TYPE=Release bun run build:physics" first.`);
      mkdirSync(join(stage, dirname(native.library)), { recursive: true });
      cpSync(library, join(stage, native.library));
    }
    for(const [name, notice] of Object.entries(native?.notices ?? {})) {
      mkdirSync(join(stage, "third-party"), { recursive: true });
      cpSync(join(source, notice), join(stage, "third-party", name));
    }
    for(const file of new Bun.Glob("src/**/*.ts").scanSync(stage)) {
      const outside = /from "((?:\.\.\/)+[^"]*)"/.exec(readFileSync(join(stage, file), "utf8"))?.[1];
      if(outside && join(dirname(file), outside).startsWith("..")) throw new Error(`${file} imports ${outside} from outside the package`);
    }

    const { private: _private, scripts: _scripts, devDependencies: _devDependencies, ...published } = manifest;
    writeFileSync(join(stage, "package.json"), JSON.stringify({
      ...published,
      ...(native ? { os: ["linux"], cpu: ["x64"], libc: ["glibc"] } : {})
    }, null, 2) + "\n");

    mkdirSync(dirname(output), { recursive: true });
    const pack = Bun.spawnSync(["bun", "pm", "pack", "--filename", output, "--quiet"], { cwd: stage, stdout: "ignore", stderr: "inherit" });
    if(pack.exitCode !== 0) throw new Error(`Could not pack ${basename(output)}`);
    return output;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if(import.meta.main) console.log(packAddon(process.argv[2] ?? ""));
