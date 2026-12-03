import type { ReportView } from "../practice-coach/coach.ts";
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
