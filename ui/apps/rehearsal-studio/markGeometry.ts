// Where a note mark goes on a Verovio page, read from the SVG's own attributes (staff lines and
// notehead origins), so it needs no layout pass and works the same for the WASM renderer and
// render-mcp's server pages. Pure: strings in, numbers out.

import type { MarkResult } from "../practice-coach/scoreAnnotator.ts";

/** A staff's extent in the page's SVG units, and the distance between its lines. */
export interface StaffBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  space: number;
}

const LINE = /^M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*L\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*$/;

/** The box of a staff from the `d` of its horizontal lines; undefined when it has none. */
export function staffBox(lines: readonly string[]): StaffBox | undefined {
  const parsed = lines.flatMap((d) => {
    const match = LINE.exec(d.trim());
    if (!match) return [];
    const [x1, y1, x2, y2] = match.slice(1).map(Number) as [number, number, number, number];
    return y1 === y2 ? [{ x1: Math.min(x1, x2), x2: Math.max(x1, x2), y: y1 }] : [];
  });
  if (parsed.length === 0) return undefined;
  const ys = parsed.map((line) => line.y).sort((a, b) => a - b);
  const top = ys[0] as number;
  const bottom = ys.at(-1) as number;
  return {
    left: Math.min(...parsed.map((line) => line.x1)),
    right: Math.max(...parsed.map((line) => line.x2)),
    top,
    bottom,
    space: ys.length > 1 ? (bottom - top) / (ys.length - 1) : 180,
  };
}

/** Where a `<use>` glyph is drawn: Verovio 6 writes translate(x, y), older versions x and y. */
export function useOrigin(attrs: { x?: string | null; y?: string | null; transform?: string | null }): { x: number; y: number } | undefined {
  const translate = /translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*\)/.exec(attrs.transform ?? "");
  if (translate) return { x: Number(translate[1]), y: Number(translate[2]) };
  if (attrs.x == null || attrs.y == null) return undefined;
  const x = Number(attrs.x);
  const y = Number(attrs.y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

/** A notehead is about 1.2 staff spaces wide; its center is half that from its origin. */
const HEAD_CENTER = 0.6;

/**
 * The x of a mark: over its note's head when the beat starts that note, else at the beat's place
 * between the bar's first note and its end (the clef and key are not part of the bar's time).
 */
export function markX(input: {
  box: StaffBox;
  /** Origin x of the sounding note's head, when known. */
  head: number | undefined;
  /** Origin x of the bar's first note head, when the bar has one. */
  first: number | undefined;
  /** How far into the bar the beat lies, 0 to 1. */
  fraction: number;
  onNote: boolean;
}): number {
  const { box, head, first, fraction, onNote } = input;
  const offset = HEAD_CENTER * box.space;
  if (onNote && head !== undefined) return head + offset;
  const start = first === undefined ? box.left : first + offset;
  return start + fraction * (box.right - start);
}

/** Where a cents label runs across its staff row (`row`: the staff's top line). */
export interface LabelSpan {
  x0: number;
  x1: number;
  row: number;
}

export interface PlacedLabel extends LabelSpan {
  /** How many label heights above the lowest place it sits. */
  level: number;
}

/** A label's extent, about 0.6 of the font size per character, centered on `x`. */
export function labelSpan(text: string, x: number, size: number, row: number): LabelSpan {
  const half = (text.length * 0.6 * size) / 2;
  return { x0: x - half, x1: x + half, row };
}

/** The lowest level, up to `max`, where the label overlaps no label already placed on its row. */
export function labelLevel(placed: readonly PlacedLabel[], span: LabelSpan, max = 2): number {
  const overlaps = (level: number) =>
    placed.some((other) => other.row === span.row && other.level === level && other.x0 < span.x1 && span.x0 < other.x1);
  let level = 0;
  while (level < max && overlaps(level)) level += 1;
  return level;
}

export interface MarkShape {
  /** What the shape is, for tests and styling hooks. */
  name: "check" | "up" | "down" | "cross" | "question";
}

/** A shape per result, so a result never rests on color alone (WCAG 1.4.1). */
export const MARK_SHAPES: Record<MarkResult, MarkShape> = {
  on_pitch: { name: "check" },
  sharp: { name: "up" },
  flat: { name: "down" },
  wrong_note: { name: "cross" },
  uncertain: { name: "question" },
};

const n = (value: number): string => String(Math.round(value * 10) / 10);

/** The shape's outline, centered on (cx, cy), `r` from center to edge. */
export function shapePath(result: MarkResult, cx: number, cy: number, r: number): string {
  switch (MARK_SHAPES[result].name) {
    case "check":
      return `M${n(cx - r)} ${n(cy)} L${n(cx - r * 0.3)} ${n(cy + r * 0.7)} L${n(cx + r)} ${n(cy - r * 0.8)}`;
    case "up":
      return `M${n(cx)} ${n(cy - r)} L${n(cx + r)} ${n(cy + r * 0.8)} L${n(cx - r)} ${n(cy + r * 0.8)} Z`;
    case "down":
      return `M${n(cx - r)} ${n(cy - r * 0.8)} L${n(cx + r)} ${n(cy - r * 0.8)} L${n(cx)} ${n(cy + r)} Z`;
    case "cross":
      return `M${n(cx - r)} ${n(cy - r)} L${n(cx + r)} ${n(cy + r)} M${n(cx + r)} ${n(cy - r)} L${n(cx - r)} ${n(cy + r)}`;
    case "question":
      // A diamond outline; the "?" inside is drawn as text.
      return `M${n(cx)} ${n(cy - r * 1.3)} L${n(cx + r * 1.3)} ${n(cy)} L${n(cx)} ${n(cy + r * 1.3)} L${n(cx - r * 1.3)} ${n(cy)} Z`;
  }
}
