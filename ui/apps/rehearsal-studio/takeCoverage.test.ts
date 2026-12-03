import { describe, expect, it } from "vitest";
import type { BarSummary } from "../practice-coach/history.ts";
import { takeCoverage } from "./takeCoverage.ts";

const graded = (measure: number): BarSummary => ({
  measure,
  status: "sharp",
  avgCents: 10,
  samples: 4,
  gradedSamples: 4,
});
const silent = (measure: number): BarSummary => ({
  measure,
  status: "no_signal",
  avgCents: null,
  samples: 3,
  gradedSamples: 0,
});

describe("takeCoverage", () => {
  it("says a full take graded every bar", () => {
    const coverage = takeCoverage({ first: 1, count: 4, bars: [1, 2, 3, 4].map(graded) });
    expect(coverage).toMatchObject({ gradedCount: 4, total: 4, stoppedEarly: false, notReached: null });
    expect(coverage.text).toBe("Graded bars 1–4 of 4");
  });

  it("labels a take stopped early and names the bars never reached", () => {
    const coverage = takeCoverage({ first: 1, count: 4, bars: [1, 2].map(graded) });
    expect(coverage).toMatchObject({ gradedCount: 2, stoppedEarly: true, stoppedAt: 2, notReached: [3, 4] });
    expect(coverage.text).toBe("Graded bars 1–2 of 4 · stopped early at bar 2 (bars 3–4 not reached)");
  });

  it("names a single bar not reached", () => {
    const coverage = takeCoverage({ first: 1, count: 3, bars: [1, 2].map(graded) });
    expect(coverage.text).toBe("Graded bars 1–2 of 3 · stopped early at bar 2 (bar 3 not reached)");
  });

  it("does not count a reached but silent bar as graded or as not reached", () => {
    const coverage = takeCoverage({ first: 1, count: 4, bars: [graded(1), silent(2), graded(3), graded(4)] });
    expect(coverage.gradedCount).toBe(3);
    expect(coverage.stoppedEarly).toBe(false);
    expect(coverage.text).toBe("Graded bars 1, 3–4 of 4");
  });

  it("measures a selected range from its first bar", () => {
    const coverage = takeCoverage({ first: 3, count: 2, bars: [graded(3)] });
    expect(coverage).toMatchObject({ gradedCount: 1, total: 2, stoppedEarly: true, notReached: [4, 4] });
    expect(coverage.text).toBe(
      "Graded bar 3 of the selected bars 3–4 · stopped early at bar 3 (bar 4 not reached)",
    );
  });

  it("ignores bars outside the practiced range", () => {
    const coverage = takeCoverage({ first: 3, count: 2, bars: [graded(2), graded(3), graded(4)] });
    expect(coverage.gradedCount).toBe(2);
    expect(coverage.text).toBe("Graded bars 3–4 of the selected bars 3–4");
  });

  it("reports a take with nothing graded", () => {
    const coverage = takeCoverage({ first: 1, count: 4, bars: [] });
    expect(coverage).toMatchObject({ gradedCount: 0, stoppedAt: null, stoppedEarly: true, notReached: [1, 4] });
    expect(coverage.text).toBe("No bars graded of 4 · stopped early (bars 1–4 not reached)");
  });

  it("still reports the graded bars when the bar count is unknown", () => {
    const coverage = takeCoverage({ first: 1, count: undefined, bars: [1, 2].map(graded) });
    expect(coverage.total).toBeUndefined();
    expect(coverage.stoppedEarly).toBe(false);
    expect(coverage.text).toBe("Graded bars 1–2");
  });
});
