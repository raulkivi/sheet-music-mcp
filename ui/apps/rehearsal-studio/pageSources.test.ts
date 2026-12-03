import { describe, expect, it } from "vitest";
import { PDF_MISSING_HINT, pageLabel, readPageSources, resolvePageSources } from "./pageSources.ts";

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

  describe("resolvePageSources", () => {
    const pages = (...files: string[]) => files.map((file, index) => ({ file, page: index + 1 }));
    const names = (value: { file: string }[]) => value.map((entry) => entry.file);

    it("names the only inline PDF", () => {
      const resolved = resolvePageSources(pages("inline PDF", "inline PDF"), [{ name: "handout.pdf", kind: "pdf" }]);
      expect(names(resolved)).toEqual(["handout.pdf", "handout.pdf"]);
      expect(resolved.map((entry) => entry.page)).toEqual([1, 2]);
    });

    it("maps inline PDF N to the N-th PDF in request order", () => {
      const imported = [
        { name: "a.pdf", kind: "pdf" as const },
        { name: "b.pdf", kind: "pdf" as const },
      ];
      expect(names(resolvePageSources(pages("inline PDF 1", "inline PDF 2", "inline PDF 2"), imported))).toEqual([
        "a.pdf",
        "b.pdf",
        "b.pdf",
      ]);
    });

    it("counts PDFs only and maps inline images by position in a mixed list", () => {
      const imported = [
        { name: "one.png", kind: "image" as const },
        { name: "a.pdf", kind: "pdf" as const },
        { name: "two.png", kind: "image" as const },
        { name: "b.pdf", kind: "pdf" as const },
      ];
      expect(
        names(resolvePageSources(pages("inline image", "inline PDF 1", "inline image", "inline PDF 2"), imported)),
      ).toEqual(["one.png", "a.pdf", "two.png", "b.pdf"]);
    });

    it("shows other names as is and falls back when the list cannot name the entry", () => {
      expect(names(resolvePageSources(pages("scan.pdf"), [{ name: "a.pdf", kind: "pdf" }]))).toEqual(["scan.pdf"]);
      expect(names(resolvePageSources(pages("inline PDF 3"), [{ name: "a.pdf", kind: "pdf" }]))).toEqual(["the PDF"]);
      expect(names(resolvePageSources(pages("inline PDF"), []))).toEqual(["the PDF"]);
      expect(names(resolvePageSources(pages("inline image"), []))).toEqual(["inline image"]);
      expect(names(resolvePageSources(pages("inline PDF"), [{ name: "a.pdf", kind: "pdf" }, { name: "b.pdf", kind: "pdf" }]))).toEqual(["the PDF"]);
    });
  });

  it("states the missing extra with its install command", () => {
    expect(PDF_MISSING_HINT).toContain("omr-mcp `pdf` extra");
    expect(PDF_MISSING_HINT).toContain("uv sync --extra pdf");
  });
});
