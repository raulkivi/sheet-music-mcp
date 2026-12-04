import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { BarSummary } from "../practice-coach/history.ts";
import type { SummaryNote, SummaryReport } from "../practice-coach/messages.ts";
import { COACH_POLICY } from "./coachPolicy.ts";
import { coachHeaderView, coachReportView, coachScore, type CoachReportInput } from "./coachView.ts";
import { resumeSummary, updateResume } from "./resume.ts";

const SATB = readFileSync(new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url), "utf8");
const score = coachScore("Ave verum current", SATB);
const part = { id: "P2", name: "Alto" };

const note = (measure: number, beat: number, cents: number | null, status?: string): SummaryNote => ({
  measure,
  beat,
  expected: "B3",
  cents,
  status: status ?? (cents === null ? "no_signal" : Math.abs(cents) <= 25 ? "on_pitch" : cents > 0 ? "sharp" : "flat"),
});

// The mock host's steady take, stopped in bar 3.
const NOTES = [note(1, 1, 4), note(1, 3, -6), note(2, 1, 32), note(2, 3, 70), note(3, 1, -30), note(3, 3, null, "uncertain")];
const POLLED: BarSummary[] = [
  { measure: 1, status: "on_pitch", avgCents: -1, samples: 2, gradedSamples: 2 },
  { measure: 2, status: "sharp", avgCents: 51, samples: 2, gradedSamples: 2 },
  { measure: 3, status: "flat", avgCents: -30, samples: 2, gradedSamples: 1 },
];
const REPORT: SummaryReport = {
  measuresCovered: 3,
  avgCents: 28,
  histogram: { on_pitch: 2, sharp: 2, flat: 1, uncertain: 1, no_signal: 0 },
  highlights: ["sharp on B3 in m.2 (+51 cents avg)"],
  highlightRuns: [{ direction: "sharp", measures: [2, 2], avgCents: 51, notes: 2, pitch: "B3" }],
  notes: NOTES,
  timedOut: false,
};

const input = (patch: Partial<CoachReportInput> = {}): CoachReportInput => ({
  score,
  part,
  report: REPORT,
  bars: POLLED,
  first: 1,
  count: 4,
  policy: COACH_POLICY,
  ...patch,
});

describe("coachHeaderView", () => {
  it("leads with the library name and explains the printed title", () => {
    expect(coachHeaderView({ score, partName: "Alto", measureCount: 4 })).toMatchObject({
      title: "Ave verum current",
      subtitle: "Printed title: Practice SATB",
    });
  });

  it("shows the marked tempo of the practiced bars and names a change inside them", () => {
    expect(coachHeaderView({ score, partName: "Alto", measureCount: 4 }).sessionLabel).toBe(
      "Alto · 4 bars · quarter = 90, then 120 from bar 3",
    );
    expect(coachHeaderView({ score, partName: "Alto", measureCount: 2, range: [1, 2] }).sessionLabel).toBe(
      "Alto · 2 bars · quarter = 90",
    );
    expect(coachHeaderView({ score, partName: "Alto", measureCount: 2, range: [3, 4] }).sessionLabel).toBe(
      "Alto · 2 bars · quarter = 120",
    );
  });

  it("leaves out what it does not know", () => {
    expect(coachHeaderView({})).toEqual({ title: "", subtitle: null, sessionLabel: "" });
    expect(coachHeaderView({ score: coachScore("Plain", "<score-partwise/>"), partName: "Alto" })).toEqual({
      title: "Plain",
      subtitle: null,
      sessionLabel: "Alto",
    });
  });
});

describe("coachReportView: the take measure", () => {
  it("leads with the share of notes on pitch and says what it counts", () => {
    const view = coachReportView(input());
    expect(view.measure).toEqual({ percent: 40, onPitch: 2, graded: 5 });
    expect(view.summary).toBe("40 % of notes on pitch (2 of 5 graded notes within 25 cents)");
  });

  it("says when nothing was graded", () => {
    const view = coachReportView(input({ report: { ...REPORT, notes: [note(1, 1, null, "uncertain")] } }));
    expect(view.measure.percent).toBeNull();
    expect(view.summary).toBe("Nothing was graded in this take.");
  });

  it("is the same number the library shows for the last take", () => {
    const view = coachReportView(input());
    const resume = resumeSummary(updateResume([], "ave", { partName: "Alto", takeOnPitch: view.measure.percent })[0]);
    expect(resume).toBe("Alto · last take 40 % on pitch");
    expect(view.summary.startsWith("40 % of notes on pitch")).toBe(true);
  });

  it("counts notes by result from the per-note results", () => {
    expect(coachReportView(input()).histogram).toEqual({ on_pitch: 2, sharp: 2, flat: 1, uncertain: 1, no_signal: 0 });
  });

  it("keeps the take coverage line", () => {
    expect(coachReportView(input()).coverage).toBe("Graded bars 1–3 of 4 · stopped early at bar 3 (bar 4 not reached)");
  });
});

describe("coachReportView: bars", () => {
  it("labels every bar's cents as a bar average and gives the note count", () => {
    expect(coachReportView(input()).bars).toEqual([
      { measure: 1, label: "On pitch", detail: "bar average −1 cent · 2 notes", tone: "ok", tentative: false },
      { measure: 2, label: "Possibly wrong note", detail: "bar average +51 cents · 2 notes", tone: "danger", tentative: false },
      { measure: 3, label: "Possibly flat", detail: "bar average −30 cents · 1 note", tone: "neutral", tentative: true },
    ]);
  });
});

describe("coachReportView: findings", () => {
  it("puts the actionable finding first and shows a tentative one in a neutral tone", () => {
    const [first, second] = coachReportView(input()).findings;
    expect(first).toMatchObject({
      title: "Alto, bar 2",
      detail: "Possibly wrong note · sang about C4, expected B3 · bar average +51 cents · based on 2 notes",
      tone: "danger",
      tentative: false,
    });
    expect(second).toMatchObject({
      title: "Alto, bar 3",
      detail: "Possibly flat · bar average −30 cents · based on 1 note, too few to be sure",
      tone: "neutral",
      tentative: true,
    });
  });

  it("carries no actions in the details: the actions live on Where to work", () => {
    expect(coachReportView(input()).findings.flatMap((view) => view.actions)).toEqual([]);
  });

  it("never shows a confidence percentage", () => {
    expect(JSON.stringify(coachReportView(input()))).not.toMatch(/confidence/i);
  });

  it("makes no finding without a part", () => {
    expect(coachReportView(input({ part: undefined })).findings).toEqual([]);
  });
});

describe("coachReportView: where to work", () => {
  it("lists the actionable findings, ranked, each with its actions", () => {
    const { workItems } = coachReportView(input());
    expect(workItems.map((item) => item.title)).toEqual(["Alto, bar 2"]);
    expect(workItems[0]?.actions.map((action) => action.label)).toEqual([
      "Loop this bar",
      "Slow to 65 % of quarter = 90",
    ]);
  });

  it("lets the server's multi-bar run stand for the bars it covers", () => {
    const report: SummaryReport = {
      ...REPORT,
      highlights: ["sharp in m.2-3"],
      highlightRuns: [{ direction: "sharp", measures: [2, 3], avgCents: 40, notes: 4 }],
    };
    expect(coachReportView(input({ report })).workItems.map((item) => item.title)).toEqual(["Alto, bars 2–3"]);
  });

  it("is empty when every finding is below the evidence minimum", () => {
    const view = coachReportView(input({ policy: { ...COACH_POLICY, minEvidenceNotes: 3 } }));
    expect(view.workItems).toEqual([]);
  });

  it("builds the rows of an unchosen part from the run, with the findings' words and formats", () => {
    const view = coachReportView(input({ part: undefined }));
    expect(view.workItems).toEqual([]);
    expect(view.unattributed).toEqual([
      {
        title: "Bar 2",
        detail: "Possibly wrong note · sang about C4, expected B3 · bar average +51 cents · based on 2 notes",
        tone: "danger",
      },
    ]);
  });

  it("names the pitch of a sharp or flat run, bars as a range, with the minus sign", () => {
    const report: SummaryReport = {
      ...REPORT,
      highlights: ["flat on G3 in m.3-4 (-33 cents avg)"],
      highlightRuns: [{ direction: "flat", measures: [3, 4], avgCents: -33, notes: 3, pitch: "G3" }],
    };
    expect(coachReportView(input({ part: undefined, report })).unattributed).toEqual([
      { title: "Bars 3–4", detail: "Flat on G3 · average −33 cents over bars 3–4 · based on 3 notes", tone: "warn" },
    ]);
  });

  it("falls back to the server's words for a highlight it cannot read as a run", () => {
    const report: SummaryReport = { ...REPORT, highlights: ["odd words"], highlightRuns: [undefined] };
    expect(coachReportView(input({ part: undefined, report })).unattributed).toEqual([
      { title: "", detail: "odd words", tone: "neutral" },
    ]);
  });

  it("shows no unattributed rows once a part is chosen", () => {
    expect(coachReportView(input()).unattributed).toEqual([]);
  });

  it("says which pitch a multi-note bar's worst possibly wrong note was nearest", () => {
    const report: SummaryReport = { ...REPORT, highlightRuns: [], highlights: [] };
    const bar2 = coachReportView(input({ report })).findings.find((view) => view.finding.barStart === 2);
    expect(bar2?.detail).toContain("sang about C4, expected B3");
  });

  it("names no nearest pitch for a plain sharp or flat bar", () => {
    const bar3 = coachReportView(input()).findings.find((view) => view.finding.barStart === 3);
    expect(bar3?.detail).not.toContain("sang about");
  });

  it("gives tentative findings no actions: they only show in the details", () => {
    const tentative = coachReportView(input()).findings.find((view) => view.tentative);
    expect(tentative?.actions).toEqual([]);
  });

  it("offers the top finding as the primary action", () => {
    expect(coachReportView(input()).primary).toMatchObject({ kind: "loop", name: "Loop bar 2" });
    expect(coachReportView(input({ part: undefined })).primary).toMatchObject({ kind: "again" });
  });
});

describe("coachReportView: score marks (COACH-07)", () => {
  it("marks each graded or not-sure note of the part and shades the bars with nothing graded", () => {
    const { marks } = coachReportView(input());
    expect(marks.notes.map((mark) => [mark.id, mark.result, mark.noteIndex])).toEqual([
      ["m1b1", "on_pitch", 0],
      ["m1b3", "on_pitch", 0],
      ["m2b1", "sharp", 0],
      ["m2b3", "wrong_note", 0],
      ["m3b1", "flat", 0],
      ["m3b3", "uncertain", 0],
    ]);
    expect(marks.shaded).toEqual([4]);
  });

  it("agrees with the bar results: a bar with a possibly wrong note says so", () => {
    const view = coachReportView(input());
    const wrongBars = new Set(view.marks.notes.filter((mark) => mark.result === "wrong_note").map((mark) => mark.measure));
    for (const bar of view.bars) {
      expect(bar.label === "Possibly wrong note").toBe(wrongBars.has(bar.measure));
    }
  });

  it("marks nothing without a chosen part", () => {
    expect(coachReportView(input({ part: undefined })).marks).toEqual({ notes: [], shaded: [] });
  });

  it("shades from the polled bars when the server sends no per-note results", () => {
    const report = { ...REPORT };
    delete report.notes;
    const { marks } = coachReportView(input({ report }));
    expect(marks).toEqual({ notes: [], shaded: [4] });
  });
});
