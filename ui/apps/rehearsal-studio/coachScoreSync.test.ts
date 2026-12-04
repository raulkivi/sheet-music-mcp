import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { BarSummary } from "../practice-coach/history.ts";
import type { SummaryNote, SummaryReport } from "../practice-coach/messages.ts";
import type { ScoreAnnotator, ScoreMark } from "../practice-coach/scoreAnnotator.ts";
import { COACH_POLICY } from "./coachPolicy.ts";
import { CoachScoreSync, type FindingSelectionUi } from "./coachScoreSync.ts";
import { coachReportView, coachScore, type CoachReportView } from "./coachView.ts";

/** Records what the Coach asked of the score; `pick` plays the singer clicking a mark. */
class FakeStage implements ScoreAnnotator {
  calls: unknown[][] = [];
  private listener: ((id: string) => void) | undefined;
  emphasizePart(partId: string | null) { this.calls.push(["emphasizePart", partId]); }
  annotate(marks: readonly ScoreMark[], shaded: readonly number[]) { this.calls.push(["annotate", marks.map((m) => m.id), [...shaded]]); }
  clearMarks() { this.calls.push(["clearMarks"]); }
  showBar(range: readonly [number, number] | null) { this.calls.push(["showBar", range === null ? null : [...range]]); }
  selectMark(id: string | null) { this.calls.push(["selectMark", id]); }
  onMarkSelected(listener: (id: string) => void) { this.listener = listener; }
  pick(id: string) { this.listener?.(id); }
}

class FakeUi implements FindingSelectionUi {
  selected: (string | null)[] = [];
  readouts: (string | null)[] = [];
  selectFinding(id: string | null) { this.selected.push(id); }
  showNoteReadout(text: string | null) { this.readouts.push(text); }
}

const SATB = readFileSync(new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url), "utf8");
const score = coachScore("Ave verum current", SATB);
const part = { id: "P2", name: "Alto" };

const note = (measure: number, beat: number, cents: number | null, status: string): SummaryNote => ({
  measure,
  beat,
  expected: "B3",
  cents,
  status,
});

const bar = (measure: number, avgCents: number | null): BarSummary => ({
  measure,
  status: avgCents === null ? "uncertain" : "sharp",
  avgCents,
  samples: 2,
  gradedSamples: 2,
});

function view(notes: SummaryNote[], runs: SummaryReport["highlightRuns"] = []): CoachReportView {
  return coachReportView({
    score,
    part,
    report: {
      measuresCovered: 3,
      avgCents: 28,
      histogram: {},
      highlights: [],
      highlightRuns: runs,
      notes,
      timedOut: false,
    },
    bars: [bar(1, 4), bar(2, 51), bar(3, -30)],
    first: 1,
    count: 4,
    policy: COACH_POLICY,
  });
}

// The steady take stopped in bar 4: bar 2 is the one actionable finding, bar 3 a tentative one.
const STEADY = view([
  note(1, 1, 4, "on_pitch"),
  note(2, 1, 32, "sharp"),
  note(2, 3, 70, "sharp"),
  note(3, 1, -30, "flat"),
  note(3, 3, null, "uncertain"),
]);

function sync(model: CoachReportView = STEADY) {
  const stage = new FakeStage();
  const ui = new FakeUi();
  const coach = new CoachScoreSync(stage, ui);
  coach.showReport(model);
  return { coach, stage, ui };
}

describe("CoachScoreSync.showReport", () => {
  it("marks the take's notes on the score and shades the bars nobody graded", () => {
    const { stage } = sync();
    expect(stage.calls).toContainEqual(["annotate", ["m1b1", "m2b1", "m2b3", "m3b1", "m3b3"], [4]]);
  });

  it("starts with nothing selected", () => {
    const { stage, ui } = sync();
    expect(ui.selected.at(-1)).toBeNull();
    expect(stage.calls).toContainEqual(["showBar", null]);
  });
});

describe("selecting a finding", () => {
  it("asks the stage to show the finding's bar and marks the finding as selected", () => {
    const { coach, stage, ui } = sync();
    stage.calls = [];
    coach.selectFinding(STEADY.workItems[0]!.finding.id);
    expect(stage.calls).toEqual([["selectMark", null], ["showBar", [2, 2]]]);
    expect(ui.selected.at(-1)).toBe("P2:2");
  });

  it("shows every bar of a run", () => {
    const wide = view(
      [note(2, 1, 30, "sharp"), note(3, 1, 28, "sharp"), note(4, 1, 40, "sharp")],
      [{ direction: "sharp", measures: [2, 4], avgCents: 33, notes: 3 }],
    );
    const { coach, stage } = sync(wide);
    coach.selectFinding("P2:2-4");
    expect(stage.calls.at(-1)).toEqual(["showBar", [2, 4]]);
  });

  it("selects a finding that is only in the details", () => {
    const { coach, stage, ui } = sync();
    coach.selectFinding("P2:3");
    expect(stage.calls.at(-1)).toEqual(["showBar", [3, 3]]);
    expect(ui.selected.at(-1)).toBe("P2:3");
  });

  it("ignores a finding the report does not have", () => {
    const { coach, stage, ui } = sync();
    const calls = stage.calls.length;
    coach.selectFinding("P2:9");
    expect(stage.calls.length).toBe(calls);
    expect(ui.selected.at(-1)).toBeNull();
  });
});

describe("selecting a marked note", () => {
  it("selects the note's finding, shows its bar and says what was sung", () => {
    const { stage, ui } = sync();
    stage.pick("m2b3");
    expect(ui.selected.at(-1)).toBe("P2:2");
    expect(stage.calls.slice(-2)).toEqual([["showBar", [2, 2]], ["selectMark", "m2b3"]]);
    expect(ui.readouts.at(-1)).toBe("Bar 2 · beat 3 · expected B3 · sung +70 cents, about C4 (possibly wrong note)");
  });

  it("prefers the finding in Where to work over the bar's detail", () => {
    const wide = view(
      [note(2, 1, 30, "sharp"), note(2, 3, 34, "sharp"), note(3, 1, 28, "sharp"), note(4, 1, 40, "sharp")],
      [{ direction: "sharp", measures: [2, 4], avgCents: 33, notes: 4 }],
    );
    const { stage, ui } = sync(wide);
    stage.pick("m3b1");
    expect(ui.selected.at(-1)).toBe("P2:2-4");
  });

  it("clears the finding selection for a note no finding covers", () => {
    const { coach, stage, ui } = sync();
    coach.selectFinding("P2:2");
    stage.pick("m1b1");
    expect(ui.selected.at(-1)).toBeNull();
    expect(stage.calls.at(-1)).toEqual(["selectMark", "m1b1"]);
    expect(ui.readouts.at(-1)).toBe("Bar 1 · beat 1 · expected B3 · sung +4 cents (on pitch)");
  });

  it("ignores a mark of an earlier take", () => {
    const { coach, stage, ui } = sync();
    coach.clear();
    const selected = ui.selected.length;
    stage.pick("m2b3");
    expect(ui.selected.length).toBe(selected);
  });
});

describe("CoachScoreSync.clear", () => {
  it("drops the marks, the selection and the note readout", () => {
    const { coach, stage, ui } = sync();
    coach.selectFinding("P2:2");
    coach.clear();
    expect(stage.calls.at(-1)).toEqual(["clearMarks"]);
    expect(ui.selected.at(-1)).toBeNull();
    expect(ui.readouts.at(-1)).toBeNull();
  });
});

describe("CoachScoreSync.emphasizePart", () => {
  it("asks the stage to emphasize the active part", () => {
    const { coach, stage } = sync();
    coach.emphasizePart("P2");
    expect(stage.calls.at(-1)).toEqual(["emphasizePart", "P2"]);
  });
});
