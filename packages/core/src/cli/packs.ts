import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { PackOptions } from "./config.ts";

const footerBytes = 16;
const maxIndex = 64 * 1024 * 1024;
const maxAsset = 256 * 1024 * 1024;

interface Pack {
  name: string,
  file: string,
  bytes: number,
  indexBytes: number,
  records: Buffer[]
}

export interface PackLayout {
  version: 1,
  entries: Array<[string, string]>
}

export function readLayout(file: string) {
  const previous = new Map<string, string>();
  if(!existsSync(file)) return previous;
  const layout: PackLayout = JSON.parse(readFileSync(file, "utf8"));
  if(layout.version !== 1 || !Array.isArray(layout.entries)) throw new Error("Unsupported pack layout");
  for(const [path, name] of layout.entries) {
    if(typeof path !== "string" || typeof name !== "string" || !/^[a-z0-9_-]+-[0-9]{3,4}\.pak$/.test(name)) {
      throw new Error("Invalid pack layout entry");
    }
    previous.set(path, name);
  }
  return previous;
}

function collectFiles(root: string, dir = root, paths: string[] = []) {
  for(const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    const path = relative(root, file).split(sep).join("/");
    if(/[\\:]/.test(path) || Array.from(path).some(c => c.charCodeAt(0) < 32) || /[. ]$/.test(path) || Buffer.byteLength(path) >= 1024) {
      throw new Error("Invalid asset path: " + path);
    }
    if(entry.isDirectory()) collectFiles(root, file, paths);
    else if(entry.isFile()) paths.push(path);
    else throw new Error("Unsupported asset or symbolic link: " + path);
  }
  return paths;
}

function packLimit(value: PackOptions["maxPackSize"] = 1024 ** 3) {
  const match = typeof value === "string" ? /^(\d+)\s*(KB|MB|GB)$/i.exec(value) : null;
  const size = match ? Number(match[1]) * 1024 ** (["KB", "MB", "GB"].indexOf(match[2]!.toUpperCase()) + 1) : Number(value);
  if(!Number.isSafeInteger(size) || size < footerBytes || size > 0x7fffffff) {
    throw new Error("maxPackSize must be between 16 bytes and 2147483647 bytes");
  }
  return size;
}

/** Little-endian uint32 fields shared by the pack and embedded launch formats. */
export function words(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4);
  for(let i = 0; i < values.length; i++) bytes.writeUInt32LE(values[i]!, i * 4);
  return bytes;
}

/** Write into a fresh staging directory. Keep at most one asset and the indices in memory. */
export function writePacks(
  root: string,
  directory: string,
  options: PackOptions = {},
  previous: ReadonlyMap<string, string> = new Map()
) {
  const limit = packLimit(options.maxPackSize);
  const groups = Object.entries(options.packs ?? {});
  for(const [name, patterns] of groups) {
    if(!/^[a-z0-9_-]{1,64}$/.test(name) || !Array.isArray(patterns) || patterns.some(p => typeof p !== "string" || !p)) {
      throw new Error("Invalid asset pack group: " + name);
    }
  }
  if(options.compression !== undefined && !["none", "deflate"].includes(options.compression)) {
    throw new Error("Unsupported asset compression");
  }
  const paths = new Map<string, string>();
  mkdirSync(directory, { recursive: true });
  if(existsSync(root)) {
    if(lstatSync(root).isSymbolicLink()) throw new Error("Asset root must not be a symbolic link");
    const rel = relative(realpathSync(root), realpathSync(directory));
    if(!rel || (!rel.startsWith(".." + sep) && rel !== ".." && !/^[A-Za-z]:/.test(rel))) {
      throw new Error("Build output cannot be inside the asset root");
    }
    for(const path of collectFiles(root).sort()) {
      const group = groups.find(([, patterns]) => patterns.some(pattern => posix.matchesGlob(path, pattern)));
      paths.set(path, group?.[0] ?? "game");
    }
  }

  const slots = new Map<string, Pack>();
  const layout: PackLayout = { version: 1, entries: [] };
  function slot(name: string) {
    const existing = slots.get(name);
    if(existing) return existing;
    if(slots.size >= 4096) throw new Error("Too many packs (maximum 4096)");
    const file = join(directory, name);
    writeFileSync(file, "", { flag: "wx" });
    const pack: Pack = { name, file, bytes: 0, indexBytes: 0, records: [] };
    slots.set(name, pack);
    return pack;
  }

  function add(path: string, group: string, preferred?: string) {
    const file = join(root, path);
    const stat = lstatSync(file);
    if(!stat.isFile() || stat.size > maxAsset) throw new Error("Expected a regular asset up to 256 MiB: " + path);
    const raw = readFileSync(file);
    const compressed = options.compression === "deflate" ? deflateSync(raw) : raw;
    const data = compressed.length < raw.length ? compressed : raw;
    const key = Buffer.from(path);
    const indexBytes = 24 + key.length;
    const size = data.length + indexBytes + footerBytes;
    function fits(pack: Pack) {
      return pack.indexBytes + indexBytes <= maxIndex &&
        (!pack.records.length || pack.bytes + pack.indexBytes + size <= limit);
    }

    let pack: Pack | undefined;
    if(preferred) {
      pack = slot(preferred);
      if(!fits(pack)) return;
    } else {
      for(let i = 0; !pack; i++) {
        const candidate = slot(group + "-" + String(i).padStart(3, "0") + ".pak");
        if(fits(candidate)) pack = candidate;
      }
    }
    // A single asset larger than the target owns a dedicated pack.
    const record = words(pack.bytes, data.length, raw.length, crc32(raw), data === raw ? 0 : 1, key.length);
    appendFileSync(pack.file, data);
    pack.records.push(Buffer.concat([record, key]));
    pack.bytes += data.length;
    pack.indexBytes += indexBytes;
    paths.delete(path);
  }

  // Reserve survivors first. Refill free space only after every preferred placement.
  for(const [path, name] of previous) {
    const group = paths.get(path);
    if(group && /^[a-z0-9_-]+-[0-9]{3,4}\.pak$/.test(name) && name.slice(0, name.lastIndexOf("-")) === group) add(path, group, name);
  }
  for(const [path, group] of paths) add(path, group);
  if(!slots.size) slot("game-000.pak");

  const packs = [];
  for(const name of [...slots.keys()].sort()) {
    const pack = slots.get(name)!;
    const index = Buffer.concat(pack.records);
    const checksum = crc32(index);
    appendFileSync(pack.file, index);
    appendFileSync(pack.file, Buffer.concat([Buffer.from("PAK1"), words(pack.records.length, index.length, checksum)]));
    for(const record of pack.records) layout.entries.push([record.toString("utf8", 24), name]);
    packs.push({ name, checksum });
  }
  return { packs, layout };
}
