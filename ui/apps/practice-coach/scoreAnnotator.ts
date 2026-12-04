// What a Coach can ask of the score besides the cursor: emphasize the singer's part, mark each note
// of a take, shade the bars nobody graded, and show a bar. The Coach logic depends on this
// interface, not on the engraving library (COACH-07), so it is tested with a fake stage. No DOM,
// host or Verovio imports.

/** A note's result as the score shows it. */
export type MarkResult = "on_pitch" | "sharp" | "flat" | "wrong_note" | "uncertain";

/** One sung note, marked on the score. */
export interface ScoreMark {
  /** Stable within one take: "m2b3". */
  id: string;
  /** Printed bar number. */
  measure: number;
  /** 1-based beat of the bar, as pitch-mcp counts it. */
  beat: number;
  /** The sounding note's position among the part's notes drawn in the bar; null when unknown. */
  noteIndex: number | null;
  /** The beat is that note's onset, so the mark sits over its head; else at the beat's place in the bar. */
  onNote: boolean;
  /** This mark colors the notehead: the worst of the marks that share one note. */
  colorsNote: boolean;
  result: MarkResult;
  /** "+51", shown above a note that was off; null for none. */
  centsLabel: string | null;
  /** Accessible text: "Bar 2 beat 3: sharp, +51 cents". */
  label: string;
}

export interface ScoreAnnotator {
  /** Emphasizes the part's staves and softens the others; null shows every staff alike. */
  emphasizePart(partId: string | null): void;
  /** Marks a take's notes and shades the `shaded` bars; replaces any earlier marks. */
  annotate(marks: readonly ScoreMark[], shaded: readonly number[]): void;
  /** Drops the marks, the shading, the shown bar and the selection. */
  clearMarks(): void;
  /** Turns to the page with bar `first`, scrolls it into view and rings bars first to last; null clears. */
  showBar(range: readonly [number, number] | null): void;
  /** The selected mark, drawn as such; null for none. */
  selectMark(id: string | null): void;
  /** Told when the singer picks a mark on the score or in its list. */
  onMarkSelected(listener: (id: string) => void): void;
}

/** Everything drawn over the page on show, recomputed on each change. */
export interface PageMarks {
  /** Printed number of each bar on the page, in drawing order. */
  bars: readonly number[];
  /** Staff indexes (among a bar's staves) to emphasize and to soften. */
  bright: readonly number[];
  dimmed: readonly number[];
  /** Every mark of the take, on this page or not (the list shows them all). */
  marks: readonly ScoreMark[];
  shaded: readonly number[];
  /** Bars to ring; null for none. */
  focus: readonly [number, number] | null;
  selected: string | null;
  /** Bring the ringed bars into view (only when a bar was asked for, not on every redraw). */
  scroll: boolean;
  /** The bar's beats, to place a mark that does not start on a notehead. */
  beatsPerMeasure: number;
}

/** The DOM side a stage draws marks with; optional, so a page without marks needs none. */
export interface StageMarksUi {
  drawMarks(state: PageMarks): void;
  onMarkSelected(listener: (id: string) => void): void;
}
