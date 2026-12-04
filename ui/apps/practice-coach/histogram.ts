// "Notes by result": counts of the take's notes per state, from the summary's per-note results
// (COACH-18). A server that sends no `notes` still gets the frame counts it always had.

import type { SummaryReport } from "./messages.ts";

/**
 * The report's histogram: one count per note when the summary lists them (a possibly wrong note
 * counts by its direction), else the live-frame counts the server sent.
 */
export function reportHistogram(
  report: Pick<SummaryReport, "notes" | "histogram">,
  onPitchCents: number,
): Record<string, number> {
  if (report.notes === undefined) return report.histogram;
  const counts: Record<string, number> = { on_pitch: 0, sharp: 0, flat: 0, uncertain: 0, no_signal: 0 };
  for (const note of report.notes) {
    const state = note.cents === null
      ? note.status === "uncertain" ? "uncertain" : "no_signal"
      : Math.abs(note.cents) <= onPitchCents ? "on_pitch" : note.cents > 0 ? "sharp" : "flat";
    counts[state] = (counts[state] ?? 0) + 1;
  }
  return counts;
}
