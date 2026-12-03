import { describe, expect, it } from "vitest";
import type { ReportView } from "../practice-coach/coach.ts";
import { findingActions, highlightFindings, studioFindings, takeAverageCents, type StudioFinding } from "./findings.ts";

const report: ReportView = {
  report: {
    measuresCovered: 3,
    avgCents: 18,
    histogram: { on_pitch: 7, sharp: 2, flat: 1 },
    highlights: [],
    timedOut: false,
  },
  bars: [
    { measure: 3, status: "sharp", avgCents: 34, samples: 4, confidence: 0.75 },
    { measure: 4, status: "on_pitch", avgCents: 5, samples: 3, confidence: 1 },
    { measure: 5, status: "flat", avgCents: -22, samples: 2, confidence: 0.5 },
  ],
  canPracticeAgain: true,
  canAskForTips: true,
};

describe("Studio coaching findings", () => {
  it("publishes only graded deviations with part, bar range, cents and confidence", () => {
    expect(studioFindings(
      { id: "P2", name: "Alto" },
      report,
    )).toEqual([
      {
        id: "P2:3",
        part: "P2",
        partName: "Alto",
        barStart: 3,
        barEnd: 3,
        deviationCents: 34,
        confidence: 0.75,
        status: "sharp",
      },
      {
        id: "P2:5",
        part: "P2",
        partName: "Alto",
        barStart: 5,
        barEnd: 5,
        deviationCents: -22,
        confidence: 0.5,
        status: "flat",
      },
    ]);
  });

  it("does not invent a bar or finding from a missing part or ungraded take", () => {
    expect(studioFindings(
      { id: "P2", name: "Alto" },
      { ...report, bars: [{ measure: 1, status: "uncertain", avgCents: null, samples: 1, confidence: 0 }] },
    )).toEqual([]);
    expect(studioFindings(undefined, report)).toEqual([]);
  });

  it("bases fallback confidence on graded samples, not silent or uncertain samples", () => {
    const fallback: ReportView = {
      ...report,
      bars: [{
        measure: 8,
        status: "sharp",
        avgCents: 41,
        samples: 19,
        gradedSamples: 2,
      }],
    };

    expect(studioFindings({ id: "P2", name: "Alto" }, fallback)[0]?.confidence).toBe(0.2);
  });
});

describe("Studio finding actions", () => {
  const finding = (barStart: number, barEnd: number): StudioFinding => ({
    id: `P2:${barStart}`,
    part: "P2",
    partName: "Alto",
    barStart,
    barEnd,
    deviationCents: 34,
    confidence: 0.75,
    status: "sharp",
  });

  it("offers a loop and a slow-down for a bar range, naming the bars", () => {
    expect(findingActions(finding(2, 4))).toEqual([
      {
        id: "loop",
        label: "Loop these bars",
        name: "Loop bars 2 to 4",
        payload: { measures: [2, 4], partName: "Alto" },
      },
      {
        id: "slow",
        label: "Slow to 65 %",
        name: "Slow bars 2 to 4 to 65 %",
        payload: { measures: [2, 4], partName: "Alto", tempo: 0.65 },
      },
    ]);
  });

  it("names a single bar in the singular", () => {
    const [loop, slow] = findingActions(finding(3, 3));
    expect(loop?.label).toBe("Loop this bar");
    expect(loop?.name).toBe("Loop bar 3");
    expect(slow?.name).toBe("Slow bar 3 to 65 %");
    expect(slow?.payload.measures).toEqual([3, 3]);
  });
});

describe("takeAverageCents", () => {
  it("is the signed mean of the graded bars, weighted by their samples", () => {
    expect(takeAverageCents(report.bars)).toBe(12);
  });

  it("ignores ungraded bars and is null when nothing was graded", () => {
    expect(takeAverageCents([{ measure: 1, status: "no_signal", avgCents: null, samples: 5 }])).toBeNull();
    expect(takeAverageCents([])).toBeNull();
    expect(
      takeAverageCents([
        { measure: 1, status: "flat", avgCents: -20, samples: 2, gradedSamples: 1 },
        { measure: 2, status: "flat", avgCents: -10, samples: 1, gradedSamples: 3 },
      ]),
    ).toBe(-12);
  });
});

describe("Studio highlight findings", () => {
  const part = { id: "P2", name: "Alto" };
  const run = { direction: "sharp" as const, measures: [2, 4] as [number, number], avgCents: 33 };

  it("maps a multi-bar highlight to a finding with the part and bar range", () => {
    const [finding] = highlightFindings(part, [run]);
    expect(finding).toMatchObject({
      part: "P2", partName: "Alto", barStart: 2, barEnd: 4, deviationCents: 33, status: "sharp",
    });
    expect(findingActions(finding!)[0]).toMatchObject({
      label: "Loop these bars",
      name: "Loop bars 2 to 4",
      payload: { measures: [2, 4], partName: "Alto" },
    });
  });

  it("keeps positions and skips unreadable runs, or all when no part is chosen", () => {
    expect(highlightFindings(part, [undefined, run])).toEqual([undefined, expect.objectContaining({ barEnd: 4 })]);
    expect(highlightFindings(undefined, [run])).toEqual([undefined]);
  });
});
