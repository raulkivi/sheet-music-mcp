import { describe, expect, it } from "vitest";
import { krattPrompt } from "./krattPrompt.ts";

const finding = {
  partName: "Alto",
  barStart: 2,
  barEnd: 4,
  deviationCents: -12,
  status: "flat" as const,
};

describe("krattPrompt", () => {
  it("asks how to fix the bars and states the direction and size of the error", () => {
    expect(krattPrompt(finding)).toBe(
      "How do I fix bars 2 to 4 in the Alto part? We were flat by 12 cents.",
    );
  });

  it("uses the singular for one bar and one cent, and sharp for a positive deviation", () => {
    expect(krattPrompt({ ...finding, barStart: 3, barEnd: 3, deviationCents: 1, status: "sharp" })).toBe(
      "How do I fix bar 3 in the Alto part? We were sharp by 1 cent.",
    );
  });
});
