import { formatPercent } from "@sheet-music-mcp/ui-kit/format";
import type { BarRange } from "./contextBar.ts";

/** What a singer left behind in one score; the library shows it and "Continue" restores it. */
export interface ScoreResume {
  scoreId: string;
  part: string | null;
  /** Display name of the part, kept so the library can name it without opening the score. */
  partName: string | null;
  bars: BarRange | null;
  /** Practice speed in percent. */
  tempo: number | null;
  /** The last Coach take's share of graded notes on pitch, whole percent (findings.ts takeMeasure). */
  takeOnPitch: number | null;
}

export const MAX_RESUME = 24;

type ResumePatch = Partial<Omit<ScoreResume, "scoreId">>;

/** Merges the patch into the score's entry and moves it to the front (most recent first). */
export function updateResume(
  list: readonly ScoreResume[],
  scoreId: string,
  patch: ResumePatch,
): readonly ScoreResume[] {
  const current = list.find((item) => item.scoreId === scoreId) ?? {
    scoreId,
    part: null,
    partName: null,
    bars: null,
    tempo: null,
    takeOnPitch: null,
  };
  return [
    { ...current, ...patch },
    ...list.filter((item) => item.scoreId !== scoreId),
  ].slice(0, MAX_RESUME);
}

/** True when the entry remembers anything "Continue" could restore. */
export function hasResume(entry: ScoreResume | undefined): boolean {
  return (
    entry !== undefined &&
    (entry.part !== null || entry.bars !== null || entry.tempo !== null || entry.takeOnPitch !== null)
  );
}

/** "Alto · speed 80 % · last take 40 % on pitch"; empty when nothing is known. */
export function resumeSummary(entry: ScoreResume | undefined): string {
  if (entry === undefined) return "";
  const pieces: string[] = [];
  if (entry.partName !== null) pieces.push(entry.partName);
  if (entry.tempo !== null) pieces.push(`speed ${formatPercent(entry.tempo)}`);
  // The same measure, from the same function, as the Coach's take summary.
  if (entry.takeOnPitch !== null) pieces.push(`last take ${formatPercent(entry.takeOnPitch)} on pitch`);
  return pieces.join(" · ");
}
