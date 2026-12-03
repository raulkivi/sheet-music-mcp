import { describe, expect, it } from "vitest";
import { PDF_MISSING_HINT, pageLabel, readPageSources } from "./pageSources.ts";

describe("page sources", () => {
  it("reads one entry per page and ignores malformed data", () => {
    expect(readPageSources({ page_sources: [{ file: "handout.pdf", page: 1 }, { file: "b.png", page: 1 }] })).toEqual([
      { file: "handout.pdf", page: 1 },
      { file: "b.png", page: 1 },
    ]);
    expect(readPageSources({})).toBeUndefined();
    expect(readPageSources({ page_sources: "handout.pdf" })).toBeUndefined();
    expect(readPageSources({ page_sources: [{ file: "a.pdf", page: 0 }] })).toBeUndefined();
    expect(readPageSources({ page_sources: [{ file: 3, page: 1 }] })).toBeUndefined();
    expect(readPageSources({ page_sources: [] })).toBeUndefined();
  });

  it("names the page being read from the number of pages done, clamped to the last page", () => {
    const sources = [{ file: "handout.pdf", page: 1 }, { file: "handout.pdf", page: 2 }, { file: "handout.pdf", page: 3 }];
    expect(pageLabel(sources, 0)).toBe("Page 1 of handout.pdf");
    expect(pageLabel(sources, 2)).toBe("Page 3 of handout.pdf");
    expect(pageLabel(sources, 9)).toBe("Page 3 of handout.pdf");
    expect(pageLabel(sources, -1)).toBe("Page 1 of handout.pdf");
    expect(pageLabel([], 0)).toBeUndefined();
  });

  it("states the missing extra with its install command", () => {
    expect(PDF_MISSING_HINT).toContain("omr-mcp `pdf` extra");
    expect(PDF_MISSING_HINT).toContain("uv sync --extra pdf");
  });
});
