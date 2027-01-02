import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs without type declarations
import { APPS } from "../apps.config.mjs";
// @ts-expect-error -- plain .mjs without type declarations
import { sizeProblems } from "../scripts/lib/budget.mjs";

const problems = sizeProblems as (limits: Record<string, number>, sizes: Record<string, number>) => string[];
const budget = JSON.parse(readFileSync(new URL("../size-budget.json", import.meta.url), "utf8")) as { limits: Record<string, number> };

describe("sizeProblems", () => {
  it("accepts pages at or under their limit", () => {
    expect(problems({ a: 100, b: 200 }, { a: 100, b: 150 })).toEqual([]);
  });

  it("names a page over its limit, with both sizes", () => {
    const found = problems({ a: 100 }, { a: 101 });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("a");
    expect(found[0]).toContain("101");
    expect(found[0]).toContain("100");
  });

  it("refuses a built page that has no budget, so a new page cannot slip in unbudgeted", () => {
    expect(problems({ a: 100 }, { a: 1, extra: 1 }).join("\n")).toContain("extra has no entry in size-budget.json");
  });
});

describe("size-budget.json", () => {
  it("has one limit for every registered page and none for any other", () => {
    expect(Object.keys(budget.limits).sort()).toEqual(Object.keys(APPS).sort());
  });

  it("keeps the limits close to the built sizes: no more than 15 % headroom", () => {
    // Measured 2027-01-02, with Verovio 6.5.0. A limit far above the page would let it grow unnoticed.
    const measured: Record<string, number> = {
      "abc-workbench": 248_000,
      "diff-viewer": 9_784_000,
      "practice-coach": 9_810_000,
      "practice-player": 9_798_000,
      "recognition-review": 9_783_000,
      "rehearsal-studio": 10_143_000,
      "score-viewer": 9_784_000,
      "setup-doctor": 233_000,
    };
    for (const [name, limit] of Object.entries(budget.limits)) {
      expect(limit, name).toBeGreaterThanOrEqual(measured[name]!);
      expect(limit, name).toBeLessThanOrEqual(measured[name]! * 1.15);
    }
  });
});
