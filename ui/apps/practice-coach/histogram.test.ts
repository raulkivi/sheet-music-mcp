import { describe, expect, it } from "vitest";
import { reportHistogram } from "./histogram.ts";
import type { SummaryNote, SummaryReport } from "./messages.ts";

const note = (cents: number | null, status = "on_pitch"): SummaryNote => ({ measure: 1, beat: 1, expected: "A3", cents, status });

const report = (patch: Partial<SummaryReport> = {}): SummaryReport => ({
  measuresCovered: 2,
  avgCents: 10,
  histogram: { on_pitch: 40, sharp: 3, flat: 2, uncertain: 1, no_signal: 0 },
  highlights: [],
  timedOut: false,
  ...patch,
});

describe("reportHistogram", () => {
  it("counts the summary's notes when it lists them, not the live frames", () => {
    const notes = [note(5), note(-25), note(26, "sharp"), note(-60, "flat"), note(null, "uncertain"), note(null, "no_signal")];
    expect(reportHistogram(report({ notes }), 25)).toEqual({ on_pitch: 2, sharp: 1, flat: 1, uncertain: 1, no_signal: 1 });
  });

  it("counts a possibly wrong note by its direction", () => {
    expect(reportHistogram(report({ notes: [note(80, "sharp")] }), 25)).toMatchObject({ sharp: 1, flat: 0 });
  });

  it("falls back to the frame counts when an older server sends no notes", () => {
    expect(reportHistogram(report(), 25)).toEqual({ on_pitch: 40, sharp: 3, flat: 2, uncertain: 1, no_signal: 0 });
  });

  it("counts an empty notes list as zeros, not as missing", () => {
    expect(reportHistogram(report({ notes: [] }), 25)).toEqual({ on_pitch: 0, sharp: 0, flat: 0, uncertain: 0, no_signal: 0 });
  });
});
