import { describe, expect, it } from "vitest";
import { isLibraryListing } from "./StudioLibrary.ts";

describe("isLibraryListing", () => {
  it("accepts a run that keeps nothing, with or without a known reason", () => {
    expect(isLibraryListing({ ok: true, available: false })).toBe(true);
    expect(isLibraryListing({ ok: true, available: false, reason: "in_use" })).toBe(true);
  });

  it("refuses a reason it does not know", () => {
    for (const reason of ["locked", "", 1, null, { in_use: true }]) {
      expect(isLibraryListing({ ok: true, available: false, reason }), JSON.stringify(reason)).toBe(false);
    }
  });
});
