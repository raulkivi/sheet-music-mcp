import { describe, expect, it } from "vitest";
import { krattPrompt } from "./krattPrompt.ts";

const finding = {
  partName: "Alto",
  barStart: 2,
  barEnd: 4,
  deviationCents: -12,
  status: "flat" as const,
  result: "flat" as const,
  evidence: { count: 4, unit: "note" as const },
};

describe("krattPrompt", () => {
  it("asks how to fix the bars and states the direction and size of the error", () => {
    expect(krattPrompt(finding)).toBe(
      "How do I fix bars 2 to 4 in the Alto part? We were flat by 12 cents on average over 4 notes.",
    );
  });

  it("uses the singular for one bar and one cent, and sharp for a positive deviation", () => {
    expect(
      krattPrompt({
        ...finding,
        barStart: 3,
        barEnd: 3,
        deviationCents: 1,
        status: "sharp",
        result: "sharp",
        evidence: { count: 1, unit: "note" },
      }),
    ).toBe("How do I fix bar 3 in the Alto part? We were sharp by 1 cent on average over 1 note.");
  });

  it("says when the notes were far enough off to be a wrong note", () => {
    expect(
      krattPrompt({ ...finding, barStart: 2, barEnd: 2, deviationCents: 51, status: "sharp", result: "wrong_note" }),
    ).toBe(
      "How do I fix bar 2 in the Alto part? We were sharp by 51 cents on average over 4 notes, possibly a wrong note.",
    );
  });
});
