import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyRootLicenseIfPresent } from "./pack-linux.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "partsandpatterns-pack-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while(tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("scripts/pack-linux", () => {
  it("stages root LICENSE when present and omits it cleanly when absent", () => {
    const dir = createTempDir();
    const missingStage = join(dir, "stage-missing");
    const presentStage = join(dir, "stage-present");
    mkdirSync(missingStage, { recursive: true });
    mkdirSync(presentStage, { recursive: true });

    expect(copyRootLicenseIfPresent(join(dir, "LICENSE"), missingStage)).toBe(false);
    expect(existsSync(join(missingStage, "LICENSE"))).toBe(false);

    const fixtureLicense = join(dir, "LICENSE");
    writeFileSync(fixtureLicense, "TEMPORARY TEST LICENSE FIXTURE\n", "utf8");
    expect(copyRootLicenseIfPresent(fixtureLicense, presentStage)).toBe(true);
    expect(readFileSync(join(presentStage, "LICENSE"), "utf8")).toBe("TEMPORARY TEST LICENSE FIXTURE\n");
  });
});
