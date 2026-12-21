import { describe, expect, it, vi } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { keepAll, type KeepsScores } from "./keepScores.ts";

const reference = (id: string): StudioReference => ({
  id: `ref-${id}`,
  kind: "score",
  lineage: `ref-${id}`,
  version: 1,
  mediaType: "application/vnd.recordare.musicxml+xml",
  provenance: { origin: "host" },
});
const REFERENCES = [reference("a"), reference("b")];
const CONTENTS = [new Uint8Array([1]), new Uint8Array([2])];
const NOW = new Date("2026-12-21T10:00:00.000Z");

function library(overrides: Partial<KeepsScores> = {}): KeepsScores & { added: string[] } {
  const added: string[] = [];
  return {
    added,
    add: vi.fn((kept: StudioReference) => void added.push(kept.id)),
    remove: vi.fn(() => []),
    ...overrides,
  };
}

describe("keepAll", () => {
  it("keeps every score", () => {
    const forget = vi.fn();
    expect(keepAll(library(), REFERENCES, CONTENTS, NOW, forget)).toBe("kept");
    expect(forget).not.toHaveBeenCalled();
  });

  it("removes the scores already kept and forgets every reference when one cannot be kept", () => {
    const forget = vi.fn();
    const failing = library({
      add: vi.fn((kept: StudioReference) => {
        if (kept.id === "ref-b") throw new Error("disk");
      }),
    });
    expect(keepAll(failing, REFERENCES, CONTENTS, NOW, forget)).toBe("failed");
    expect(failing.remove).toHaveBeenCalledWith("ref-a");
    expect(forget.mock.calls).toEqual([["ref-a"], ["ref-b"]]);
  });

  it("answers full for a library that is full", () => {
    const full = library({
      add: vi.fn(() => {
        throw Object.assign(new Error("full"), { name: "LibraryFull" });
      }),
    });
    expect(keepAll(full, REFERENCES, CONTENTS, NOW, vi.fn())).toBe("full");
  });

  it("still forgets every reference and answers the original failure when the rollback's remove throws", () => {
    const forget = vi.fn();
    const failing = library({
      add: vi.fn((kept: StudioReference) => {
        if (kept.id === "ref-b") throw new Error("disk");
      }),
      remove: vi.fn(() => {
        throw new Error("index rewrite failed");
      }),
    });
    expect(keepAll(failing, REFERENCES, CONTENTS, NOW, forget)).toBe("failed");
    expect(forget.mock.calls).toEqual([["ref-a"], ["ref-b"]]);
  });
});
