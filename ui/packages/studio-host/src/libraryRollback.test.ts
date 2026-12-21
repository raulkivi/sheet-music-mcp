// A failed rollback must not hide the error that made it necessary. Node's file functions cannot
// be made to fail on a real folder, so this file wraps two of them.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";

const failing = vi.hoisted(() => ({ rename: undefined as Error | undefined, unlink: undefined as Error | undefined }));

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    renameSync: (...args: Parameters<typeof real.renameSync>) => {
      if (failing.rename !== undefined) throw failing.rename;
      return real.renameSync(...args);
    },
    unlinkSync: (...args: Parameters<typeof real.unlinkSync>) => {
      if (failing.unlink !== undefined) throw failing.unlink;
      return real.unlinkSync(...args);
    },
  };
});

const { ScoreLibrary } = await import("./library.ts");

const SCORE = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/></score-partwise>';
const hex = (seed: number) => seed.toString(16).padStart(32, "0");
const reference: StudioReference = {
  id: `ref-${hex(1)}`,
  kind: "score",
  lineage: `ref-${hex(1)}`,
  version: 1,
  mediaType: "application/vnd.recordare.musicxml+xml",
  provenance: { origin: "host" },
  label: "Ave verum",
};

const folders: string[] = [];
afterEach(() => {
  failing.rename = undefined;
  failing.unlink = undefined;
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("ScoreLibrary.add when the index cannot be written", () => {
  it("reports the index error even when the rollback cannot remove the score file", () => {
    const folder = mkdtempSync(join(tmpdir(), "studio-library-test-"));
    folders.push(folder);
    const { library } = ScoreLibrary.open(folder, { maxItemBytes: 1024 * 1024 });
    failing.rename = new Error("index write failed");
    failing.unlink = new Error("cannot remove");
    expect(() => library!.add(reference, Buffer.from(SCORE), new Date())).toThrow("index write failed");
    expect(library!.records()).toEqual([]);
  });
});
