import { describe, expect, it } from "vitest";
import { nextTabIndex, shouldActivateTab } from "./a11y.ts";

describe("workflow tab keyboard contract", () => {
  it.each([
    ["ArrowRight", 0, 1],
    ["ArrowLeft", 0, 9],
    ["Home", 4, 0],
    ["End", 4, 9],
  ])("%s moves from %i to %i", (key, current, expected) => {
    expect(nextTabIndex(key, current, 10)).toBe(expected);
  });

  it("only consumes navigation keys", () => {
    expect(nextTabIndex("Enter", 2, 10)).toBeNull();
    expect(shouldActivateTab("ArrowRight")).toBe(true);
    expect(shouldActivateTab("Enter")).toBe(false);
  });
});
