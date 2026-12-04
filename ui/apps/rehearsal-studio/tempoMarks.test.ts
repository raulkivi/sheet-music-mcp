import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { effectiveTempo, markText, practiceTempo, tempoHeader, tempoMarks } from "./tempoMarks.ts";

const SATB = readFileSync(new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url), "utf8");

function score(...measures: string[]): string {
  return (
    '<score-partwise><part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>' +
    `<part id="P1">${measures.join("")}</part></score-partwise>`
  );
}

const metronome = (unit: string, perMinute: number, dotted = false) =>
  `<direction><direction-type><metronome><beat-unit>${unit}</beat-unit>${dotted ? "<beat-unit-dot/>" : ""}` +
  `<per-minute>${perMinute}</per-minute></metronome></direction-type><sound tempo="${perMinute}"/></direction>`;

describe("tempoMarks", () => {
  it("reads the fixture's change from quarter = 90 to quarter = 120 in bar 3", () => {
    expect(tempoMarks(SATB)).toEqual([
      { measure: 1, unit: "quarter", dotted: false, perMinute: 90 },
      { measure: 3, unit: "quarter", dotted: false, perMinute: 120 },
    ]);
  });

  it("keeps the marked beat unit and dot", () => {
    expect(tempoMarks(score(`<measure number="1">${metronome("quarter", 60, true)}</measure>`))).toEqual([
      { measure: 1, unit: "quarter", dotted: true, perMinute: 60 },
    ]);
  });

  it("reads a bare <sound tempo> as quarter notes per minute", () => {
    expect(tempoMarks(score('<measure number="2"><direction><sound tempo="72"/></direction></measure>'))).toEqual([
      { measure: 2, unit: "quarter", dotted: false, perMinute: 72 },
    ]);
  });

  it("drops a mark that repeats the tempo already in force", () => {
    const xml = score(
      `<measure number="1">${metronome("quarter", 90)}</measure>`,
      `<measure number="2">${metronome("quarter", 90)}</measure>`,
    );
    expect(tempoMarks(xml)).toHaveLength(1);
  });

  it("finds nothing in a score without tempo marks", () => {
    expect(tempoMarks(score('<measure number="1"/>'))).toEqual([]);
  });
});

describe("effectiveTempo", () => {
  const marks = tempoMarks(SATB);

  it("uses the tempo in force at the start of the range and lists the changes inside it", () => {
    expect(effectiveTempo(marks, undefined)).toEqual({ start: marks[0], changes: [marks[1]] });
    expect(effectiveTempo(marks, [1, 2])).toEqual({ start: marks[0], changes: [] });
    expect(effectiveTempo(marks, [2, 4])).toEqual({ start: marks[0], changes: [marks[1]] });
    expect(effectiveTempo(marks, [3, 4])).toEqual({ start: marks[1], changes: [] });
    expect(effectiveTempo(marks, [4, 4])).toEqual({ start: marks[1], changes: [] });
  });

  it("has no start tempo when nothing is marked before the range", () => {
    expect(effectiveTempo([], [1, 4])).toEqual({ start: null, changes: [] });
  });
});

describe("labels", () => {
  const [ninety, hundredTwenty] = tempoMarks(SATB);

  it("names a mark in words, without a note glyph", () => {
    expect(markText(ninety!)).toBe("quarter = 90");
    expect(markText({ measure: 1, unit: "quarter", dotted: true, perMinute: 60 })).toBe("dotted quarter = 60");
  });

  it("says when the tempo changes inside the practiced bars", () => {
    expect(tempoHeader({ start: ninety!, changes: [] })).toBe("quarter = 90");
    expect(tempoHeader({ start: ninety!, changes: [hundredTwenty!] })).toBe("quarter = 90, then 120 from bar 3");
    expect(
      tempoHeader({ start: ninety!, changes: [{ measure: 5, unit: "half", dotted: false, perMinute: 60 }] }),
    ).toBe("quarter = 90, then half = 60 from bar 5");
    expect(tempoHeader({ start: null, changes: [] })).toBeNull();
  });

  it("labels the practice tempo with its marked base and gives the resulting tempo", () => {
    expect(practiceTempo(0.65, ninety!)).toEqual({ label: "65 % of quarter = 90", resulting: "quarter = 59" });
    expect(practiceTempo(0.65, hundredTwenty!)).toEqual({ label: "65 % of quarter = 120", resulting: "quarter = 78" });
    expect(practiceTempo(0.65, null)).toEqual({ label: "65 %", resulting: null });
  });
});
