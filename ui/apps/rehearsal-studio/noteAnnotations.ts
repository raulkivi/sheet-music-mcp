// The take's notes as marks on the score (COACH-07). Pure: no DOM, no engraving library. Each
// graded note gets its result from the same CoachPolicy the bar results use, and finds its place
// among the part's notes as the score draws them.

import { formatSignedCents, formatSignedNumber } from "@sheet-music-mcp/ui-kit/format";
import type { SummaryNote } from "../practice-coach/messages.ts";
import type { MarkResult, ScoreMark } from "../practice-coach/scoreAnnotator.ts";
import { nearestPitch } from "./nearestPitch.ts";
import { classifyCents, type CoachPolicy } from "./coachPolicy.ts";

/** One note of a part as the score draws it. */
export interface PartNote {
  measure: number;
  /** 1-based beat where it starts, in the beats pitch-mcp counts. */
  onset: number;
  /** Beat where it ends; equal to `onset` for a grace note. */
  end: number;
  /** Position among the part's drawn notes in the bar (rests are not drawn as notes). */
  index: number;
}

export interface PartLayout {
  /** Printed bar numbers, in score order. */
  bars: number[];
  notes: PartNote[];
}

export interface NoteAnnotation extends ScoreMark {
  /** Signed cents; null for a note heard but not graded. */
  cents: number | null;
  expected: string;
}

/**
 * The bars and notes of one part of a partwise score. Beats follow music21 (pitch-mcp): the
 * time signature's beat, a dotted quarter in a compound meter.
 */
export function partLayout(xml: string, partId: string): PartLayout {
  const body = partBody(xml, partId);
  if (body === undefined) return { bars: [], notes: [] };
  const bars: number[] = [];
  const notes: PartNote[] = [];
  let divisions = 1;
  let quartersPerBeat = 1;
  for (const measure of elements(body, "measure")) {
    const printed = Number(/\bnumber="([^"]*)"/.exec(measure.open)?.[1]);
    if (!Number.isFinite(printed)) continue;
    bars.push(printed);
    divisions = Number(textOf(measure.body, "divisions") ?? divisions) || divisions;
    quartersPerBeat = beatLength(measure.body) ?? quartersPerBeat;
    let position = 0;
    let previous = 0;
    let index = 0;
    for (const item of sequence(measure.body)) {
      const duration = Number(textOf(item.body, "duration") ?? 0) || 0;
      if (item.tag === "backup") position -= duration;
      else if (item.tag === "forward") position += duration;
      if (item.tag !== "note") continue;
      const chord = /<chord\b/.test(item.body);
      const grace = /<grace\b/.test(item.body);
      const start = chord ? previous : position;
      if (!/<rest\b/.test(item.body)) {
        const beat = (at: number) => 1 + at / divisions / quartersPerBeat;
        notes.push({ measure: printed, onset: beat(start), end: beat(start + (grace ? 0 : duration)), index });
        index += 1;
      }
      if (!chord) {
        previous = position;
        if (!grace) position += duration;
      }
    }
  }
  return { bars, notes };
}

/** One mark per note heard: graded notes by their cents, "not sure" for an ungraded one. */
export function noteAnnotations(
  report: { notes?: readonly SummaryNote[] },
  score: PartLayout | undefined,
  policy: CoachPolicy,
): NoteAnnotation[] {
  const seen = new Map<string, number>();
  const marks = (report.notes ?? []).flatMap((note): NoteAnnotation[] => {
    const result = noteResult(note, policy);
    if (result === undefined) return [];
    const base = `m${note.measure}b${note.beat}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const sounding = score === undefined ? undefined : soundingNote(score.notes, note.measure, note.beat);
    return [{
      id: count === 1 ? base : `${base}-${count}`,
      measure: note.measure,
      beat: note.beat,
      noteIndex: sounding?.index ?? null,
      onNote: sounding !== undefined && sounding.onset === note.beat,
      colorsNote: false,
      result,
      centsLabel: note.cents === null || result === "on_pitch" ? null : shortCents(note.cents),
      label: `Bar ${note.measure} beat ${note.beat}: ${markText(result, note.cents)}`,
      cents: note.cents,
      expected: note.expected,
    }];
  });
  // One notehead, one color: the worst of the marks on it.
  const worst = new Map<string, NoteAnnotation>();
  for (const mark of marks) {
    if (mark.noteIndex === null) continue;
    const key = `${mark.measure}:${mark.noteIndex}`;
    const current = worst.get(key);
    if (current === undefined || severity(mark) > severity(current)) worst.set(key, mark);
  }
  return marks.map((mark) => (worst.get(`${mark.measure}:${mark.noteIndex}`) === mark ? { ...mark, colorsNote: true } : mark));
}

/** The score's bars with no graded note: never sung, not reached, or outside the take. */
export function shadedBars(bars: readonly number[], graded: readonly number[]): number[] {
  const done = new Set(graded);
  return bars.filter((bar) => !done.has(bar));
}

/** "Bar 2 · beat 3 · expected B3 · sung +70 cents (possibly wrong note)". */
export function noteReadout(mark: NoteAnnotation): string {
  // A possibly wrong note names the pitch it was nearest to.
  const nearest = mark.cents !== null && mark.result === "wrong_note" ? nearestPitch(mark.expected, mark.cents) : null;
  const sung = mark.cents === null
    ? "sung, not sure (not graded)"
    : `sung ${formatSignedCents(mark.cents)}${nearest === null ? "" : `, about ${nearest}`} (${RESULT_WORDS[mark.result]})`;
  return `Bar ${mark.measure} · beat ${mark.beat} · expected ${mark.expected} · ${sung}`;
}

/** What the singer is singing now, for the live readout: "sung +12 cents". */
export function sungPhrase(cents: number | null, status: string): string {
  if (cents !== null) return `sung ${formatSignedCents(cents)}`;
  return status === "uncertain" ? "sung, not sure" : "nothing heard";
}

const RESULT_WORDS: Record<MarkResult, string> = {
  on_pitch: "on pitch",
  sharp: "sharp",
  flat: "flat",
  wrong_note: "possibly wrong note",
  uncertain: "not sure",
};

function noteResult(note: SummaryNote, policy: CoachPolicy): MarkResult | undefined {
  if (note.cents !== null) return classifyCents(note.cents, policy);
  return note.status === "uncertain" ? "uncertain" : undefined;
}

function markText(result: MarkResult, cents: number | null): string {
  return cents === null ? `${RESULT_WORDS[result]}, not graded` : `${RESULT_WORDS[result]}, ${formatSignedCents(cents)}`;
}

/** "+51", "−30": the cents label above an off note. */
const shortCents = formatSignedNumber;

const RANK: Record<MarkResult, number> = { uncertain: 0, on_pitch: 1, sharp: 2, flat: 2, wrong_note: 3 };
const severity = (mark: NoteAnnotation): number => RANK[mark.result] * 10_000 + Math.abs(mark.cents ?? 0);

/** The note sounding at `beat`: one starting there, else one held over it. */
function soundingNote(notes: readonly PartNote[], measure: number, beat: number): PartNote | undefined {
  const inBar = notes.filter((note) => note.measure === measure && note.end > note.onset);
  return inBar.find((note) => note.onset === beat) ?? inBar.find((note) => note.onset < beat && beat < note.end);
}

interface Element {
  tag: string;
  open: string;
  body: string;
}

function partBody(xml: string, partId: string): string | undefined {
  return elements(xml, "part").find((part) => new RegExp(`\\bid="${escapeRegExp(partId)}"`).test(part.open))?.body;
}

/** The `tag` elements directly found in `xml`, in order (not nested in one another). */
function elements(xml: string, tag: string): Element[] {
  const found: Element[] = [];
  const opener = new RegExp(`<${tag}(?=[\\s>/])[^>]*>`, "g");
  let match: RegExpExecArray | null;
  while ((match = opener.exec(xml)) !== null) {
    const open = match[0];
    if (open.endsWith("/>")) {
      found.push({ tag, open, body: "" });
      continue;
    }
    const close = xml.indexOf(`</${tag}>`, opener.lastIndex);
    const end = close < 0 ? xml.length : close;
    found.push({ tag, open, body: xml.slice(opener.lastIndex, end) });
    opener.lastIndex = close < 0 ? xml.length : close + tag.length + 3;
  }
  return found;
}

/** The notes, backups and forwards of a bar, in document order. */
function sequence(measure: string): Element[] {
  const found: Element[] = [];
  const opener = /<(note|backup|forward)(?=[\s>/])[^>]*>/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(measure)) !== null) {
    const tag = match[1] as string;
    const close = measure.indexOf(`</${tag}>`, opener.lastIndex);
    const end = close < 0 ? measure.length : close;
    found.push({ tag, open: match[0], body: measure.slice(opener.lastIndex, end) });
    opener.lastIndex = close < 0 ? measure.length : close + tag.length + 3;
  }
  return found;
}

function textOf(xml: string, tag: string): string | undefined {
  return new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(xml)?.[1];
}

/** Quarters in one beat of the bar's time signature, when the bar sets one. */
function beatLength(measure: string): number | undefined {
  const beats = Number(textOf(measure, "beats"));
  const type = Number(textOf(measure, "beat-type"));
  if (!(beats > 0)) return undefined;
  const unit = type > 0 ? 4 / type : 1;
  const compound = type >= 8 && beats > 3 && beats % 3 === 0;
  return compound ? unit * 3 : unit;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
