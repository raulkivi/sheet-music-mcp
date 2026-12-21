import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { LIBRARY_INDEX, LibraryFull, MAX_INDEX_BYTES, ScoreLibrary } from "./library.ts";
import { LIBRARY_LOCK } from "./libraryLock.ts";

const SCORE = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/></score-partwise>';
const MAX_ITEM = 1024 * 1024;
const POSIX = typeof process.getuid === "function";
const CREATED = new Date("2026-12-21T10:00:00.000Z");

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(): string {
  const folder = mkdtempSync(join(tmpdir(), "studio-library-test-"));
  folders.push(folder);
  return folder;
}

function hex(seed: number): string {
  return seed.toString(16).padStart(32, "0");
}

function score(id: number, lineage = id, version = 1, label = "Ave verum"): StudioReference {
  return {
    id: `ref-${hex(id)}`,
    kind: "score",
    lineage: `ref-${hex(lineage)}`,
    version,
    mediaType: "application/vnd.recordare.musicxml+xml",
    provenance: { origin: "host" },
    label,
  };
}

function open(folder: string, options: Partial<Parameters<typeof ScoreLibrary.open>[1]> = {}) {
  return ScoreLibrary.open(folder, { maxItemBytes: MAX_ITEM, ...options });
}

function opened(folder: string, options: Partial<Parameters<typeof ScoreLibrary.open>[1]> = {}): ScoreLibrary {
  const { library, notes } = open(folder, options);
  if (library === undefined) throw new Error(notes.join(" "));
  return library;
}

/** Opens the library and closes it again, as a run that stopped: what it found and noted. */
function glance(folder: string, options: Partial<Parameters<typeof ScoreLibrary.open>[1]> = {}) {
  const result = open(folder, options);
  result.library?.close();
  return { opened: result.library !== undefined, records: result.library?.records(), notes: result.notes };
}

function index(folder: string): { entries: Array<Record<string, unknown>> } {
  return JSON.parse(readFileSync(join(folder, LIBRARY_INDEX), "utf8"));
}

function writeIndex(folder: string, entries: unknown[]): void {
  writeFileSync(join(folder, LIBRARY_INDEX), JSON.stringify({ format: "sheet-music-studio-library", version: 1, entries }), { mode: 0o600 });
}

describe("ScoreLibrary", () => {
  it("creates its folder privately, keeps a score in a private file and finds it again when opened anew", () => {
    const folder = join(temporary(), "data", "sheet-music-studio", "library");
    const library = opened(folder);
    const kept = library.add(score(1), Buffer.from(SCORE), CREATED);
    if (POSIX) {
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      expect(statSync(join(folder, kept.file)).mode & 0o777).toBe(0o600);
      expect(statSync(join(folder, LIBRARY_INDEX)).mode & 0o777).toBe(0o600);
    }
    expect(kept.file).toMatch(/^[0-9a-f]{32}\.musicxml$/);
    expect(kept.file).not.toContain("Ave");
    library.close();

    const again = opened(folder);
    expect(again.records()).toEqual([{ reference: score(1), file: kept.file, size: SCORE.length, created: CREATED.toISOString() }]);
    expect(again.read(score(1).id)?.toString("utf8")).toBe(SCORE);
    // No temporary index file is left behind; the lock is the open library's.
    expect(readdirSync(folder).sort()).toEqual([kept.file, LIBRARY_INDEX, LIBRARY_LOCK].sort());
  });

  it.skipIf(!POSIX)("refuses a folder that is a link, belongs to another user or others can write to", () => {
    const parent = temporary();
    const real = join(parent, "real");
    mkdirSync(real, { mode: 0o700 });
    const link = join(parent, "link");
    symlinkSync(real, link);
    expect(open(link).library).toBeUndefined();
    expect(open(link).notes.join(" ")).toMatch(/link/);

    expect(open(real, { uid: process.getuid!() + 1 }).library).toBeUndefined();

    const shared = join(parent, "shared");
    mkdirSync(shared, { mode: 0o700 });
    chmodSync(shared, 0o770);
    expect(open(shared).library).toBeUndefined();
    chmodSync(shared, 0o707);
    expect(open(shared).library).toBeUndefined();
    // No note names the folder.
    for (const folder of [link, real, shared]) for (const note of open(folder).notes) expect(note).not.toContain(parent);
  });

  it("checks every index entry: unknown keys dropped, bad ids, missing, resized, linked or non-score files left out", () => {
    const folder = temporary();
    const library = opened(folder);
    const kept = [1, 2, 3, 4, 5].map((id) => library.add(score(id), Buffer.from(SCORE), CREATED));
    const entries = index(folder).entries;
    // 1: extra keys, dropped. 2: an id not in the host's format. 3: its file is gone.
    // 4: its file changed size. 5: its file is a link to a score elsewhere. 6: not a score. 7: a path as file.
    const outside = join(temporary(), "outside.musicxml");
    writeFileSync(outside, SCORE);
    rmSync(join(folder, kept[2]!.file));
    writeFileSync(join(folder, kept[3]!.file), `${SCORE} `);
    rmSync(join(folder, kept[4]!.file));
    symlinkSync(outside, join(folder, kept[4]!.file));
    const notScore = `${hex(66)}.musicxml`;
    writeFileSync(join(folder, notScore), "<html>".padEnd(SCORE.length, " "));
    writeIndex(folder, [
      { ...entries[0], path: "/etc/passwd", evil: true },
      { ...entries[1], id: "../../etc" },
      entries[2],
      entries[3],
      entries[4],
      { ...entries[0], id: `ref-${hex(6)}`, file: notScore },
      { ...entries[0], id: `ref-${hex(7)}`, file: "../outside.musicxml" },
      "not an entry",
    ]);
    library.close();
    const { library: again, notes } = open(folder);
    expect(again!.records().map((record) => record.reference.id)).toEqual([score(1).id]);
    expect(again!.records()[0]).not.toHaveProperty("path");
    expect(again!.records()[0]!.reference).toEqual(score(1));
    expect(notes.join(" ")).toMatch(/left out 7 entries/);
  });

  it("ignores a corrupt, linked or oversized index with a note, and never throws", () => {
    const folder = temporary();
    writeFileSync(join(folder, LIBRARY_INDEX), "{ not json");
    const corrupt = glance(folder);
    expect(corrupt.records).toEqual([]);
    expect(corrupt.notes.join(" ")).toMatch(/could not be read/);

    writeFileSync(join(folder, LIBRARY_INDEX), JSON.stringify({ format: "other", entries: [] }));
    expect(glance(folder).notes.join(" ")).toMatch(/unknown form/);

    writeFileSync(join(folder, LIBRARY_INDEX), Buffer.alloc(MAX_INDEX_BYTES + 1, 0x20));
    const large = glance(folder);
    expect(large.records).toEqual([]);
    expect(large.notes.join(" ")).toMatch(/too large/);

    rmSync(join(folder, LIBRARY_INDEX));
    const elsewhere = join(temporary(), "index.json");
    writeFileSync(elsewhere, JSON.stringify({ format: "sheet-music-studio-library", version: 1, entries: [] }));
    symlinkSync(elsewhere, join(folder, LIBRARY_INDEX));
    expect(glance(folder).notes.join(" ")).toMatch(/not a plain file/);
  });

  it("never writes through a file or link that is already at the chosen name", () => {
    const folder = temporary();
    const target = join(temporary(), "victim.txt");
    writeFileSync(target, "keep me");
    const name = `${hex(9)}.musicxml`;
    const library = opened(folder, { newFileName: () => name });
    symlinkSync(target, join(folder, name));
    expect(() => library.add(score(1), Buffer.from(SCORE), CREATED)).toThrow();
    expect(readFileSync(target, "utf8")).toBe("keep me");
    expect(library.records()).toEqual([]);
    expect(existsSync(join(folder, LIBRARY_INDEX))).toBe(false);
  });

  describe("leftovers of a host that stopped between its writes", () => {
    const stray = () => `${hex(77)}.musicxml`;
    const tmp = () => `.index-${hex(78)}.tmp`;

    it("removes a stray index temporary and an unindexed score file when it opens, and keeps indexed files", () => {
      const folder = temporary();
      const first = opened(folder);
      const kept = first.add(score(1), Buffer.from(SCORE), CREATED);
      writeFileSync(join(folder, stray()), SCORE);
      writeFileSync(join(folder, tmp()), "{}");
      first.close();
      const again = opened(folder);
      expect(readdirSync(folder).sort()).toEqual([kept.file, LIBRARY_INDEX, LIBRARY_LOCK].sort());
      expect(again.read(score(1).id)?.toString()).toBe(SCORE);
    });

    it("leaves links, folders and files with other names alone", () => {
      const folder = temporary();
      opened(folder).close();
      const outside = join(temporary(), "victim.txt");
      writeFileSync(outside, "keep me");
      symlinkSync(outside, join(folder, stray()));
      symlinkSync(outside, join(folder, tmp()));
      mkdirSync(join(folder, `${hex(79)}.musicxml`));
      mkdirSync(join(folder, `.index-${hex(80)}.tmp`));
      const others = ["notes.txt", `${hex(81)}.MUSICXML`, `${hex(82)}.musicxml.bak`, `.index-${hex(83)}.tmp.old`, "short.musicxml"];
      for (const name of others) writeFileSync(join(folder, name), "mine");
      opened(folder).close();
      expect(readFileSync(outside, "utf8")).toBe("keep me");
      expect(lstatSync(join(folder, stray())).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(folder, tmp())).isSymbolicLink()).toBe(true);
      for (const name of [`${hex(79)}.musicxml`, `.index-${hex(80)}.tmp`, ...others]) expect(existsSync(join(folder, name)), name).toBe(true);
    });

    it("removes no score file when the index cannot be trusted, but still removes temporaries", () => {
      const folder = temporary();
      writeFileSync(join(folder, LIBRARY_INDEX), "{ not json", { mode: 0o600 });
      writeFileSync(join(folder, stray()), SCORE);
      writeFileSync(join(folder, tmp()), "{}");
      expect(open(folder).library).toBeDefined();
      expect(existsSync(join(folder, stray()))).toBe(true);
      expect(existsSync(join(folder, tmp()))).toBe(false);
    });

    it("keeps a file that an entry of the index names even when that entry was left out", () => {
      const folder = temporary();
      const first = opened(folder);
      const kept = first.add(score(1), Buffer.from(SCORE), CREATED);
      const entries = index(folder).entries;
      entries[0]!.label = "bad\u0001label";
      writeIndex(folder, entries);
      first.close();
      expect(glance(folder).records).toEqual([]);
      expect(existsSync(join(folder, kept.file))).toBe(true);
    });
  });

  it("enforces the total cap and the per-score cap before writing anything", () => {
    const folder = temporary();
    const library = opened(folder, { maxTotalBytes: SCORE.length * 2, maxItemBytes: SCORE.length + 10 });
    library.add(score(1), Buffer.from(SCORE), CREATED);
    library.add(score(2), Buffer.from(SCORE), CREATED);
    expect(library.hasRoomFor(1)).toBe(false);
    expect(() => library.add(score(3), Buffer.from(SCORE), CREATED)).toThrow(LibraryFull);
    // Two scores, the index and the lock.
    expect(readdirSync(folder)).toHaveLength(4);

    const roomy = opened(temporary(), { maxItemBytes: SCORE.length - 1 });
    expect(roomy.hasRoomFor(SCORE.length)).toBe(false);
    expect(() => roomy.add(score(4), Buffer.from(SCORE), CREATED)).toThrow(LibraryFull);
  });

  it("removes one version and keeps the others, or the whole lineage when asked", () => {
    const folder = temporary();
    const library = opened(folder);
    const first = library.add(score(1, 1, 1), Buffer.from(SCORE), CREATED);
    const second = library.add(score(2, 1, 2), Buffer.from(SCORE), CREATED);
    library.add(score(3, 3, 1), Buffer.from(SCORE), CREATED);
    expect(library.remove(score(2).id)).toEqual([score(2).id]);
    expect(existsSync(join(folder, second.file))).toBe(false);
    expect(existsSync(join(folder, first.file))).toBe(true);
    expect(index(folder).entries.map((entry) => entry.id)).toEqual([score(1).id, score(3).id]);

    library.add(score(4, 1, 2), Buffer.from(SCORE), CREATED);
    expect(library.remove(score(4).id, true).sort()).toEqual([score(1).id, score(4).id].sort());
    expect(index(folder).entries.map((entry) => entry.id)).toEqual([score(3).id]);
    expect(library.remove("ref-unknown")).toEqual([]);
  });

  it("reads a kept score only while it is the same regular file", () => {
    const folder = temporary();
    const library = opened(folder);
    const kept = library.add(score(1), Buffer.from(SCORE), CREATED);
    const outside = join(temporary(), "other.musicxml");
    writeFileSync(outside, SCORE);
    rmSync(join(folder, kept.file));
    symlinkSync(outside, join(folder, kept.file));
    expect(lstatSync(join(folder, kept.file)).isSymbolicLink()).toBe(true);
    expect(library.read(score(1).id)).toBeUndefined();
  });

  describe("one host at a time", () => {
    it("takes the lock when it opens; a second open over the folder is told it is in use and writes nothing", () => {
      const folder = temporary();
      const first = opened(folder);
      first.add(score(1), Buffer.from(SCORE), CREATED);
      expect(existsSync(join(folder, LIBRARY_LOCK))).toBe(true);
      // A score the first host wrote but has not indexed yet, and its index temporary.
      const stray = `${hex(77)}.musicxml`;
      writeFileSync(join(folder, stray), SCORE);
      writeFileSync(join(folder, `.index-${hex(78)}.tmp`), "{}");
      const before = readdirSync(folder).sort();
      const indexBefore = readFileSync(join(folder, LIBRARY_INDEX), "utf8");
      const lockBefore = readFileSync(join(folder, LIBRARY_LOCK), "utf8");

      const second = open(folder);
      expect(second).toEqual({ notes: [], unavailable: "in_use" });
      expect(readdirSync(folder).sort()).toEqual(before);
      expect(readFileSync(join(folder, LIBRARY_INDEX), "utf8")).toBe(indexBefore);
      expect(readFileSync(join(folder, LIBRARY_LOCK), "utf8")).toBe(lockBefore);
      // The first host still keeps scores.
      first.add(score(2), Buffer.from(SCORE), CREATED);
      expect(index(folder).entries.map((entry) => entry.id)).toEqual([score(1).id, score(2).id]);
    });

    it("releases the lock when closed, so a later open gets the library; a closed library keeps nothing", () => {
      const folder = temporary();
      const first = opened(folder);
      first.add(score(1), Buffer.from(SCORE), CREATED);
      first.close();
      first.close();
      expect(existsSync(join(folder, LIBRARY_LOCK))).toBe(false);
      expect(() => first.add(score(2), Buffer.from(SCORE), CREATED)).toThrow();
      expect(() => first.remove(score(1).id)).toThrow();
      const again = opened(folder);
      expect(again.records().map((record) => record.reference.id)).toEqual([score(1).id]);
    });

    it("stops writing when another host has taken the lock behind its back", () => {
      const folder = temporary();
      const library = opened(folder);
      library.add(score(1), Buffer.from(SCORE), CREATED);
      // The lock file was removed by hand and another host took the folder.
      rmSync(join(folder, LIBRARY_LOCK));
      const other = opened(folder);
      const files = readdirSync(folder).sort();
      expect(() => library.add(score(2), Buffer.from(SCORE), CREATED)).toThrow();
      expect(() => library.remove(score(1).id)).toThrow();
      expect(readdirSync(folder).sort()).toEqual(files);
      library.close();
      expect(existsSync(join(folder, LIBRARY_LOCK))).toBe(true);
      other.close();
    });

    it("runs without a library when the lock path is a link or a folder, and leaves the link's target alone", () => {
      const folder = temporary();
      const target = join(temporary(), "victim.txt");
      writeFileSync(target, "keep me");
      symlinkSync(target, join(folder, LIBRARY_LOCK));
      const stray = `${hex(77)}.musicxml`;
      writeFileSync(join(folder, stray), SCORE);
      const refused = open(folder);
      expect(refused.library).toBeUndefined();
      expect(refused.unavailable).toBe("lock_unusable");
      expect(refused.notes.join(" ")).toMatch(/lock.*not a plain file.*not kept/);
      for (const note of refused.notes) expect(note).not.toContain(folder);
      expect(readFileSync(target, "utf8")).toBe("keep me");
      expect(existsSync(join(folder, stray))).toBe(true);

      const other = temporary();
      mkdirSync(join(other, LIBRARY_LOCK));
      expect(open(other).unavailable).toBe("lock_unusable");
    });

    it.skipIf(!POSIX)("checks the folder before it touches the lock", () => {
      const parent = temporary();
      const shared = join(parent, "shared");
      mkdirSync(shared, { mode: 0o700 });
      chmodSync(shared, 0o777);
      expect(open(shared).library).toBeUndefined();
      expect(existsSync(join(shared, LIBRARY_LOCK))).toBe(false);
    });

    it("never lists, sweeps, counts or indexes the lock file", () => {
      const folder = temporary();
      const library = opened(folder);
      library.add(score(1), Buffer.from(SCORE), CREATED);
      expect(library.records()).toHaveLength(1);
      expect(library.usedBytes()).toBe(SCORE.length);
      expect(index(folder).entries.map((entry) => entry.file)).not.toContain(LIBRARY_LOCK);
      library.close();
      // A stale lock left by a crash is replaced, not swept, and does not upset the index.
      writeFileSync(join(folder, LIBRARY_LOCK), JSON.stringify({ format: "sheet-music-studio-library-lock", version: 1, pid: 2 ** 22 + 12_345, instance: hex(5), started: CREATED.toISOString() }), { mode: 0o600 });
      const again = open(folder, { lock: { isRunning: () => false } });
      expect(again.notes).toEqual([]);
      expect(again.library?.records()).toHaveLength(1);
      expect(again.library?.usedBytes()).toBe(SCORE.length);
      expect(existsSync(join(folder, LIBRARY_LOCK))).toBe(true);
      again.library?.close();
    });
  });
});
