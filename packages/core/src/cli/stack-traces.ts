import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { dirname, relative, resolve } from "node:path";

/** Only read maps registered by the compiler, never filenames from game output. */
export class StackTraces {
  private readonly sections = new Map<string, Array<{ file: string, offset: number, map?: SourceMap }>>();

  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  register(bundle: string, file = bundle, offset = 0) {
    const sections = this.sections.get(bundle) ?? [];
    sections.unshift({ file, offset });
    this.sections.set(bundle, sections);
  }

  format(line: string) {
    const frame = /^(\s*at .*?\()(.+):(\d+):(\d+)(\)\r?)$/.exec(line);
    if(!frame) return line;
    const generated = Number(frame[3]) - 1;
    const section = this.sections.get(frame[2]!)?.find(s => generated >= s.offset);
    if(!section) return line;
    try {
      section.map ??= new SourceMap(JSON.parse(readFileSync(section.file + ".map", "utf8")));
      const row = generated - section.offset;
      const entry = section.map.findEntry(row, Number(frame[4]) - 1);
      if(!("originalSource" in entry) || !entry.originalSource || entry.generatedLine !== row) return line;
      const source = relative(this.root, resolve(dirname(section.file), entry.originalSource));
      return frame[1] + source + ":" + (entry.originalLine + 1) + ":" + (entry.originalColumn + 1) + frame[5];
    } catch {
      return line;
    }
  }
}
