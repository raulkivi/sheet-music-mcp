import { mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isStudioReference, type StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { ReferenceStore } from "./referenceStore.ts";

const SCORE_TYPE = "application/vnd.recordare.musicxml+xml";
const folders: string[] = [];

function runFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "reference-store-test-"));
  folders.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function addScore(store: ReferenceStore, text = "<score-partwise/>", extra: Partial<Parameters<ReferenceStore["add"]>[0]> = {}): StudioReference {
  return store.add({ kind: "score", mediaType: SCORE_TYPE, bytes: Buffer.from(text), provenance: { origin: "host" }, ...extra });
}

describe("ReferenceStore", () => {
  it("keeps content in its own folder inside the run folder, under names it chooses (mode 0700 and 0600)", () => {
    const run = runFolder();
    const store = ReferenceStore.create(run);
    expect(store.folder.startsWith(join(run, ""))).toBe(true);
    const reference = addScore(store, "<score-partwise/>", { label: "Ave verum" });
    expect(readdirSync(store.folder)).toEqual([reference.id]);
    if (process.platform !== "win32") {
      expect(statSync(store.folder).mode & 0o777).toBe(0o700);
      expect(statSync(join(store.folder, reference.id)).mode & 0o777).toBe(0o600);
    }
    expect(store.content(reference).toString("utf8")).toBe("<score-partwise/>");
  });

  it("remembers a server's artifact id for that server only, and never puts it in the reference", () => {
    const store = ReferenceStore.create(runFolder());
    const audio = store.add({
      kind: "audio",
      mediaType: "audio/wav",
      bytes: Buffer.from("RIFF"),
      provenance: { origin: "synth-mcp", tool: "synthesize" },
      artifact: { server: "synth-mcp", id: "server-audio-9" },
    });
    expect(JSON.stringify(audio)).not.toContain("server-audio-9");
    expect(store.artifactReference(audio.id, "synth-mcp")).toEqual({ reference: audio, artifact: { server: "synth-mcp", id: "server-audio-9" } });
    expect(store.artifactReference(audio.id, "render-mcp")).toBeUndefined();
    expect(store.artifactReference("server-audio-9", "synth-mcp")).toBeUndefined();
    expect(store.artifactReference(addScore(store).id, "synth-mcp")).toBeUndefined();
  });

  it("hands out opaque, unguessable ids that are never paths", () => {
    const store = ReferenceStore.create(runFolder());
    const first = addScore(store, "<a/>", { label: "Ave verum" });
    const second = addScore(store, "<b/>");
    for (const reference of [first, second]) {
      expect(isStudioReference(reference), JSON.stringify(reference)).toBe(true);
      expect(reference.id).toMatch(/^ref-[0-9a-f]{32}$/);
      expect(reference.lineage).toBe(reference.id);
      expect(reference.version).toBe(1);
    }
    expect(first.id).not.toBe(second.id);
    expect(first).toMatchObject({ kind: "score", mediaType: SCORE_TYPE, provenance: { origin: "host" }, label: "Ave verum" });
  });

  it("refuses a label that would read as a path", () => {
    const store = ReferenceStore.create(runFolder());
    for (const label of ["../../etc/passwd", "a\\b", "file:x", ".."]) {
      expect(() => addScore(store, "<a/>", { label }), label).toThrow();
    }
    expect(readdirSync(store.folder)).toEqual([]);
  });

  it("finds only the exact reference it issued", () => {
    const store = ReferenceStore.create(runFolder());
    const reference = addScore(store);
    expect(store.find(reference)).toEqual(reference);
    expect(store.find({ ...reference })).toEqual(reference);
    for (const forged of [
      { ...reference, version: 2 },
      { ...reference, lineage: "ref-other" },
      { ...reference, kind: "pdf", mediaType: "application/pdf" },
      { ...reference, id: "ref-00000000000000000000000000000000" },
      { ...reference, id: "__proto__" },
      { id: reference.id },
      reference.id,
      null,
      undefined,
    ]) {
      expect(store.find(forged), JSON.stringify(forged)).toBeUndefined();
    }
  });

  it("continues a lineage at its next version and knows which versions are stale", () => {
    const store = ReferenceStore.create(runFolder());
    const first = addScore(store, "<v1/>", { label: "Ave" });
    const second = addScore(store, "<v2/>", { continues: first, provenance: { origin: "musicxml-abc-mcp", tool: "apply_abc_edit", parent: first.id } });
    expect(second).toMatchObject({ lineage: first.lineage, version: 2, label: "Ave" });
    expect(second.id).not.toBe(first.id);
    expect(store.isStale(first)).toBe(true);
    expect(store.isStale(second)).toBe(false);
    // Older versions stay readable.
    expect(store.content(first).toString()).toBe("<v1/>");
    // A product of another kind starts its own lineage.
    const pdf = store.add({ kind: "pdf", mediaType: "application/pdf", bytes: Buffer.from("%PDF-"), continues: second, provenance: { origin: "render-mcp", tool: "get_pdf", parent: second.id } });
    expect(pdf).toMatchObject({ lineage: pdf.id, version: 1, provenance: { parent: second.id } });
    expect(store.isStale(second)).toBe(false);
  });

  it("never writes through a file or link that is already there", () => {
    const store = ReferenceStore.create(runFolder(), () => "ref-0123456789abcdef0123456789abcdef");
    const outside = join(runFolder(), "outside.txt");
    writeFileSync(outside, "keep");
    symlinkSync(outside, join(store.folder, "ref-0123456789abcdef0123456789abcdef"));
    expect(() => addScore(store, "<x/>")).toThrow();
    expect(store.find({ id: "ref-0123456789abcdef0123456789abcdef" })).toBeUndefined();
  });

  it("refuses to open an existing folder it did not create", () => {
    const run = runFolder();
    ReferenceStore.create(run);
    expect(() => ReferenceStore.create(run)).toThrow();
  });

  it("knows the size of each reference it issued, and of none it did not", () => {
    const store = ReferenceStore.create(runFolder());
    const reference = store.add({ kind: "score", mediaType: SCORE_TYPE, bytes: Buffer.from("<score-partwise/>"), provenance: { origin: "host" } });
    expect(store.size(reference)).toBe(17);
    expect(store.size({ ...reference, id: "ref-forged" })).toBe(0);
  });

  it("holds at most its total size for the run and says when there is no room", () => {
    const store = ReferenceStore.create(runFolder(), undefined, 10);
    expect(store.hasRoomFor(10)).toBe(true);
    addScore(store, "123456");
    expect(store.hasRoomFor(4)).toBe(true);
    expect(store.hasRoomFor(5)).toBe(false);
    expect(() => addScore(store, "12345")).toThrow(/full/);
    expect(readdirSync(store.folder)).toHaveLength(1);
    addScore(store, "1234");
    expect(store.hasRoomFor(1)).toBe(false);
  });
});
