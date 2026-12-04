// The Coach view model (COACH-01, -02, -04, -05, -07; Coach decision Q7): every string and tone the
// Coach shows for the score heading and the take report, and the marks it puts on the score, built
// once from pure inputs. The desktop and phone layouts both render this; StudioCoachUi only puts it
// in the DOM.

import { formatPercent } from "@sheet-music-mcp/ui-kit/format";
import { listParts } from "@sheet-music-mcp/ui-kit/score/parts";
import { reportHistogram } from "../practice-coach/histogram.ts";
import type { BarSummary } from "../practice-coach/history.ts";
import type { SummaryReport } from "../practice-coach/messages.ts";
import type { Tone } from "../practice-coach/status.ts";
import type { CoachPolicy } from "./coachPolicy.ts";
import type { BarRange } from "./contextBar.ts";
import {
  barResults,
  barSpan,
  evidenceCount,
  findingActions,
  findingDetail,
  highlightFindings,
  rankFindings,
  resultLabel,
  runFinding,
  averagePhrase,
  studioFindings,
  takeMeasure,
  whereToWork,
  type BarResult,
  type BarResultKind,
  type FindingAction,
  type StudioFinding,
  type TakeMeasure,
} from "./findings.ts";
import { noteAnnotations, partLayout, shadedBars, type NoteAnnotation, type PartLayout } from "./noteAnnotations.ts";
import { primaryAction, type PrimaryAction } from "./primaryAction.ts";
import { musicXmlTitle, scoreTitle, type ScoreTitle } from "./scoreTitle.ts";
import { takeCoverage } from "./takeCoverage.ts";
import { effectiveTempo, tempoHeader, tempoMarks, type TempoMark } from "./tempoMarks.ts";

/** What the Coach needs from the score itself, read once per score. */
export interface CoachScore {
  title: ScoreTitle;
  marks: TempoMark[];
  /** Each part's bars and drawn notes, by part id, to place note marks; absent when not read. */
  parts?: Readonly<Record<string, PartLayout>>;
}

export function coachScore(libraryName: string | undefined, xml: string): CoachScore {
  const parts = Object.fromEntries(listParts(xml).map((part) => [part.id, partLayout(xml, part.id)]));
  return { title: scoreTitle(libraryName, musicXmlTitle(xml)), marks: tempoMarks(xml), parts };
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

/** A "Where to work" row that names no part: "Bar 2" and its detail; no title for server prose. */
export interface UnattributedRow {
  title: string;
  detail: string;
  tone: Tone;
}

export interface CoachReportView {
  measure: TakeMeasure;
  /** "40 % of notes on pitch (2 of 5 graded notes within 25 cents)". */
  summary: string;
  coverage: string;
  bars: BarView[];
  /** Notes by result, for the histogram. */
  histogram: Record<string, number>;
  /** "Where to work": the short ranked list of actionable findings, each with its actions. */
  workItems: FindingView[];
  /** pitch-mcp's runs when no part is chosen, in the findings' words; shown without actions. */
  unattributed: UnattributedRow[];
  /** Every finding, ranked, tentative ones last in a neutral tone; no actions (the "Details"). */
  findings: FindingView[];
  /** The one filled button once the report is showing. */
  primary: PrimaryAction;
  /** What the score shows of the take: a mark per note heard, and the bars with nothing graded. */
  marks: { notes: NoteAnnotation[]; shaded: number[] };
}

export function coachReportView(input: CoachReportInput): CoachReportView {
  const { report, policy, part } = input;
  const marks = input.score?.marks ?? [];
  const measure = takeMeasure(report, policy);
  const bars = barResults({ ...(report.notes === undefined ? {} : { notes: report.notes }), bars: input.bars }, policy);
  const barFindings = rankFindings(studioFindings(part, bars));
  const runs = highlightFindings(part, report.highlightRuns ?? [], policy);
  const work = whereToWork(barFindings, runs);
  return {
    measure,
    summary: summaryText(measure, policy),
    coverage: takeCoverage({ first: input.first, count: input.count, bars: input.bars }).text,
    bars: bars.map(barView),
    histogram: reportHistogram(report, policy.onPitchCents),
    workItems: work.map((finding) => findingView(finding, marks, true)),
    unattributed: part === undefined ? unattributedRows(report, policy) : [],
    findings: barFindings.map((finding) => findingView(finding, marks, false)),
    primary: primaryAction("report", work),
    marks: scoreMarks(input, bars),
  };
}

/** The part's notes as marks (COACH-07); a bar is graded when one of its notes was. */
function scoreMarks(input: CoachReportInput, bars: readonly BarResult[]): CoachReportView["marks"] {
  const { part, report, policy } = input;
  if (part === undefined) return { notes: [], shaded: [] };
  const layout = input.score?.parts?.[part.id];
  const notes = noteAnnotations(report, layout, policy);
  const graded = report.notes === undefined
    ? bars.filter((bar) => bar.avgCents !== null).map((bar) => bar.measure)
    : notes.filter((mark) => mark.cents !== null).map((mark) => mark.measure);
  return { notes, shaded: layout === undefined ? [] : shadedBars(layout.bars, graded) };
}

function findingView(finding: StudioFinding, marks: readonly TempoMark[], withActions: boolean): FindingView {
  return {
    finding,
    title: findingTitle(finding),
    detail: findingDetail(finding),
    tone: tone(finding.result, finding.tentative),
    tentative: finding.tentative,
    // A tentative finding is not actionable (COACH-04), and the details carry no buttons.
    actions: withActions && !finding.tentative ? findingActions(finding, marks) : [],
  };
}

/** Rows for the runs of a take with no part chosen; an unreadable highlight keeps the server's words. */
function unattributedRows(report: SummaryReport, policy: CoachPolicy): UnattributedRow[] {
  return report.highlights.map((text, index): UnattributedRow => {
    const run = report.highlightRuns?.[index];
    if (run === undefined) return { title: "", detail: text, tone: "neutral" };
    const finding = runFinding({ id: "", name: "" }, run, policy);
    const span = barSpan(finding);
    return {
      title: span.charAt(0).toUpperCase() + span.slice(1),
      detail: findingDetail(finding),
      tone: tone(finding.result, finding.tentative),
    };
  });
}

function summaryText(measure: TakeMeasure, policy: CoachPolicy): string {
  if (measure.percent === null) return "Nothing was graded in this take.";
  const notes = measure.graded === 1 ? "note" : "notes";
  return (
    `${formatPercent(measure.percent)} of notes on pitch ` +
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

const findingTitle = (finding: StudioFinding): string => `${finding.partName}, ${barSpan(finding)}`;
