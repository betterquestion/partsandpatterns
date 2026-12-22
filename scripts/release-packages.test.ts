import { describe, expect, it } from "bun:test";
import {
  acceptedCore,
  ADDONS,
  archiveName,
  archiveUrl,
  getPackage,
  nextVersion,
  parseTag,
  readManifest,
  releasedVersions,
  tagFor
} from "./release-packages.ts";

describe("release packages", () => {
  it("round-trips tags", () => {
    expect(tagFor("core", "1.2.3")).toBe("v1.2.3");
    expect(tagFor("physics-2d", "1.2.3-alpha.1")).toBe("physics-2d@1.2.3-alpha.1");
    expect(parseTag("v1.2.3")).toEqual({ id: "core", version: "1.2.3" });
    expect(parseTag("physics-2d@1.2.3-alpha.1")).toEqual({ id: "physics-2d", version: "1.2.3-alpha.1" });
  });

  it("rejects tags of anything else", () => {
    for(const tag of ["1.2.3", "v1.2", "v01.2.3", "vnext", "core@1.2.3", "physics@1.2.3", "toString@1.2.3", "upscaling@", "upscaling@1.2.3;ls"]) {
      expect(parseTag(tag)).toBeNull();
    }
  });

  it("bumps releases", () => {
    expect(nextVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(nextVersion("1.2.3", "minor")).toBe("1.3.0");
    expect(nextVersion("1.2.3", "major")).toBe("2.0.0");
  });

  it("finishes a prerelease that already leads to the requested kind of release", () => {
    expect(nextVersion("0.1.0-alpha.9", "patch")).toBe("0.1.0");
    expect(nextVersion("0.1.0-alpha.9", "minor")).toBe("0.1.0");
    expect(nextVersion("0.1.0-alpha.9", "major")).toBe("1.0.0");
    expect(nextVersion("0.1.1-alpha.1", "minor")).toBe("0.2.0");
    expect(nextVersion("1.0.0-beta.2", "major")).toBe("1.0.0");
  });

  it("accepts only newer exact versions", () => {
    expect(nextVersion("0.1.0-alpha.9", "0.1.0-alpha.10")).toBe("0.1.0-alpha.10");
    expect(() => nextVersion("0.1.0-alpha.10", "0.1.0-alpha.9")).toThrow("not newer");
    expect(() => nextVersion("0.1.0", "0.1.0")).toThrow("not newer");
    expect(() => nextVersion("0.1.0", "alpha")).toThrow("not patch, minor, major or a version");
  });

  it("orders the released versions of one package", () => {
    const tags = ["v0.1.0-alpha.9", "v0.1.0-alpha.10", "upscaling@0.1.0-alpha.11", "v0.1.0", "vnext"];
    expect(releasedVersions("core", tags)).toEqual(["0.1.0", "0.1.0-alpha.10", "0.1.0-alpha.9"]);
    expect(releasedVersions("physics-2d", tags)).toEqual([]);
  });

  it("names the platform only for native packages", () => {
    expect(archiveName("upscaling", "1.0.0")).toBe("partsandpatterns-upscaling-1.0.0.tgz");
    expect(archiveUrl("core", "1.0.0")).toEndWith("/releases/download/v1.0.0/partsandpatterns-1.0.0-linux-x64.tgz");
  });

  it("matches the manifests in the repository", () => {
    for(const id of ADDONS) {
      const manifest = readManifest(id);
      expect(manifest.name).toBe(getPackage(id).name);
      expect(acceptedCore(manifest)).toStartWith("^");
    }
  });
});
