// The Coach view model (COACH-01, -02, -04, -05; Coach decision Q7): every string and tone the
// Coach shows for the score heading and the take report, built once from pure inputs. The desktop
// and phone layouts both render this; StudioCoachUi only puts it in the DOM.

import type { BarSummary } from "../practice-coach/history.ts";
import type { SummaryReport } from "../practice-coach/messages.ts";
import type { Tone } from "../practice-coach/status.ts";
import type { CoachPolicy } from "./coachPolicy.ts";
import type { BarRange } from "./contextBar.ts";
import {
  averagePhrase,
  barResults,
  evidenceCount,
  evidenceText,
  findingActions,
  highlightFindings,
  resultLabel,
  runEvidence,
  studioFindings,
  takeMeasure,
  type BarResult,
  type BarResultKind,
  type FindingAction,
  type StudioFinding,
  type TakeMeasure,
} from "./findings.ts";
import { musicXmlTitle, scoreTitle, type ScoreTitle } from "./scoreTitle.ts";
import { takeCoverage } from "./takeCoverage.ts";
import { effectiveTempo, tempoHeader, tempoMarks, type TempoMark } from "./tempoMarks.ts";

/** What the Coach needs from the score itself, read once per score. */
export interface CoachScore {
  title: ScoreTitle;
  marks: TempoMark[];
}

export function coachScore(libraryName: string | undefined, xml: string): CoachScore {
  return { title: scoreTitle(libraryName, musicXmlTitle(xml)), marks: tempoMarks(xml) };
}

export interface CoachHeaderInput {
  score?: CoachScore;
  partName?: string;
  /** Bars in the session, when the server said. */
  measureCount?: number;
  /** The practiced bars; undefined for the whole score. */
  range?: BarRange;
}

export interface CoachHeaderView {
  title: string;
  /** "Printed title: Practice SATB", when the score's own title differs from the library name. */
  subtitle: string | null;
  /** "Alto · 4 bars · quarter = 90, then 120 from bar 3". */
  sessionLabel: string;
}

export function coachHeaderView(input: CoachHeaderInput): CoachHeaderView {
  const { score, partName, measureCount, range } = input;
  const tempo = score === undefined ? null : tempoHeader(effectiveTempo(score.marks, range));
  const pieces = [
    partName,
    measureCount === undefined ? undefined : `${measureCount} ${measureCount === 1 ? "bar" : "bars"}`,
    tempo ?? undefined,
  ];
  return {
    title: score?.title.title ?? "",
    subtitle: score?.title.subtitle == null ? null : `Printed title: ${score.title.subtitle}`,
    sessionLabel: pieces.filter((piece): piece is string => piece !== undefined && piece !== "").join(" · "),
  };
}

export interface CoachReportInput {
  score?: CoachScore;
  part?: { id: string; name: string };
  report: SummaryReport;
  /** Per-bar summaries the page polled: the bars the singer reached. */
  bars: readonly BarSummary[];
  /** First printed bar practiced. */
  first: number;
  /** Bars in the session, when the server said. */
  count?: number;
  policy: CoachPolicy;
}

export interface BarView {
  measure: number;
  label: string;
  /** "bar average +51 cents · 2 notes"; null for a bar with nothing graded. */
  detail: string | null;
  tone: Tone;
  tentative: boolean;
}

export interface FindingView {
  finding: StudioFinding;
  /** "Alto, bar 2". */
  title: string;
  /** "Possibly wrong note · bar average +51 cents · based on 2 notes". */
  detail: string;
  tone: Tone;
  tentative: boolean;
  actions: FindingAction[];
}

export interface HighlightView {
  /** pitch-mcp's own words for the run. */
  text: string;
  /** "Alto, bars 2–4"; null when no part is chosen. */
  title: string | null;
  finding: StudioFinding | undefined;
  actions: FindingAction[];
}

export interface CoachReportView {
  measure: TakeMeasure;
  /** "40 % of notes on pitch (2 of 5 graded notes within 25 cents)". */
  summary: string;
  coverage: string;
  bars: BarView[];
  /** Notes by result, for the histogram. */
  histogram: Record<string, number>;
  /** "Where to work": the runs with enough evidence. */
  highlights: HighlightView[];
  /** Actionable findings first; tentative ones after, in a neutral tone. */
  findings: FindingView[];
}

export function coachReportView(input: CoachReportInput): CoachReportView {
  const { report, policy, part } = input;
  const marks = input.score?.marks ?? [];
  const measure = takeMeasure(report, policy);
  const bars = barResults({ ...(report.notes === undefined ? {} : { notes: report.notes }), bars: input.bars }, policy);
  return {
    measure,
    summary: summaryText(measure, policy),
    coverage: takeCoverage({ first: input.first, count: input.count, bars: input.bars }).text,
    bars: bars.map(barView),
    histogram: report.notes === undefined ? report.histogram : histogram(report.notes, policy),
    highlights: highlightViews(input, marks),
    findings: studioFindings(part, bars).map((finding) => ({
      finding,
      title: findingTitle(finding),
      detail: [
        resultLabel(finding.result, finding.tentative),
        averagePhrase(finding),
        evidenceText(finding.evidence, finding.tentative),
      ].join(" · "),
      tone: tone(finding.result, finding.tentative),
      tentative: finding.tentative,
      actions: findingActions(finding, marks),
    })),
  };
}

function summaryText(measure: TakeMeasure, policy: CoachPolicy): string {
  if (measure.percent === null) return "Nothing was graded in this take.";
  const notes = measure.graded === 1 ? "note" : "notes";
  return (
    `${measure.percent} % of notes on pitch ` +
    `(${measure.onPitch} of ${measure.graded} graded ${notes} within ${policy.onPitchCents} cents)`
  );
}

function barView(bar: BarResult): BarView {
  return {
    measure: bar.measure,
    label: resultLabel(bar.result, bar.tentative),
    detail: bar.avgCents === null
      ? null
      : `${averagePhrase({ barStart: bar.measure, barEnd: bar.measure, deviationCents: bar.avgCents })} · ` +
        evidenceCount(bar.evidence),
    tone: tone(bar.result, bar.tentative),
    tentative: bar.tentative,
  };
}

const TONES: Record<BarResultKind, Tone> = {
  on_pitch: "ok",
  sharp: "warn",
  flat: "warn",
  wrong_note: "danger",
  uncertain: "neutral",
  no_signal: "muted",
};

/** A tentative result is never red or amber: it is neutral. */
const tone = (result: BarResultKind, tentative: boolean): Tone => (tentative ? "neutral" : TONES[result]);

function histogram(notes: NonNullable<SummaryReport["notes"]>, policy: CoachPolicy): Record<string, number> {
  const counts: Record<string, number> = { on_pitch: 0, sharp: 0, flat: 0, uncertain: 0, no_signal: 0 };
  for (const note of notes) {
    const state = note.cents === null
      ? note.status === "uncertain" ? "uncertain" : "no_signal"
      : Math.abs(note.cents) <= policy.onPitchCents ? "on_pitch" : note.cents > 0 ? "sharp" : "flat";
    counts[state] = (counts[state] ?? 0) + 1;
  }
  return counts;
}

function highlightViews(input: CoachReportInput, marks: readonly TempoMark[]): HighlightView[] {
  const { report, part, policy } = input;
  const runs = report.highlightRuns ?? [];
  const findings = highlightFindings(part, runs, policy);
  return report.highlights.flatMap((text, index): HighlightView[] => {
    const run = runs[index];
    if (run !== undefined && runEvidence(run, policy).tentative) return [];
    const finding = findings[index];
    return [{
      text,
      title: finding === undefined ? null : highlightTitle(finding),
      finding,
      actions: finding === undefined ? [] : findingActions(finding, marks),
    }];
  });
}

const findingTitle = (finding: StudioFinding): string =>
  `${finding.partName}, bar ${finding.barStart}` + (finding.barEnd === finding.barStart ? "" : `–${finding.barEnd}`);

const highlightTitle = (finding: StudioFinding): string =>
  `${finding.partName}, ` +
  (finding.barEnd === finding.barStart ? `bar ${finding.barStart}` : `bars ${finding.barStart}–${finding.barEnd}`);
