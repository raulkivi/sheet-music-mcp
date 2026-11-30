import type { ReportView } from "../practice-coach/coach.ts";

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
