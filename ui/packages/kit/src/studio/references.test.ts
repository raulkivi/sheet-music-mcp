import { describe, expect, it } from "vitest";
import { deliveryName, isStudioReference, leaksLocalPath, type StudioReference } from "./references.ts";

const score: StudioReference = {
  id: "ref-1",
  kind: "score",
  lineage: "ref-1",
  version: 1,
  mediaType: "application/vnd.recordare.musicxml+xml",
  provenance: { origin: "host" },
  label: "Ave verum",
};

describe("local path detection", () => {
  it.each([
    "/home/singer/scores/ave-verum.musicxml",
    "/secret",
    "/score.musicxml",
    "path:/secret",
    "/tmp/synth/out.wav",
    "open /secret now",
    "~/scores/a.musicxml",
    "file:///home/singer/a.pdf",
    "C:\\Users\\singer\\a.musicxml",
    "c:/scores/a.musicxml",
    "\\\\choir-share\\scores\\a.musicxml",
  ])("flags %s", (value) => {
    expect(leaksLocalPath(value)).toBe(true);
  });

  it.each([
    '<?xml version="1.0"?><score-partwise version="4.0"/>',
    "X:1\nT:Ave verum\nK:D\n|: d2 f2 :|",
    "17-24",
    "https://example.org/score.musicxml",
    "ref-3",
  ])("allows inline data %#", (value) => {
    expect(leaksLocalPath(value)).toBe(false);
  });

  it("only exempts base64 when the data shape explicitly says it is content", () => {
    const jpeg = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBA==";
    expect(leaksLocalPath(jpeg)).toBe(true);
    expect(leaksLocalPath({ encoding: "base64", base64: jpeg })).toBe(false);
    expect(leaksLocalPath({ images: [jpeg] })).toBe(false);
    expect(leaksLocalPath({ image: jpeg })).toBe(false);
    expect(leaksLocalPath({ image: "/home/singer/page-1.jpg" })).toBe(true);
    expect(leaksLocalPath({ images: ["data:image/png;base64,/w=="] })).toBe(false);
    expect(leaksLocalPath({ image: "/secret" })).toBe(true);
  });

  it("searches nested arrays and objects", () => {
    expect(leaksLocalPath({ parts: ["S", "A"], meta: { tempo: 72 } })).toBe(false);
    expect(leaksLocalPath({ result: { files: ["ok", "/var/tmp/diff.musicxml"] } })).toBe(true);
  });
});

describe("Studio references", () => {
  it("accepts a well-formed opaque reference", () => {
    expect(isStudioReference(score)).toBe(true);
  });

  it.each([
    ["a path id", { ...score, id: "/home/singer/a.musicxml" }],
    ["a path-like base64 id", { ...score, id: "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAw==" }],
    ["an unknown kind", { ...score, kind: "video" }],
    ["a path label", { ...score, label: "/home/singer/a.musicxml" }],
    ["path provenance", { ...score, provenance: { origin: "/home/singer/source" } }],
    ["a version below one", { ...score, version: 0 }],
    ["a missing lineage", { ...score, lineage: "" }],
    ["no provenance", { ...score, provenance: undefined }],
    ["a relative parent id", { ...score, id: "../ref-1" }],
    ["a slash id", { ...score, id: "scores/ref-1" }],
    ["a backslash id", { ...score, id: "scores\\ref-1" }],
    ["a relative lineage", { ...score, lineage: "../ref-1" }],
    ["a slash lineage", { ...score, lineage: "scores/ref-1" }],
    ["a backslash lineage", { ...score, lineage: "scores\\ref-1" }],
    ["path origin provenance", { ...score, provenance: { origin: "imports/host" } }],
    ["relative tool provenance", { ...score, provenance: { origin: "host", tool: "../get_score" } }],
    ["path parent provenance", { ...score, provenance: { origin: "host", parent: "scores\\ref-1" } }],
    ["a relative label", { ...score, label: "../Ave verum.musicxml" }],
    ["a slash label", { ...score, label: "scores/Ave verum.musicxml" }],
    ["a backslash label", { ...score, label: "scores\\Ave verum.musicxml" }],
  ])("rejects %s", (_label, value) => {
    expect(isStudioReference(value)).toBe(false);
  });

  it.each([
    "ref-1",
    "lineage:ave-verum:v7",
    "version_2026.11.30",
    "opaque-3f2a9b",
  ])("preserves the safe opaque token %s", (token) => {
    expect(isStudioReference({
      ...score,
      id: token,
      lineage: token,
      provenance: { origin: token, tool: token, parent: token },
    })).toBe(true);
  });

  it("names a delivered file from its label, version and kind, never from a path", () => {
    expect(deliveryName(score)).toBe("Ave verum v1.musicxml");
    expect(deliveryName({ ...score, kind: "audio", mediaType: "audio/wav", version: 3, label: undefined })).toBe("audio v3.wav");
    expect(deliveryName(score, "../../etc/passwd")).toBe("passwd.musicxml");
  });

  it("uses the actual source-image media type for imported formats", () => {
    const png = { ...score, kind: "source-image", mediaType: "image/png", label: "Scan" } as StudioReference;
    const jpeg = { ...png, mediaType: "image/jpeg", label: undefined } as StudioReference;
    expect(deliveryName(png)).toBe("Scan v1.png");
    expect(deliveryName(jpeg)).toBe("source-image v1.jpg");
  });
});
