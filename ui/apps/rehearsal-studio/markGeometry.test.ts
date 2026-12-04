import { describe, expect, it } from "vitest";
import { labelLevel, labelSpan, MARK_SHAPES, markX, shapePath, staffBox, useOrigin } from "./markGeometry.ts";

// Verovio 6 staff lines and a notehead, as both renderers draw them (WASM in the page, render-mcp).
const LINES = [
  "M1713 1439 L5161 1439",
  "M1713 1619 L5161 1619",
  "M1713 1799 L5161 1799",
  "M1713 1979 L5161 1979",
  "M1713 2159 L5161 2159",
];

describe("staffBox", () => {
  it("reads a staff's extent and line spacing from its five lines", () => {
    expect(staffBox(LINES)).toEqual({ left: 1713, right: 5161, top: 1439, bottom: 2159, space: 180 });
  });

  it("has no box for a staff without lines", () => {
    expect(staffBox([])).toBeUndefined();
    expect(staffBox(["M0 0 C 1 2 3 4 5 6"])).toBeUndefined();
  });
});

describe("useOrigin", () => {
  it("reads Verovio 6's translate and older Verovio's x and y", () => {
    expect(useOrigin({ transform: "translate(3558, 1619) scale(0.72, 0.72)" })).toEqual({ x: 3558, y: 1619 });
    expect(useOrigin({ x: "2071", y: "2084" })).toEqual({ x: 2071, y: 2084 });
    expect(useOrigin({})).toBeUndefined();
  });
});

describe("markX", () => {
  const box = { left: 1713, right: 5161, top: 1439, bottom: 2159, space: 180 };

  it("centers a mark over its note's head", () => {
    expect(markX({ box, head: 3558, first: 3558, fraction: 0, onNote: true })).toBe(3558 + 0.6 * 180);
  });

  it("places a mark that does not start a note at its beat's place after the bar's first note", () => {
    expect(markX({ box, head: 3558, first: 3558, fraction: 0.5, onNote: false })).toBeCloseTo(3558 + 0.6 * 180 + 0.5 * (5161 - 3558 - 0.6 * 180));
  });

  it("falls back to the bar's own width without notes", () => {
    expect(markX({ box, head: undefined, first: undefined, fraction: 0.25, onNote: true })).toBeCloseTo(1713 + 0.25 * (5161 - 1713));
  });
});

describe("cents labels", () => {
  it("spans about 0.6 of the font size per character, centered on the mark", () => {
    expect(labelSpan("+70", 1000, 100, 1439)).toEqual({ x0: 910, x1: 1090, row: 1439 });
  });

  it("steps a label up when it would overlap one already placed on the same staff row", () => {
    const placed = [{ x0: 900, x1: 1100, row: 1439, level: 0 }];
    expect(labelLevel(placed, { x0: 1050, x1: 1250, row: 1439 })).toBe(1);
    expect(labelLevel(placed, { x0: 1150, x1: 1350, row: 1439 })).toBe(0);
    expect(labelLevel(placed, { x0: 1050, x1: 1250, row: 3239 })).toBe(0);
    const crowded = [...placed, { x0: 1000, x1: 1200, row: 1439, level: 1 }];
    expect(labelLevel(crowded, { x0: 1050, x1: 1250, row: 1439 })).toBe(2);
  });
});

describe("mark shapes", () => {
  it("gives each result its own shape, so color is never the only cue", () => {
    const names = Object.values(MARK_SHAPES).map((shape) => shape.name);
    expect(new Set(names).size).toBe(5);
    expect(MARK_SHAPES).toMatchObject({
      on_pitch: { name: "check" },
      sharp: { name: "up" },
      flat: { name: "down" },
      wrong_note: { name: "cross" },
      uncertain: { name: "question" },
    });
  });

  it("draws each shape as an SVG path around a center", () => {
    for (const result of Object.keys(MARK_SHAPES) as (keyof typeof MARK_SHAPES)[]) {
      expect(shapePath(result, 100, 100, 10)).toMatch(/^M[\d.\s-]+/);
    }
    expect(shapePath("sharp", 0, 0, 10)).not.toBe(shapePath("flat", 0, 0, 10));
  });
});
