// The score and its singing cursor. Renders every page once (a count of each page's bars is how a
// printed bar number finds its page), keeps the SVGs, and moves the cursor by turning to the
// page that has the bar. It is also a ScoreAnnotator (COACH-07): it keeps a take's marks and
// redraws them over each page it shows, through a UI that can draw them. No host or Verovio
// imports: the renderers come in as factories.

import { openScore } from "@sheet-music-mcp/ui-kit/score/openScore";
import { dimmedStaffIndexes, highlightedStaffIndexes, listParts, type ScorePart } from "@sheet-music-mcp/ui-kit/score/parts";
import type { RendererFactory, ScoreRenderer } from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";
import type { CoachScore } from "./coach.ts";
import type { ScoreAnnotator, ScoreMark, StageMarksUi } from "./scoreAnnotator.ts";
import { countMeasures, cursorFraction, locateMeasure, parseScoreStructure, type ScoreStructure } from "./scoreMap.ts";

export interface StageUi {
  showPage(svg: string, page: number, pageCount: number): void;
  containerWidth(): number;
  /** Places the cursor in the `index`th bar of the page on show, `fraction` (0 to 1) of the way along it. */
  placeCursor(index: number, fraction: number): void;
  hideCursor(): void;
}

/** A long score would cost a render per page up front; past this the later pages have no cursor. */
const MAX_PAGES = 40;

export class ScoreStage implements CoachScore, ScoreAnnotator {
  private renderer: ScoreRenderer | undefined;
  private structure: ScoreStructure = { measureNumbers: [], beatsPerMeasure: 4 };
  private parts: ScorePart[] = [];
  private width = 0;
  private pages: string[] = [];
  private pageCounts: number[] = [];
  private shown = 0;
  private cursor: { measure: number; beat: number } | undefined;
  private part: string | null = null;
  private marks: readonly ScoreMark[] = [];
  private shaded: readonly number[] = [];
  private focus: readonly [number, number] | null = null;
  private selected: string | null = null;
  private readonly marksUi: StageMarksUi | undefined;

  constructor(
    private readonly factories: readonly RendererFactory[],
    private readonly ui: StageUi & Partial<StageMarksUi>,
  ) {
    this.marksUi = ui.drawMarks && ui.onMarkSelected ? (ui as StageMarksUi) : undefined;
  }

  async load(xml: string): Promise<void> {
    this.parts = listParts(xml);
    this.width = Math.round(this.ui.containerWidth());
    this.structure = parseScoreStructure(xml);
    this.renderer = await openScore(xml, this.width, this.factories);
    await this.renderAll();
  }

  /** Re-flows to a new container width; the cursor stays on its bar. */
  async resize(width: number): Promise<void> {
    const rounded = Math.round(width);
    if (!this.renderer || rounded <= 0 || rounded === this.width) return;
    this.width = rounded;
    this.renderer.layout(rounded);
    await this.renderAll();
    if (this.cursor) this.showCursor(this.cursor.measure, this.cursor.beat);
  }

  showCursor(measure: number, beat: number): void {
    this.cursor = { measure, beat };
    const where = locateMeasure(measure, this.structure.measureNumbers, this.pageCounts);
    if (!where) return this.ui.hideCursor();
    if (where.page !== this.shown) this.show(where.page);
    this.ui.placeCursor(where.index, cursorFraction(beat, this.structure.beatsPerMeasure));
  }

  hideCursor(): void {
    this.cursor = undefined;
    this.ui.hideCursor();
  }

  emphasizePart(partId: string | null): void {
    this.part = partId;
    this.redraw();
  }

  annotate(marks: readonly ScoreMark[], shaded: readonly number[]): void {
    this.marks = [...marks];
    this.shaded = [...shaded];
    this.redraw();
  }

  clearMarks(): void {
    this.marks = [];
    this.shaded = [];
    this.focus = null;
    this.selected = null;
    this.redraw();
  }

  showBar(range: readonly [number, number] | null): void {
    this.focus = range === null ? null : [range[0], range[1]];
    const where = range === null ? undefined : locateMeasure(range[0], this.structure.measureNumbers, this.pageCounts);
    if (where && where.page !== this.shown) this.show(where.page, false);
    this.redraw(range !== null);
  }

  selectMark(id: string | null): void {
    this.selected = id;
    this.redraw();
  }

  onMarkSelected(listener: (id: string) => void): void {
    this.marksUi?.onMarkSelected(listener);
  }

  private async renderAll(): Promise<void> {
    const renderer = this.renderer;
    if (!renderer) return;
    this.pages = [];
    this.pageCounts = [];
    const first = await renderer.page(1);
    const total = Math.min(first.pageCount, MAX_PAGES);
    this.pages.push(first.svg);
    for (let page = 2; page <= total; page++) this.pages.push((await renderer.page(page)).svg);
    this.pageCounts = this.pages.map(countMeasures);
    this.shown = 0;
    this.show(1);
  }

  private show(page: number, draw = true): void {
    this.shown = page;
    this.ui.showPage(this.pages[page - 1] as string, page, this.pages.length);
    if (draw) this.redraw();
  }

  /** Everything over the page on show, drawn afresh: marks, shading, part emphasis, ringed bars. */
  private redraw(scroll = false): void {
    if (!this.marksUi || this.shown === 0) return;
    const before = this.pageCounts.slice(0, this.shown - 1).reduce((sum, count) => sum + count, 0);
    const bars = this.structure.measureNumbers
      .slice(before, before + (this.pageCounts[this.shown - 1] ?? 0))
      .map(Number);
    const parts = this.parts;
    this.marksUi.drawMarks({
      bars,
      bright: highlightedStaffIndexes(parts, this.part),
      dimmed: dimmedStaffIndexes(parts, this.part),
      marks: this.marks,
      shaded: this.shaded,
      focus: this.focus,
      selected: this.selected,
      scroll,
      beatsPerMeasure: this.structure.beatsPerMeasure,
    });
  }
}
