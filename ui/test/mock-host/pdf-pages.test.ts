import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { describePdf, pdfDataUrl } from "./pdf-pages.ts";

const handout = readFileSync(new URL("../fixtures/handout.pdf", import.meta.url), "latin1");

describe("describePdf", () => {
  it("counts the pages of the hand-written fixture", () => {
    expect(describePdf(handout)).toEqual({ pages: 2 });
  });

  it("does not count the page tree", () => {
    expect(describePdf("%PDF-1.4\n1 0 obj<</Type/Pages/Count 1>>endobj\n2 0 obj<</Type /Page>>endobj")).toEqual({ pages: 1 });
  });

  it("is undefined for anything that is not a PDF", () => {
    expect(describePdf("GIF89a")).toBeUndefined();
  });
});

describe("pdfDataUrl", () => {
  it("decodes a PDF data URL to its text, and ignores other data URLs", () => {
    expect(describePdf(pdfDataUrl(`data:application/pdf;base64,${btoa(handout)}`) ?? "")).toEqual({ pages: 2 });
    expect(pdfDataUrl("data:image/png;base64,AAAA")).toBeUndefined();
    expect(pdfDataUrl("/home/me/handout.pdf")).toBeUndefined();
  });
});
