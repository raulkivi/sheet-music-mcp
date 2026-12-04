// The score's marked tempos and the labels built from them (COACH-02, Coach decision Q6). Pure:
// no DOM. The scan walks `<measure>` elements with indexOf and runs short patterns only inside one
// measure, so a large score never meets a backtracking pattern.

import { formatPercent } from "@sheet-music-mcp/ui-kit/format";
import type { BarRange } from "./contextBar.ts";

export interface TempoMark {
  /** Printed bar the mark is in. */
  measure: number;
  /** MusicXML beat unit: "quarter", "half", "eighth" and so on. */
  unit: string;
  dotted: boolean;
  perMinute: number;
}

/** The tempo in force at the start of a bar range, and the marks that change it inside the range. */
export interface TempoInRange {
  start: TempoMark | null;
  changes: TempoMark[];
}

/** Every tempo change in the score, in bar order; a mark that repeats the tempo in force is left out. */
export function tempoMarks(xml: string): TempoMark[] {
  const byMeasure = new Map<number, TempoMark>();
  let from = 0;
  for (;;) {
    const start = xml.indexOf("<measure", from);
    if (start < 0) break;
    const tagEnd = xml.indexOf(">", start);
    if (tagEnd < 0) break;
    const open = xml.slice(start, tagEnd + 1);
    // <measure-style> and the like are not measures.
    if (!/^<measure[\s>/]/.test(open)) {
      from = start + 1;
      continue;
    }
    const close = open.endsWith("/>") ? tagEnd + 1 : xml.indexOf("</measure>", tagEnd);
    const end = close < 0 ? xml.length : close;
    from = end + 1;
    const number = Number(/\bnumber="(\d+)"/.exec(open)?.[1]);
    if (!Number.isInteger(number) || byMeasure.has(number)) continue;
    const mark = markIn(xml.slice(tagEnd + 1, end), number);
    if (mark !== null) byMeasure.set(number, mark);
  }
  const marks: TempoMark[] = [];
  for (const mark of [...byMeasure.values()].sort((a, b) => a.measure - b.measure)) {
    const previous = marks.at(-1);
    if (previous && previous.unit === mark.unit && previous.dotted === mark.dotted && previous.perMinute === mark.perMinute) {
      continue;
    }
    marks.push(mark);
  }
  return marks;
}

function markIn(measure: string, number: number): TempoMark | null {
  const metronome = /<metronome\b[^>]*>([\s\S]*?)<\/metronome>/.exec(measure)?.[1];
  if (metronome !== undefined) {
    const unit = /<beat-unit>\s*([a-z0-9-]+)\s*<\/beat-unit>/.exec(metronome)?.[1];
    const perMinute = Number(/<per-minute>\s*([\d.]+)\s*<\/per-minute>/.exec(metronome)?.[1]);
    if (unit !== undefined && perMinute > 0) {
      return { measure: number, unit, dotted: metronome.includes("<beat-unit-dot"), perMinute };
    }
  }
  // <sound tempo> is always in quarter notes per minute.
  const sound = Number(/<sound\b[^>]*\btempo="([\d.]+)"/.exec(measure)?.[1]);
  return sound > 0 ? { measure: number, unit: "quarter", dotted: false, perMinute: sound } : null;
}

/** The tempo at the range's first bar (the whole score without a range) and the changes after it. */
export function effectiveTempo(marks: readonly TempoMark[], range: BarRange | null | undefined): TempoInRange {
  const first = range?.[0] ?? 1;
  const last = range?.[1] ?? Number.POSITIVE_INFINITY;
  const start = marks.filter((mark) => mark.measure <= first).at(-1) ?? null;
  const changes = marks.filter((mark) => mark.measure > first && mark.measure <= last);
  return { start, changes };
}

/** "quarter = 90", "dotted quarter = 60": words, no note glyph. */
export function markText(mark: TempoMark): string {
  return `${mark.dotted ? "dotted " : ""}${mark.unit} = ${round(mark.perMinute)}`;
}

/** "quarter = 90, then 120 from bar 3"; null when no tempo is marked. */
export function tempoHeader(tempo: TempoInRange): string | null {
  const { start, changes } = tempo;
  const pieces = changes.map((mark) => {
    const sameUnit = start !== null && start.unit === mark.unit && start.dotted === mark.dotted;
    return `${sameUnit ? round(mark.perMinute) : markText(mark)} from bar ${mark.measure}`;
  });
  if (start === null) return pieces.length === 0 ? null : pieces.join(", ");
  return [markText(start), ...pieces].join(", then ");
}

/** "65 % of quarter = 90" and the tempo it gives ("quarter = 59"), rounded as the Practice player rounds. */
export function practiceTempo(factor: number, base: TempoMark | null): { label: string; resulting: string | null } {
  const percent = formatPercent(factor * 100);
  if (base === null) return { label: percent, resulting: null };
  return {
    label: `${percent} of ${markText(base)}`,
    resulting: markText({ ...base, perMinute: Math.round(base.perMinute * factor) }),
  };
}

const round = (value: number): number => Math.round(value * 10) / 10;
