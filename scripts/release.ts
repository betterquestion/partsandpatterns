// Usage: bun release <package> <patch|minor|major|version> [--dry-run] [--yes] [--allow-incompatible]
//
// Bumps one package on main and pushes the commit with its tag. The tag starts the release workflow.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  acceptedCore,
  ADDONS,
  CORE,
  fetchReleasedManifest,
  findLatestRelease,
  getPackage,
  nextVersion,
  PACKAGES,
  readManifest,
  readRemoteTags,
  repoRoot,
  REPOSITORY,
  tagFor
} from "./release-packages.ts";

/** The workflow reads this from the commit message. */
const ALLOW_INCOMPATIBLE = "Allow-Incompatible: true";

function run(command: string, ...args: string[]): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync([command, ...args], { cwd: repoRoot });
  if(exitCode !== 0) throw new Error(`"${command} ${args.join(" ")}" failed:\n${stderr.toString()}`);
  return stdout.toString().trim();
}

/** Reasons not to release from the current checkout. */
function findProblems(tag: string, tags: readonly string[]): string[] {
  const problems: string[] = [];
  if(run("git", "branch", "--show-current") !== "main") problems.push("The current branch is not main.");
  if(run("git", "status", "--porcelain", "--untracked-files=no")) problems.push("There are uncommitted changes.");
  run("git", "fetch", "--quiet", "origin", "main");
  if(run("git", "rev-parse", "HEAD") !== run("git", "rev-parse", "origin/main")) problems.push("The checkout is not in sync with origin/main.");
  if(tags.includes(tag)) problems.push(`The tag ${tag} already exists.`);

  // Release commits only change versions, so several releases can follow one CI run.
  const tested = run("git", "log", "-1", "--format=%H", "--extended-regexp", "--invert-grep", "--grep=^Release .*[0-9]+\\.[0-9]+\\.[0-9]+");
  const ci = JSON.parse(run("gh", "run", "list", "-R", REPOSITORY, "--workflow", "ci.yml", "--commit", tested, "--json", "status,conclusion")) as
    Array<{ status: string, conclusion: string }>;
  if(ci[0]?.conclusion !== "success") problems.push(`CI has not passed for ${tested.slice(0, 7)} (${ci[0]?.conclusion || ci[0]?.status || "no run"}).`);
  return problems;
}

/** Released add-ons that accept the current core version but not the next one. */
async function findBrokenAddons(current: string, next: string, tags: readonly string[]): Promise<string[]> {
  const broken: string[] = [];
  for(const id of ADDONS) {
    const version = await findLatestRelease(id, tags);
    if(!version) continue;
    const range = acceptedCore(await fetchReleasedManifest(id, version));
    if(Bun.semver.satisfies(current, range) && !Bun.semver.satisfies(next, range)) broken.push(`${id} ${version} (accepts core ${range})`);
  }
  return broken;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      yes: { type: "boolean" },
      "allow-incompatible": { type: "boolean" }
    }
  });
  const [id, bump] = positionals;
  if(!id || !bump || positionals.length > 2) {
    throw new Error(`Usage: bun release <${Object.keys(PACKAGES).join("|")}> <patch|minor|major|version> [--dry-run] [--yes] [--allow-incompatible]`);
  }

  const { name, dir } = getPackage(id);
  const manifest = readManifest(id);
  const version = nextVersion(manifest.version, bump);
  const tag = tagFor(id, version);
  const tags = readRemoteTags();
  console.log(`${name}: ${manifest.version} -> ${version} (tag ${tag})`);
  const manifestPath = join(repoRoot, dir, "package.json");
  // Edited as text to keep the file's formatting.
  let updated = readFileSync(manifestPath, "utf8").replace(`"version": "${manifest.version}"`, `"version": "${version}"`);
  if(id !== CORE) {
    const range = `^${readManifest(CORE).version}`;
    const core = getPackage(CORE).name;
    updated = updated.replace(`"${core}": "${acceptedCore(manifest)}"`, `"${core}": "${range}"`);
    console.log(`Accepts core ${range}`);
  }

  const problems = findProblems(tag, tags);
  if(id === CORE) {
    const broken = await findBrokenAddons(manifest.version, version, tags);
    if(broken.length > 0) {
      console.log(`These add-ons do not accept core ${version}:\n${broken.map(addon => `  ${addon}`).join("\n")}`);
      if(!values["allow-incompatible"]) problems.push("Pass --allow-incompatible to release core before those add-ons are updated.");
    }
  }
  if(problems.length > 0) console.error(`Cannot release:\n${problems.map(problem => `  ${problem}`).join("\n")}`);
  if(values["dry-run"] || problems.length > 0) {
    process.exitCode = problems.length > 0 ? 1 : 0;
    return;
  }
  if(!values.yes && !confirm(`Push ${tag} and start the release?`)) return;

  writeFileSync(manifestPath, updated);
  run("bun", "install", "--lockfile-only");
  const message = [`Release ${id === CORE ? "" : `${id} `}${version}`];
  if(id === CORE && values["allow-incompatible"]) message.push(ALLOW_INCOMPATIBLE);
  run("git", "commit", ...message.flatMap(part => ["-m", part]), "--", join(dir, "package.json"), "bun.lock");
  run("git", "tag", tag);
  run("git", "push", "--atomic", "origin", "main", tag);
  console.log(`Pushed. Follow the build at https://github.com/${REPOSITORY}/actions/workflows/release.yml`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
