// The Coach's take measure, bar results, findings and their actions (COACH-01, -02, -04). Pure: no
// DOM. Every threshold comes from the injected CoachPolicy; the cents come from pitch-mcp's per-note
// results (the median of each note's stable middle), else from the bars the page polled.

import { formatSignedCents } from "@sheet-music-mcp/ui-kit/format";
import type { BarSummary } from "../practice-coach/history.ts";
import type { HighlightRun, SummaryNote } from "../practice-coach/messages.ts";
import { classifyCents, isTentative, type CoachPolicy, type PitchResult } from "./coachPolicy.ts";
import type { HandoffPayload } from "./handoffs.ts";
import { nearestPitchPhrase } from "./nearestPitch.ts";
import { effectiveTempo, practiceTempo, type TempoMark } from "./tempoMarks.ts";

/** What a figure rests on: graded notes, or polled samples from a server without per-note results. */
export interface Evidence {
  count: number;
  unit: "note" | "sample";
}

/** The take measure (Coach decision Q1): the share of graded notes on pitch. */
export interface TakeMeasure {
  /** Whole percent; null, not 0, when no note was graded. */
  percent: number | null;
  onPitch: number;
  graded: number;
}

const GRADED = ["on_pitch", "sharp", "flat"];

export function takeMeasure(
  take: { notes?: readonly SummaryNote[]; histogram: Readonly<Record<string, number>> },
  policy: CoachPolicy,
): TakeMeasure {
  let onPitch: number;
  let graded: number;
  if (take.notes === undefined) {
    onPitch = take.histogram.on_pitch ?? 0;
    graded = GRADED.reduce((sum, status) => sum + (take.histogram[status] ?? 0), 0);
  } else {
    const cents = gradedCents(take.notes);
    onPitch = cents.filter((value) => Math.abs(value) <= policy.onPitchCents).length;
    graded = cents.length;
  }
  return { percent: graded === 0 ? null : Math.round((onPitch / graded) * 100), onPitch, graded };
}

export type BarResultKind = PitchResult | "uncertain" | "no_signal";

export interface BarResult {
  measure: number;
  result: BarResultKind;
  /** Signed mean of the bar's graded notes (or samples), whole cents; null when none was graded. */
  avgCents: number | null;
  evidence: Evidence;
  /** An off-pitch result on too little evidence. */
  tentative: boolean;
  /** The note furthest off, for a possibly wrong note. */
  wrongNote?: WrongNote;
}

/** The note a possibly-wrong-note result stands for: what was written and how far the singer was off. */
export interface WrongNote {
  expected: string;
  cents: number;
}

/** One result per bar reached, in bar order. */
export function barResults(
  take: { notes?: readonly SummaryNote[]; bars: readonly BarSummary[] },
  policy: CoachPolicy,
): BarResult[] {
  const results = take.notes === undefined
    ? take.bars.map((bar) => fromPolledBar(bar, policy))
    : fromNotes(take.notes, take.bars, policy);
  return results.sort((a, b) => a.measure - b.measure);
}

function fromNotes(notes: readonly SummaryNote[], bars: readonly BarSummary[], policy: CoachPolicy): BarResult[] {
  const byMeasure = new Map<number, SummaryNote[]>();
  for (const note of notes) {
    const group = byMeasure.get(note.measure);
    if (group) group.push(note);
    else byMeasure.set(note.measure, [note]);
  }
  const results = [...byMeasure].map(([measure, group]): BarResult => {
    const cents = gradedCents(group);
    if (cents.length === 0) {
      const result = group.some((note) => note.status === "uncertain") ? "uncertain" : "no_signal";
      return ungraded(measure, result, "note");
    }
    const avgCents = Math.round(cents.reduce((sum, value) => sum + value, 0) / cents.length);
    // A single note at the wrong-note distance makes the bar a possible wrong note.
    const result = cents.some((value) => Math.abs(value) >= policy.wrongNoteCents)
      ? "wrong_note"
      : classifyCents(avgCents, policy);
    const bar = graded(measure, result, avgCents, { count: cents.length, unit: "note" }, policy);
    const wrongNote = result === "wrong_note" ? furthestNote(group) : undefined;
    return wrongNote === undefined ? bar : { ...bar, wrongNote };
  });
  // Bars the page saw but the server has no note for: silence is never in the server's history.
  for (const bar of bars) {
    if (byMeasure.has(bar.measure)) continue;
    results.push(ungraded(bar.measure, bar.status === "no_signal" ? "no_signal" : "uncertain", "note"));
  }
  return results;
}

function fromPolledBar(bar: BarSummary, policy: CoachPolicy): BarResult {
  if (bar.avgCents === null) {
    return ungraded(bar.measure, bar.status === "uncertain" ? "uncertain" : "no_signal", "sample");
  }
  const evidence: Evidence = { count: bar.gradedSamples ?? bar.samples, unit: "sample" };
  return graded(bar.measure, classifyCents(bar.avgCents, policy), bar.avgCents, evidence, policy);
}

const ungraded = (measure: number, result: BarResultKind, unit: Evidence["unit"]): BarResult => ({
  measure,
  result,
  avgCents: null,
  evidence: { count: 0, unit },
  tentative: false,
});

function graded(
  measure: number,
  result: PitchResult,
  avgCents: number,
  evidence: Evidence,
  policy: CoachPolicy,
): BarResult {
  return { measure, result, avgCents, evidence, tentative: result !== "on_pitch" && isTentative(evidence.count, policy) };
}

function furthestNote(notes: readonly SummaryNote[]): WrongNote | undefined {
  let furthest: WrongNote | undefined;
  for (const note of notes) {
    if (note.cents === null || note.expected === "") continue;
    if (furthest === undefined || Math.abs(note.cents) > Math.abs(furthest.cents)) {
      furthest = { expected: note.expected, cents: note.cents };
    }
  }
  return furthest;
}

function gradedCents(notes: readonly SummaryNote[]): number[] {
  return notes.flatMap((note) => (note.cents === null ? [] : [note.cents]));
}

export interface StudioFinding {
  id: string;
  part: string;
  partName: string;
  barStart: number;
  barEnd: number;
  /** Signed mean over the graded notes of these bars, whole cents. */
  deviationCents: number;
  /** Direction of the deviation. */
  status: "sharp" | "flat";
  result: "sharp" | "flat" | "wrong_note";
  evidence: Evidence;
  /** Too little evidence: shown neutral, never the main next step. */
  tentative: boolean;
  /** The expected pitch of a run on one pitch ("G3"). */
  pitch?: string;
  /** For a possibly wrong note: the note to name the nearest pitch from. */
  wrongNote?: WrongNote;
}

/** A finding per off-pitch bar; findings with enough evidence come first. */
export function studioFindings(
  part: { id: string; name: string } | undefined,
  bars: readonly BarResult[],
): StudioFinding[] {
  if (part === undefined) return [];
  const findings = bars.flatMap((bar): StudioFinding[] => {
    if (bar.avgCents === null || (bar.result !== "sharp" && bar.result !== "flat" && bar.result !== "wrong_note")) {
      return [];
    }
    return [{
      id: `${part.id}:${bar.measure}`,
      part: part.id,
      partName: part.name,
      barStart: bar.measure,
      barEnd: bar.measure,
      deviationCents: bar.avgCents,
      status: bar.avgCents > 0 ? "sharp" : "flat",
      result: bar.result,
      evidence: bar.evidence,
      tentative: bar.tentative,
      ...(bar.result === "wrong_note" && bar.wrongNote !== undefined ? { wrongNote: bar.wrongNote } : {}),
    }];
  });
  return [...findings.filter((finding) => !finding.tentative), ...findings.filter((finding) => finding.tentative)];
}

/** "Where to work" stays short: the biggest problems first; the rest are in the details. */
export const WHERE_TO_WORK_LIMIT = 3;

/** How much a finding matters: how far off it is, times how many notes say so. */
const weight = (finding: StudioFinding): number => Math.abs(finding.deviationCents) * finding.evidence.count;

/**
 * Ranks findings by size of deviation times evidence notes, biggest first; ties go to the earlier
 * bar. A tentative finding (too little evidence) ranks after every actionable one.
 */
export function rankFindings(findings: readonly StudioFinding[]): StudioFinding[] {
  return [...findings].sort(
    (a, b) =>
      Number(a.tentative) - Number(b.tentative) || weight(b) - weight(a) || a.barStart - b.barStart,
  );
}

/**
 * The short ranked list of findings worth working on: actionable only, a pitch-mcp run standing
 * for the single bars inside it, capped at WHERE_TO_WORK_LIMIT.
 */
export function whereToWork(
  barFindings: readonly StudioFinding[],
  runFindings: readonly (StudioFinding | undefined)[] = [],
): StudioFinding[] {
  const runs = runFindings.filter((run): run is StudioFinding => run !== undefined && !run.tentative);
  const alone = barFindings.filter(
    (finding) =>
      !finding.tentative && !runs.some((run) => run.barStart <= finding.barStart && finding.barEnd <= run.barEnd),
  );
  return rankFindings([...runs, ...alone]).slice(0, WHERE_TO_WORK_LIMIT);
}

/** pitch-mcp only names runs of at least two notes (highlights' min_run). */
const MIN_RUN_NOTES = 2;

/** What a pitch-mcp highlight run rests on. */
export function runEvidence(run: HighlightRun, policy: CoachPolicy): { evidence: Evidence; tentative: boolean } {
  const count = run.notes ?? MIN_RUN_NOTES;
  return { evidence: { count, unit: "note" }, tentative: isTentative(count, policy) };
}

/** A finding per pitch-mcp highlight (a run of bars), in highlight order; undefined where none can be made. */
export function highlightFindings(
  part: { id: string; name: string } | undefined,
  runs: readonly (HighlightRun | undefined)[],
  policy: CoachPolicy,
): (StudioFinding | undefined)[] {
  return runs.map((run) => (part === undefined || run === undefined ? undefined : runFinding(part, run, policy)));
}

/** The finding one pitch-mcp highlight stands for; `part` may be a blank when no part is chosen. */
export function runFinding(part: { id: string; name: string }, run: HighlightRun, policy: CoachPolicy): StudioFinding {
  const [barStart, barEnd] = run.measures;
  const graded = classifyCents(run.avgCents, policy);
  const result = graded === "on_pitch" ? run.direction : graded;
  return {
    id: `${part.id}:${barStart}-${barEnd}`,
    part: part.id,
    partName: part.name,
    barStart,
    barEnd,
    deviationCents: run.avgCents,
    status: run.direction,
    result,
    ...runEvidence(run, policy),
    ...(run.pitch === undefined ? {} : { pitch: run.pitch }),
    ...(result === "wrong_note" && run.pitch !== undefined
      ? { wrongNote: { expected: run.pitch, cents: run.avgCents } }
      : {}),
  };
}

const RESULT_LABELS: Record<BarResultKind, string> = {
  on_pitch: "On pitch",
  sharp: "Sharp",
  flat: "Flat",
  wrong_note: "Possibly wrong note",
  uncertain: "Not sure",
  no_signal: "No sound",
};

/** "Sharp"; a tentative result says "Possibly sharp". */
export function resultLabel(result: BarResultKind, tentative: boolean): string {
  if (tentative && (result === "sharp" || result === "flat")) return `Possibly ${result}`;
  return RESULT_LABELS[result];
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "2 notes". */
export const evidenceCount = (evidence: Evidence): string => plural(evidence.count, evidence.unit);

/** "based on 2 notes"; a tentative figure adds that it is too little. */
export function evidenceText(evidence: Evidence, tentative: boolean): string {
  return `based on ${evidenceCount(evidence)}${tentative ? ", too few to be sure" : ""}`;
}

/** What the cents of a finding measure: "bar average +51 cents", "average +33 cents over bars 2–4". */
export function averagePhrase(finding: Pick<StudioFinding, "barStart" | "barEnd" | "deviationCents">): string {
  return finding.barStart === finding.barEnd
    ? `bar average ${formatSignedCents(finding.deviationCents)}`
    : `average ${formatSignedCents(finding.deviationCents)} over bars ${finding.barStart}–${finding.barEnd}`;
}

/** "bar 2", "bars 3–4". */
export const barSpan = (finding: Pick<StudioFinding, "barStart" | "barEnd">): string =>
  finding.barEnd === finding.barStart ? `bar ${finding.barStart}` : `bars ${finding.barStart}–${finding.barEnd}`;

/** "Possibly wrong note · sang about C4, expected B3 · bar average +51 cents · based on 2 notes". */
export function findingDetail(finding: StudioFinding): string {
  const label = resultLabel(finding.result, finding.tentative);
  const nearest = finding.wrongNote === undefined
    ? null
    : nearestPitchPhrase(finding.wrongNote.expected, finding.wrongNote.cents);
  return [
    // A possibly wrong note names the pitch in the nearest-pitch phrase; sharp and flat name it here.
    finding.pitch !== undefined && finding.result !== "wrong_note" ? `${label} on ${finding.pitch}` : label,
    ...(nearest === null ? [] : [nearest]),
    averagePhrase(finding),
    evidenceText(finding.evidence, finding.tentative),
  ].join(" · ");
}

/** "possibly wrong note, bar average +51 cents, based on 2 notes": for the assistant's context. */
export function findingSentence(finding: StudioFinding): string {
  return [
    resultLabel(finding.result, finding.tentative).toLowerCase(),
    averagePhrase(finding),
    evidenceText(finding.evidence, finding.tentative),
  ].join(", ");
}

/** Practice tempo a "slow" action asks for, as a factor of the marked tempo. */
export const SLOW_TEMPO = 0.65;

export interface FindingAction {
  id: "loop" | "slow";
  /** Visible text; the row already says which bars. */
  label: string;
  /** Accessible name; carries the bars and the resulting tempo. */
  name: string;
  payload: HandoffPayload;
}

/** Loop and slow-down for a finding; the slow-down names the tempo marked at the finding's first bar. */
export function findingActions(finding: StudioFinding, marks: readonly TempoMark[] = []): FindingAction[] {
  const single = finding.barStart === finding.barEnd;
  const bars = single
    ? `bar ${finding.barStart}`
    : `bars ${finding.barStart} to ${finding.barEnd}`;
  const payload: HandoffPayload = {
    measures: [finding.barStart, finding.barEnd],
    partName: finding.partName,
  };
  const { start } = effectiveTempo(marks, [finding.barStart, finding.barEnd]);
  const slow = practiceTempo(SLOW_TEMPO, start);
  return [
    {
      id: "loop",
      label: single ? "Loop this bar" : "Loop these bars",
      name: `Loop ${bars}`,
      payload,
    },
    {
      id: "slow",
      label: `Slow to ${slow.label}`,
      name: `Slow ${bars} to ${slow.label}${slow.resulting === null ? "" : ` (${slow.resulting})`}`,
      payload: { ...payload, tempo: SLOW_TEMPO },
    },
  ];
}
