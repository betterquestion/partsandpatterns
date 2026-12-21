import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { crc32 } from "node:zlib";
import { assertNativeHostBuilt } from "../native/index.ts";
import type { PartsAndPatternsConfig } from "./config.ts";
import type { ResolvedNativePlugin } from "./helpers.ts";
import { readLayout, words, writePacks } from "./packs.ts";

interface ExportOptions {
  root: string,
  staging: string,
  bundle: string,
  assets: string,
  plugins: ReadonlyArray<string | ResolvedNativePlugin>,
  hostBinary?: string,
  title: string,
  width: number,
  height: number,
  vsync: boolean,
  fps: number,
  build: PartsAndPatternsConfig["build"]
}

function field(value: string) {
  if(!value || value.includes("\0")) throw new Error("Invalid empty or NUL-containing game setting");
  return Buffer.from(value + "\0");
}

function checkOutput(dist: string, manifest: string) {
  if(!existsSync(dist)) return;
  if(!lstatSync(dist).isDirectory()) throw new Error("Expected a dist directory");
  const generated = new Set<string>(existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).files : []);
  generated.add("game.js");
  function inspect(prefix: string) {
    for(const entry of readdirSync(join(dist, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if(entry.isDirectory() && (path === "data" || path === "plugins")) inspect(path + "/");
      else if(!entry.isFile() || !generated.has(path)) throw new Error("Refusing to replace unrelated dist/" + path);
    }
  }
  inspect("");
}

export function exportGame(options: ExportOptions) {
  const { root, staging, title, width, height, vsync, fps, plugins, build } = options;
  const fallback = title.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  const reserved = /^(data|plugins|con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
  const id = build?.name ?? (fallback && !reserved.test(fallback) ? fallback : "game");
  if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id) || reserved.test(id)) throw new Error("Invalid build.name");
  if(Math.max(width, height, fps) > 0x7fffffff || plugins.length > 256) throw new Error("Game settings exceed native limits");
  const executable = id + (process.platform === "win32" ? ".exe" : "");
  const cache = join(root, ".cache", "partsandpatterns");
  const manifest = join(cache, "pack-layout.json");
  const output = join(staging, "release");
  const dist = join(root, "dist");
  checkOutput(dist, manifest);
  const { packs, layout } = writePacks(options.assets, join(output, "data"), build?.assets, readLayout(manifest));
  const files = [executable];
  const parts = [words(width, height, Number(vsync), fps, packs.length, plugins.length), field(title), field(id)];
  for(const pack of packs) {
    parts.push(words(pack.checksum), field(pack.name));
    files.push("data/" + pack.name);
  }
  if(plugins.length) mkdirSync(join(output, "plugins"));
  const copiedPluginFiles = new Set<string>();
  for(const [i, raw] of plugins.entries()) {
    const pluginPath = typeof raw === "string" ? raw : raw.entry;
    const deps = typeof raw === "string" ? [] : raw.dependencies;
    const optional = typeof raw === "string" ? false : raw.optional;
    const extension = extname(pluginPath);
    if(!/^\.[a-zA-Z0-9]+$/.test(extension)) throw new Error("Expected a native library extension: " + pluginPath);
    const filename = "plugin-" + i + extension;
    copyFileSync(pluginPath, join(output, "plugins", filename));
    copiedPluginFiles.add(filename);
    parts.push(field((optional ? "?" : "") + filename));
    files.push("plugins/" + filename);
    for(const dep of deps) {
      const depName = basename(dep);
      if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(depName)) {
        throw new Error("Invalid native plugin dependency filename: " + dep);
      }
      if(!copiedPluginFiles.has(depName)) {
        copyFileSync(dep, join(output, "plugins", depName));
        copiedPluginFiles.add(depName);
        files.push("plugins/" + depName);
      }
    }
  }
  parts.push(readFileSync(options.bundle));
  const payload = Buffer.concat(parts);
  if(payload.length > 256 * 1024 ** 2) throw new Error("Embedded game exceeds 256 MiB");
  const host = readFileSync(options.hostBinary ?? assertNativeHostBuilt());
  const marker = Buffer.from("PP_GAME_LOCATION_01");
  const offset = host.indexOf(marker);
  if(offset < 0 || offset !== host.lastIndexOf(marker) || !host.subarray(offset + marker.length, offset + marker.length + 12).equals(Buffer.alloc(12))) {
    throw new Error("Expected a matching unmodified native host template");
  }
  words(host.length, payload.length, crc32(payload)).copy(host, offset + marker.length);
  writeFileSync(join(output, executable), Buffer.concat([host, payload]), { mode: 0o755 });

  mkdirSync(cache, { recursive: true });
  const next = join(staging, "layout.json");
  writeFileSync(next, JSON.stringify({ ...layout, files }, null, 2) + "\n");
  const backup = join(staging, "previous");
  if(existsSync(dist)) renameSync(dist, backup);
  try {
    renameSync(output, dist);
    renameSync(next, manifest);
  } catch (error) {
    if(existsSync(dist)) renameSync(dist, output);
    if(existsSync(backup)) renameSync(backup, dist);
    throw error;
  }
  return join(dist, executable);
}
