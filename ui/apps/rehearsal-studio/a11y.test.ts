import { describe, expect, it } from "vitest";
import {
  nextControlIndex,
  nextTabIndex,
  shouldActivateTab,
} from "./a11y.ts";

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

  it.each([
    ["ArrowDown", "vertical", 1, 2],
    ["ArrowUp", "vertical", 0, 2],
    ["ArrowRight", "horizontal", 2, 0],
    ["ArrowLeft", "horizontal", 0, 2],
    ["Home", "both", 2, 0],
    ["End", "both", 0, 2],
  ] as const)("%s moves a %s control group from %i to %i", (
    key,
    orientation,
    current,
    expected,
  ) => {
    expect(nextControlIndex(key, current, 3, orientation)).toBe(expected);
  });

  it("does not use axis-inappropriate keys for control groups", () => {
    expect(nextControlIndex("ArrowRight", 0, 3, "vertical")).toBeNull();
    expect(nextControlIndex("ArrowDown", 0, 3, "horizontal")).toBeNull();
  });
});
