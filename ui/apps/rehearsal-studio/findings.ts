import type { BarSummary } from "../practice-coach/history.ts";
import type { ReportView } from "../practice-coach/coach.ts";
import type { HighlightRun } from "../practice-coach/messages.ts";
import type { HandoffPayload } from "./handoffs.ts";

export interface StudioFinding {
  id: string;
  part: string;
  partName: string;
  barStart: number;
  barEnd: number;
  deviationCents: number;
  confidence: number;
  status: "sharp" | "flat";
}

export function studioFindings(
  part: { id: string; name: string } | undefined,
  report: ReportView,
): StudioFinding[] {
  if (part === undefined) return [];
  return report.bars.flatMap((bar) => {
    if (
      (bar.status !== "sharp" && bar.status !== "flat") ||
      bar.avgCents === null
    ) {
      return [];
    }
    return [{
      id: `${part.id}:${bar.measure}`,
      part: part.id,
      partName: part.name,
      barStart: bar.measure,
      barEnd: bar.measure,
      deviationCents: bar.avgCents,
      confidence: bar.confidence ?? Math.min(1, (bar.gradedSamples ?? bar.samples) / 10),
      status: bar.status,
    }];
  });
}

/** A finding per pitch-mcp highlight (a run of bars), in highlight order; undefined where none can be made. */
export function highlightFindings(
  part: { id: string; name: string } | undefined,
  runs: readonly (HighlightRun | undefined)[],
): (StudioFinding | undefined)[] {
  return runs.map((run) => {
    if (part === undefined || run === undefined) return undefined;
    const [barStart, barEnd] = run.measures;
    return {
      id: `${part.id}:${barStart}-${barEnd}`,
      part: part.id,
      partName: part.name,
      barStart,
      barEnd,
      deviationCents: run.avgCents,
      confidence: 1,
      status: run.direction,
    };
  });
}

/** Practice tempo a "slow" action asks for, as a factor of the score tempo. */
export const SLOW_TEMPO = 0.65;

export interface FindingAction {
  id: "loop" | "slow";
  /** Visible text; the row already says which bars. */
  label: string;
  /** Accessible name; carries the bars. */
  name: string;
  payload: HandoffPayload;
}

export function findingActions(finding: StudioFinding): FindingAction[] {
  const single = finding.barStart === finding.barEnd;
  const bars = single
    ? `bar ${finding.barStart}`
    : `bars ${finding.barStart} to ${finding.barEnd}`;
  const payload: HandoffPayload = {
    measures: [finding.barStart, finding.barEnd],
    partName: finding.partName,
  };
  const percent = Math.round(SLOW_TEMPO * 100);
  return [
    {
      id: "loop",
      label: single ? "Loop this bar" : "Loop these bars",
      name: `Loop ${bars}`,
      payload,
    },
    {
      id: "slow",
      label: `Slow to ${percent} %`,
      name: `Slow ${bars} to ${percent} %`,
      payload: { ...payload, tempo: SLOW_TEMPO },
    },
  ];
}

/** Signed mean deviation of a take in whole cents, weighted by graded samples; null when ungraded. */
export function takeAverageCents(bars: readonly BarSummary[]): number | null {
  let total = 0;
  let weight = 0;
  for (const bar of bars) {
    if (bar.avgCents === null) continue;
    const samples = bar.gradedSamples ?? bar.samples;
    total += bar.avgCents * samples;
    weight += samples;
  }
  return weight === 0 ? null : Math.round(total / weight);
}
