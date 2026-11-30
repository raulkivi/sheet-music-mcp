import { describe, expect, it } from "vitest";
import type { ReportView } from "../practice-coach/coach.ts";
import { studioFindings } from "./findings.ts";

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
