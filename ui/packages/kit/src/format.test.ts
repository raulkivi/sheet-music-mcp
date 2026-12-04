import { describe, expect, it } from "vitest";
import { CENTS_HELP, formatPercent, formatSignedCents, formatSignedNumber } from "./format.ts";

describe("formatPercent", () => {
  it.each([
    [0, "0 %"],
    [65, "65 %"],
    [100, "100 %"],
    [64.5, "65 %"],
    [39.4, "39 %"],
    [-0.2, "0 %"],
  ])("writes %s as %s", (value, text) => {
    expect(formatPercent(value)).toBe(text);
  });
});

describe("formatSignedNumber", () => {
  it.each([
    [0, "0"],
    [12, "+12"],
    [-12, "−12"],
    [1.4, "+1"],
    [-1.6, "−2"],
    [-0.4, "0"],
    [0.4, "0"],
  ])("writes %s as %s", (value, text) => {
    expect(formatSignedNumber(value)).toBe(text);
  });

  it("uses the minus sign, never a hyphen", () => {
    expect(formatSignedNumber(-3)).not.toContain("-");
  });
});

describe("formatSignedCents", () => {
  it.each([
    [0, "0 cents"],
    [51, "+51 cents"],
    [1, "+1 cent"],
    [-1, "−1 cent"],
    [-30, "−30 cents"],
    [50.6, "+51 cents"],
    [-0.4, "0 cents"],
  ])("writes %s as %s", (value, text) => {
    expect(formatSignedCents(value)).toBe(text);
  });
});

describe("CENTS_HELP", () => {
  it("explains the unit", () => {
    expect(CENTS_HELP).toBe("100 cents = one semitone");
  });
});
