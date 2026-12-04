import { describe, expect, it } from "vitest";
import type { BarSummary } from "../practice-coach/history.ts";
import type { SummaryNote } from "../practice-coach/messages.ts";
import { COACH_POLICY } from "./coachPolicy.ts";
import {
  barResults,
  evidenceText,
  findingActions,
  findingSentence,
  highlightFindings,
  rankFindings,
  studioFindings,
  whereToWork,
  WHERE_TO_WORK_LIMIT,
  takeMeasure,
  type StudioFinding,
} from "./findings.ts";
import type { TempoMark } from "./tempoMarks.ts";

const note = (measure: number, cents: number | null, beat = 1, status?: string): SummaryNote => ({
  measure,
  beat,
  expected: "B3",
  cents,
  status: status ?? (cents === null ? "no_signal" : Math.abs(cents) <= 25 ? "on_pitch" : cents > 0 ? "sharp" : "flat"),
});

// The mock take: bar 1 on pitch, bar 2 sharp (+32, +70), bar 3 one flat note and one unclear one.
const NOTES: SummaryNote[] = [
  note(1, 4),
  note(1, -6, 3),
  note(2, 32),
  note(2, 70, 3),
  note(3, -30),
  note(3, null, 3, "uncertain"),
];

const part = { id: "P2", name: "Alto" };
const NINETY: TempoMark = { measure: 1, unit: "quarter", dotted: false, perMinute: 90 };
const HUNDRED_TWENTY: TempoMark = { measure: 3, unit: "quarter", dotted: false, perMinute: 120 };

describe("takeMeasure", () => {
  it("is the share of graded notes on pitch, leaving out unclear and silent notes", () => {
    expect(takeMeasure({ notes: NOTES, histogram: {} }, COACH_POLICY)).toEqual({
      percent: 40,
      onPitch: 2,
      graded: 5,
    });
  });

  it("is null, not 0, when no note was graded", () => {
    expect(takeMeasure({ notes: [note(1, null, 1, "uncertain"), note(2, null)], histogram: {} }, COACH_POLICY))
      .toEqual({ percent: null, onPitch: 0, graded: 0 });
    expect(takeMeasure({ notes: [], histogram: {} }, COACH_POLICY).percent).toBeNull();
  });

  it("falls back to the server's note counts when it sends no per-note results", () => {
    expect(
      takeMeasure({ histogram: { on_pitch: 3, sharp: 1, flat: 0, uncertain: 4, no_signal: 2 } }, COACH_POLICY),
    ).toEqual({ percent: 75, onPitch: 3, graded: 4 });
  });

  it("counts a note on pitch up to the policy's limit, inclusive", () => {
    expect(takeMeasure({ notes: [note(1, 25), note(1, -26, 2)], histogram: {} }, COACH_POLICY).onPitch).toBe(1);
  });
});

describe("barResults", () => {
  it("summarizes each bar from its notes: signed average, result and note count", () => {
    expect(barResults({ notes: NOTES, bars: [] }, COACH_POLICY)).toEqual([
      { measure: 1, result: "on_pitch", avgCents: -1, evidence: { count: 2, unit: "note" }, tentative: false },
      {
        measure: 2,
        result: "wrong_note",
        avgCents: 51,
        evidence: { count: 2, unit: "note" },
        tentative: false,
        wrongNote: { expected: "B3", cents: 70 },
      },
      { measure: 3, result: "flat", avgCents: -30, evidence: { count: 1, unit: "note" }, tentative: true },
    ]);
  });

  it("calls a bar a possibly wrong note from 50 cents on one note, sharp or flat below", () => {
    const result = (cents: number) => barResults({ notes: [note(4, cents), note(4, cents)], bars: [] }, COACH_POLICY)[0]?.result;
    expect(result(49)).toBe("sharp");
    expect(result(50)).toBe("wrong_note");
    expect(result(51)).toBe("wrong_note");
    expect(result(-49)).toBe("flat");
    expect(result(-50)).toBe("wrong_note");
  });

  it("keeps bars the singer reached without a graded note", () => {
    const bars: BarSummary[] = [
      { measure: 1, status: "on_pitch", avgCents: 2, samples: 3, gradedSamples: 3 },
      { measure: 4, status: "no_signal", avgCents: null, samples: 2, gradedSamples: 0 },
    ];
    expect(barResults({ notes: [note(1, 2), note(3, null, 1, "uncertain")], bars }, COACH_POLICY)).toEqual([
      { measure: 1, result: "on_pitch", avgCents: 2, evidence: { count: 1, unit: "note" }, tentative: false },
      { measure: 3, result: "uncertain", avgCents: null, evidence: { count: 0, unit: "note" }, tentative: false },
      { measure: 4, result: "no_signal", avgCents: null, evidence: { count: 0, unit: "note" }, tentative: false },
    ]);
  });

  it("falls back to the polled bars, counting samples, without per-note results", () => {
    const bars: BarSummary[] = [{ measure: 8, status: "sharp", avgCents: 41, samples: 19, gradedSamples: 1 }];
    expect(barResults({ bars }, COACH_POLICY)).toEqual([
      { measure: 8, result: "sharp", avgCents: 41, evidence: { count: 1, unit: "sample" }, tentative: true },
    ]);
  });
});

describe("evidenceText", () => {
  it("states the sample count, never a confidence percentage", () => {
    expect(evidenceText({ count: 2, unit: "note" }, false)).toBe("based on 2 notes");
    expect(evidenceText({ count: 1, unit: "note" }, true)).toBe("based on 1 note, too few to be sure");
    expect(evidenceText({ count: 3, unit: "sample" }, false)).toBe("based on 3 samples");
  });
});

describe("studioFindings", () => {
  const bars = barResults({ notes: NOTES, bars: [] }, COACH_POLICY);

  it("publishes off-pitch bars with part, bars, cents and evidence, actionable ones first", () => {
    expect(studioFindings(part, bars)).toEqual([
      {
        id: "P2:2",
        part: "P2",
        partName: "Alto",
        barStart: 2,
        barEnd: 2,
        deviationCents: 51,
        status: "sharp",
        result: "wrong_note",
        evidence: { count: 2, unit: "note" },
        wrongNote: { expected: "B3", cents: 70 },
        tentative: false,
      },
      {
        id: "P2:3",
        part: "P2",
        partName: "Alto",
        barStart: 3,
        barEnd: 3,
        deviationCents: -30,
        status: "flat",
        result: "flat",
        evidence: { count: 1, unit: "note" },
        tentative: true,
      },
    ]);
  });

  it("makes nothing without a part", () => {
    expect(studioFindings(undefined, bars)).toEqual([]);
  });

  it("gives the same evidence as the highlight for the same bars", () => {
    const [fromBar] = studioFindings(part, bars);
    const [fromRun] = highlightFindings(part, [{ direction: "sharp", measures: [2, 2], avgCents: 51, notes: 2 }], COACH_POLICY);
    expect(fromRun?.evidence).toEqual(fromBar?.evidence);
    expect(fromRun?.tentative).toBe(fromBar?.tentative);
  });
});

describe("highlightFindings", () => {
  const run = { direction: "sharp" as const, measures: [2, 4] as [number, number], avgCents: 33, notes: 4 };

  it("maps a multi-bar highlight to a finding with the part, bar range and note count", () => {
    const [finding] = highlightFindings(part, [run], COACH_POLICY);
    expect(finding).toMatchObject({
      part: "P2",
      partName: "Alto",
      barStart: 2,
      barEnd: 4,
      deviationCents: 33,
      status: "sharp",
      result: "sharp",
      evidence: { count: 4, unit: "note" },
      tentative: false,
    });
  });

  it("keeps positions and skips unreadable runs, or all when no part is chosen", () => {
    expect(highlightFindings(part, [undefined, run], COACH_POLICY)).toEqual([
      undefined,
      expect.objectContaining({ barEnd: 4 }),
    ]);
    expect(highlightFindings(undefined, [run], COACH_POLICY)).toEqual([undefined]);
  });

  it("follows the policy's evidence minimum", () => {
    const [finding] = highlightFindings(part, [run], { ...COACH_POLICY, minEvidenceNotes: 5 });
    expect(finding?.tentative).toBe(true);
  });
});

describe("findingSentence", () => {
  it("labels the cents with what they measure and states the evidence", () => {
    const [wrong, tentative] = studioFindings(part, barResults({ notes: NOTES, bars: [] }, COACH_POLICY));
    expect(findingSentence(wrong!)).toBe("possibly wrong note, bar average +51 cents, based on 2 notes");
    expect(findingSentence(tentative!)).toBe("possibly flat, bar average −30 cents, based on 1 note, too few to be sure");
    const [run] = highlightFindings(part, [{ direction: "sharp", measures: [2, 4], avgCents: 33, notes: 4 }], COACH_POLICY);
    expect(findingSentence(run!)).toBe("sharp, average +33 cents over bars 2–4, based on 4 notes");
  });
});

describe("findingActions", () => {
  const finding = (barStart: number, barEnd: number): StudioFinding => ({
    id: `P2:${barStart}`,
    part: "P2",
    partName: "Alto",
    barStart,
    barEnd,
    deviationCents: 34,
    status: "sharp",
    result: "sharp",
    evidence: { count: 2, unit: "note" },
    tentative: false,
  });

  it("offers a loop and a slow-down that names the marked tempo it is based on", () => {
    expect(findingActions(finding(2, 4), [NINETY, HUNDRED_TWENTY])).toEqual([
      {
        id: "loop",
        label: "Loop these bars",
        name: "Loop bars 2 to 4",
        payload: { measures: [2, 4], partName: "Alto" },
      },
      {
        id: "slow",
        label: "Slow to 65 % of quarter = 90",
        name: "Slow bars 2 to 4 to 65 % of quarter = 90 (quarter = 59)",
        payload: { measures: [2, 4], partName: "Alto", tempo: 0.65 },
      },
    ]);
  });

  it("bases the slow-down on the tempo in force at the finding's first bar", () => {
    const [, slow] = findingActions(finding(3, 3), [NINETY, HUNDRED_TWENTY]);
    expect(slow?.label).toBe("Slow to 65 % of quarter = 120");
    expect(slow?.name).toBe("Slow bar 3 to 65 % of quarter = 120 (quarter = 78)");
  });

  it("names a single bar in the singular and keeps the plain percentage without a marked tempo", () => {
    const [loop, slow] = findingActions(finding(3, 3), []);
    expect(loop?.label).toBe("Loop this bar");
    expect(loop?.name).toBe("Loop bar 3");
    expect(slow?.label).toBe("Slow to 65 %");
    expect(slow?.name).toBe("Slow bar 3 to 65 %");
    expect(slow?.payload.measures).toEqual([3, 3]);
  });
});

const made = (
  barStart: number,
  barEnd: number,
  deviationCents: number,
  count: number,
  policy = COACH_POLICY,
): StudioFinding => ({
  id: `P2:${barStart}-${barEnd}`,
  part: "P2",
  partName: "Alto",
  barStart,
  barEnd,
  deviationCents,
  status: deviationCents > 0 ? "sharp" : "flat",
  result: Math.abs(deviationCents) >= policy.wrongNoteCents ? "wrong_note" : deviationCents > 0 ? "sharp" : "flat",
  evidence: { count, unit: "note" },
  tentative: count < policy.minEvidenceNotes,
});

describe("rankFindings", () => {
  it("ranks by size of deviation times evidence notes, the biggest first", () => {
    const small = made(1, 1, 30, 2); // 60
    const big = made(2, 2, 51, 4); // 204
    const mid = made(3, 3, -40, 3); // 120
    expect(rankFindings([small, big, mid]).map((f) => f.barStart)).toEqual([2, 3, 1]);
  });

  it("counts a flat deviation by its size, not its sign", () => {
    expect(rankFindings([made(1, 1, 30, 2), made(2, 2, -45, 2)]).map((f) => f.barStart)).toEqual([2, 1]);
  });

  it("breaks a tie by the earlier bar", () => {
    expect(rankFindings([made(4, 4, 30, 2), made(2, 2, 30, 2)]).map((f) => f.barStart)).toEqual([2, 4]);
  });

  it("puts tentative findings last, whatever their size", () => {
    const tentative = made(1, 1, 90, 1);
    const modest = made(2, 2, 30, 2);
    expect(rankFindings([tentative, modest]).map((f) => f.barStart)).toEqual([2, 1]);
  });

  it("does not change its input", () => {
    const input = [made(1, 1, 30, 2), made(2, 2, 51, 4)];
    rankFindings(input);
    expect(input.map((f) => f.barStart)).toEqual([1, 2]);
  });
});

describe("whereToWork", () => {
  it("keeps only actionable findings, ranked, up to the limit", () => {
    const many = [1, 2, 3, 4, 5].map((bar) => made(bar, bar, 30 + bar, 2));
    const tentative = made(6, 6, 80, 1);
    const picked = whereToWork([...many, tentative]);
    expect(picked).toHaveLength(WHERE_TO_WORK_LIMIT);
    expect(picked.map((f) => f.barStart)).toEqual([5, 4, 3]);
  });

  it("lets a multi-bar run stand for the single bars it covers", () => {
    const run = made(2, 4, 33, 6); // 198
    const picked = whereToWork([made(2, 2, 51, 2), made(3, 3, 30, 2), made(6, 6, 31, 2)], [run]);
    expect(picked.map((f) => `${f.barStart}-${f.barEnd}`)).toEqual(["2-4", "6-6"]);
  });

  it("ignores a tentative or missing run", () => {
    const picked = whereToWork([made(2, 2, 51, 2)], [undefined, made(2, 4, 33, 1)]);
    expect(picked.map((f) => `${f.barStart}-${f.barEnd}`)).toEqual(["2-2"]);
  });

  it("is empty when nothing is actionable", () => {
    expect(whereToWork([made(1, 1, 60, 1)])).toEqual([]);
  });
});
