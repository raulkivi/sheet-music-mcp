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
  /** Signed mean deviation of the last Coach take, in cents. */
  takeCents: number | null;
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
    takeCents: null,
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
    (entry.part !== null || entry.bars !== null || entry.tempo !== null || entry.takeCents !== null)
  );
}

/** "Alto · 80 % · last take −12 cents"; empty when nothing is known. */
export function resumeSummary(entry: ScoreResume | undefined): string {
  if (entry === undefined) return "";
  const pieces: string[] = [];
  if (entry.partName !== null) pieces.push(entry.partName);
  if (entry.tempo !== null) pieces.push(`${entry.tempo} %`);
  if (entry.takeCents !== null) {
    const { takeCents } = entry;
    const sign = takeCents > 0 ? "+" : takeCents < 0 ? "−" : "";
    const unit = Math.abs(takeCents) === 1 ? "cent" : "cents";
    pieces.push(`last take ${sign}${Math.abs(takeCents)} ${unit}`);
  }
  return pieces.join(" · ");
}
