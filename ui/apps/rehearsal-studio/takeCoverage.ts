import type { BarSummary } from "../practice-coach/history.ts";
import type { BarRange } from "./contextBar.ts";

export interface TakeCoverageInput {
  /** First printed bar of what was practiced: the selected range's start, else bar 1. */
  first: number;
  /** Bars practiced, from the session; undefined when the server did not say. */
  count: number | undefined;
  /** Per-bar summaries of the take, one per bar the singer reached. */
  bars: readonly BarSummary[];
}

export interface TakeCoverage {
  total: number | undefined;
  gradedBars: readonly number[];
  gradedCount: number;
  /** Last bar the singer reached; null when no bar was reached. */
  stoppedAt: number | null;
  stoppedEarly: boolean;
  /** Bars after the take stopped; those never count as "No sound". */
  notReached: BarRange | null;
  /** The summary line. */
  text: string;
}

/** Which bars of a take were graded, and whether the take stopped before the end. No DOM. */
export function takeCoverage({ first, count, bars }: TakeCoverageInput): TakeCoverage {
  const last = count === undefined ? undefined : first + count - 1;
  const inSpan = bars.filter((bar) => bar.measure >= first && (last === undefined || bar.measure <= last));
  const gradedBars = inSpan
    .filter((bar) => bar.avgCents !== null)
    .map((bar) => bar.measure)
    .sort((a, b) => a - b);
  const stoppedAt = inSpan.length === 0 ? null : Math.max(...inSpan.map((bar) => bar.measure));
  const reachedEnd = last !== undefined && stoppedAt !== null && stoppedAt >= last;
  const stoppedEarly = last !== undefined && !reachedEnd;
  const notReached: BarRange | null = last === undefined || reachedEnd
    ? null
    : [stoppedAt === null ? first : stoppedAt + 1, last];
  const coverage = {
    total: count,
    gradedBars,
    gradedCount: gradedBars.length,
    stoppedAt,
    stoppedEarly,
    notReached,
  };
  return { ...coverage, text: summaryLine(coverage, first, last) };
}

function summaryLine(
  coverage: Omit<TakeCoverage, "text">,
  first: number,
  last: number | undefined,
): string {
  const { gradedBars, notReached, stoppedAt, stoppedEarly, total } = coverage;
  const graded = gradedBars.length === 0
    ? "No bars graded"
    : `Graded ${gradedBars.length === 1 ? "bar" : "bars"} ${barList(gradedBars)}`;
  const of = total === undefined || last === undefined
    ? ""
    : first === 1
    ? ` of ${total}`
    : ` of the selected ${total === 1 ? "bar" : "bars"} ${range(first, last)}`;
  const stopped = stoppedEarly
    ? ` · stopped early${stoppedAt === null ? "" : ` at bar ${stoppedAt}`}` +
      (notReached === null
        ? ""
        : ` (${notReached[0] === notReached[1] ? "bar" : "bars"} ${range(...notReached)} not reached)`)
    : "";
  return graded + of + stopped;
}

const range = (from: number, to: number): string => from === to ? String(from) : `${from}–${to}`;

/** "1, 3–4": consecutive bars collapse into a range. */
function barList(bars: readonly number[]): string {
  const parts: string[] = [];
  let start = bars[0]!;
  for (let index = 1; index <= bars.length; index++) {
    const bar = bars[index];
    if (bar === bars[index - 1]! + 1) continue;
    parts.push(range(start, bars[index - 1]!));
    if (bar !== undefined) start = bar;
  }
  return parts.join(", ");
}
