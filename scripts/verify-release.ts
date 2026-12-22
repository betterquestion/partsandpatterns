// Usage: bun scripts/verify-release.ts <package> [--allow-incompatible]
//
// Tests a packed release together with what is already published, then writes its release notes to
// out/release-notes.md. Core is tested with the latest release of every add-on, and an add-on with
// the latest core it accepts. Each add-on's test/smoke game is typechecked, run and exported.
import { appendFileSync, cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acceptedCore,
  ADDONS,
  archiveName,
  archiveUrl,
  CORE,
  fetchReleasedManifest,
  findLatestRelease,
  getPackage,
  readManifest,
  readRemoteTags,
  repoRoot
} from "./release-packages.ts";

// Two seconds. An exported game takes its frame cap from the build.
const FRAMES = ["--frames", "120"];
const FRAME_CAP = ["--max-fps", "60", "--no-vsync"];

function smokeTest(id: string, core: string, addon: string): void {
  const { name, dir, native } = getPackage(id);
  const project = mkdtempSync(join(tmpdir(), "partsandpatterns-smoke-"));
  const env = {
    ...process.env,
    SDL_AUDIODRIVER: "dummy",
    SDL_VIDEODRIVER: "x11",
    SDL_GPU_DRIVER: "vulkan",
    XDG_DATA_HOME: join(project, "saves")
  };
  function run(...command: string[]): string {
    console.log(`$ ${command.join(" ")}`);
    const { exitCode, stdout } = Bun.spawnSync(command, { cwd: project, env, stdout: "pipe", stderr: "inherit", timeout: 120_000 });
    const output = stdout.toString();
    process.stdout.write(output);
    if(exitCode !== 0) throw new Error(`"${command.join(" ")}" failed`);
    return output;
  }
  function play(...command: string[]): void {
    if(!run("xvfb-run", "-a", ...command, ...FRAMES).includes("SMOKE OK")) throw new Error(`The ${id} smoke test did not finish`);
  }

  try {
    cpSync(join(repoRoot, dir, "test/smoke"), join(project, "src"), { recursive: true });
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "addon-smoke", private: true, type: "module" }));
    writeFileSync(join(project, "partsandpatterns.config.ts"), [
      "import { defineConfig } from \"partsandpatterns/config\";",
      `export default defineConfig(${JSON.stringify({ entry: "src/main.ts", ...(native ? { plugins: [name] } : {}) })});`
    ].join("\n"));
    writeFileSync(join(project, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "es2022",
        module: "esnext",
        moduleResolution: "bundler",
        lib: ["es2022"],
        strict: true,
        skipLibCheck: true,
        allowImportingTsExtensions: true,
        noEmit: true,
        types: ["bun"]
      },
      include: ["src", "partsandpatterns.config.ts"]
    }));
    run("bun", "add", core, addon);
    run("bun", "add", "--dev", "@types/bun");
    run("bun", "x", "tsc");
    play("node_modules/.bin/partsandpatterns", "run", ...FRAME_CAP);
    run("node_modules/.bin/partsandpatterns", "build", "--title", "AddonSmoke", ...FRAME_CAP);
    play("dist/AddonSmoke");
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

const id = process.argv[2] ?? "";
const allowIncompatible = process.argv.includes("--allow-incompatible");
const { name } = getPackage(id);
const { version, ...manifest } = readManifest(id);
const archive = join(repoRoot, "out", archiveName(id, version));
if(!existsSync(archive)) throw new Error(`${archive} is missing. Pack it first.`);
const tags = readRemoteTags();
const notes: string[] = [];

if(id === CORE) {
  const compatible: string[] = [];
  const outdated: string[] = [];
  for(const addon of ADDONS) {
    const released = await findLatestRelease(addon, tags);
    if(!released) continue;
    const range = acceptedCore(await fetchReleasedManifest(addon, released));
    const label = `${getPackage(addon).name} ${released}`;
    if(!Bun.semver.satisfies(version, range)) {
      console.log(`${label} accepts core ${range}, so it is not tested with ${version}`);
      outdated.push(label);
      continue;
    }
    try {
      smokeTest(addon, archive, archiveUrl(addon, released));
      compatible.push(`# ${label}\nbun add ${archiveUrl(addon, released)}`);
    } catch (error) {
      if(!allowIncompatible) throw new Error(`${label} does not work with core ${version}`, { cause: error });
      console.log(`Allowed: ${label} does not work with core ${version}: ${String(error)}`);
      outdated.push(label);
    }
  }
  notes.push("Linux x64 build made on Ubuntu 24.04. A Vulkan driver is required.", `\`\`\`sh\nbun add ${archiveUrl(id, version)}\n\`\`\``);
  if(compatible.length > 0) notes.push("## Compatible add-ons", `\`\`\`sh\n${compatible.join("\n\n")}\n\`\`\``);
  if(outdated.length > 0) notes.push(`These add-ons do not support this version yet: ${outdated.join(", ")}.`);
} else {
  const range = acceptedCore({ ...manifest, version });
  const core = await findLatestRelease(CORE, tags, range);
  if(!core) throw new Error(`No published core version matches ${range}. Release core first.`);
  smokeTest(id, archiveUrl(CORE, core), archive);
  notes.push(
    `Works with \`partsandpatterns\` ${range}. Tested with ${core}.${getPackage(id).native ? " Includes the native plugin for Linux x64." : ""}`,
    `\`\`\`sh\nbun add ${archiveUrl(id, version)}\n\`\`\``
  );
  if(getPackage(id).native) notes.push(`Then add \`"${name}"\` to \`plugins\` in \`partsandpatterns.config.ts\`.`);
}

writeFileSync(join(repoRoot, "out/release-notes.md"), notes.join("\n\n") + "\n");
if(process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, notes.join("\n\n") + "\n");
