import { describe, expect, it } from "vitest";
import { RendererUnavailable, ScoreLoadError, type RenderedPage, type ScoreRenderer } from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";
import type { PageMarks, ScoreMark, StageMarksUi } from "./scoreAnnotator.ts";
import { ScoreStage, type StageUi } from "./scoreStage.ts";

const XML = `<score-partwise><part id="P1">
<measure number="1"><attributes><time><beats>4</beats></time></attributes></measure>
<measure number="2"/><measure number="3"/><measure number="4"/><measure number="5"/>
</part></score-partwise>`;

/** Pages of two, two and one bars. */
const PAGES = [2, 2, 1].map((bars, i) => `<svg data-page="${i + 1}">${'<g class="measure"/>'.repeat(bars)}</svg>`);

class FakeRenderer implements ScoreRenderer {
  readonly engine = "wasm" as const;
  zoomFactor = 1;
  widths: number[] = [];
  loaded = 0;
  pageRequests: number[] = [];
  constructor(private readonly pages = PAGES) {}
  load() { this.loaded++; }
  layout(width: number) { this.widths.push(width); }
  zoom() {}
  async page(page: number): Promise<RenderedPage> {
    this.pageRequests.push(page);
    return { svg: this.pages[page - 1] as string, page, pageCount: this.pages.length };
  }
}

class FakeUi implements StageUi {
  shown: { svg: string; page: number; pageCount: number }[] = [];
  cursors: { index: number; fraction: number }[] = [];
  hidden = 0;
  width = 800;
  showPage(svg: string, page: number, pageCount: number) { this.shown.push({ svg, page, pageCount }); }
  containerWidth() { return this.width; }
  placeCursor(index: number, fraction: number) { this.cursors.push({ index, fraction }); }
  hideCursor() { this.hidden++; }
}

function stage(renderer: FakeRenderer = new FakeRenderer(), ui = new FakeUi()) {
  return { stage: new ScoreStage([async () => renderer], ui), renderer, ui };
}

describe("ScoreStage.load", () => {
  it("lays out at the container width, loads the score and shows the first page", async () => {
    const { stage: s, renderer, ui } = stage();
    await s.load(XML);
    expect(renderer.widths).toEqual([800]);
    expect(renderer.loaded).toBe(1);
    expect(ui.shown.at(-1)).toMatchObject({ page: 1, pageCount: 3 });
  });

  it("fetches each page once to count its bars", async () => {
    const { stage: s, renderer } = stage();
    await s.load(XML);
    expect(renderer.pageRequests.sort()).toEqual([1, 2, 3]);
  });

  it("falls back to the next renderer when the first cannot start", async () => {
    const ui = new FakeUi();
    const second = new FakeRenderer();
    const s = new ScoreStage(
      [
        async () => {
          throw new RendererUnavailable("no wasm");
        },
        async () => second,
      ],
      ui,
    );
    await s.load(XML);
    expect(second.loaded).toBe(1);
  });

  it("rejects an unreadable score", async () => {
    const bad = new FakeRenderer();
    bad.load = () => {
      throw new ScoreLoadError("bad");
    };
    await expect(stage(bad).stage.load(XML)).rejects.toBeInstanceOf(ScoreLoadError);
  });
});

describe("ScoreStage.showCursor", () => {
  it("places the cursor in the bar's place on the page, by beat", async () => {
    const { stage: s, ui } = stage();
    await s.load(XML);
    s.showCursor(2, 3);
    expect(ui.cursors.at(-1)).toEqual({ index: 1, fraction: 0.5 });
  });

  it("turns to the page that has the bar, keeping the other pages in the cache", async () => {
    const { stage: s, ui, renderer } = stage();
    await s.load(XML);
    const requests = renderer.pageRequests.length;
    s.showCursor(3, 1);
    expect(ui.shown.at(-1)).toMatchObject({ page: 2 });
    expect(ui.cursors.at(-1)).toEqual({ index: 0, fraction: 0 });
    s.showCursor(4, 1);
    expect(ui.shown.filter((p) => p.page === 2)).toHaveLength(1);
    expect(renderer.pageRequests.length).toBe(requests);
  });

  it("visits bars in order across pages", async () => {
    const { stage: s, ui } = stage();
    await s.load(XML);
    for (const bar of [1, 2, 3, 4, 5]) s.showCursor(bar, 1);
    expect(ui.shown.map((p) => p.page)).toEqual([1, 2, 3]);
  });

  it("hides the cursor for a bar the score does not have", async () => {
    const { stage: s, ui } = stage();
    await s.load(XML);
    s.showCursor(99, 1);
    expect(ui.hidden).toBeGreaterThan(0);
  });

  it("does nothing before a score is loaded", () => {
    const { stage: s, ui } = stage();
    s.showCursor(1, 1);
    expect(ui.cursors).toEqual([]);
  });

  it("hideCursor hides it", async () => {
    const { stage: s, ui } = stage();
    await s.load(XML);
    s.hideCursor();
    expect(ui.hidden).toBeGreaterThan(0);
  });
});

describe("ScoreStage.resize", () => {
  it("re-flows at the new width and keeps the cursor's bar", async () => {
    const { stage: s, ui, renderer } = stage();
    await s.load(XML);
    s.showCursor(3, 1);
    ui.width = 400;
    await s.resize(400);
    expect(renderer.widths.at(-1)).toBe(400);
    expect(ui.cursors.at(-1)).toEqual({ index: 0, fraction: 0 });
  });

  it("ignores a width that did not change", async () => {
    const { stage: s, renderer } = stage();
    await s.load(XML);
    const layouts = renderer.widths.length;
    await s.resize(800);
    expect(renderer.widths.length).toBe(layouts);
  });
});

// COACH-07: the stage as a ScoreAnnotator. It keeps the marks and redraws them over each page shown.
class FakeMarksUi extends FakeUi implements StageMarksUi {
  draws: PageMarks[] = [];
  private listener: ((id: string) => void) | undefined;
  drawMarks(state: PageMarks) { this.draws.push(state); }
  onMarkSelected(listener: (id: string) => void) { this.listener = listener; }
  pick(id: string) { this.listener?.(id); }
}

const mark = (measure: number, id = `m${measure}b1`): ScoreMark => ({
  id,
  measure,
  beat: 1,
  noteIndex: 0,
  onNote: true,
  colorsNote: true,
  result: "sharp",
  centsLabel: "+32",
  label: `Bar ${measure} beat 1: sharp, +32 cents`,
});

const TWO_PARTS = `<score-partwise><part-list>
<score-part id="P1"><part-name>Soprano</part-name></score-part>
<score-part id="P2"><part-name>Alto</part-name></score-part>
</part-list>
<part id="P1"><measure number="1"><attributes><time><beats>3</beats></time></attributes></measure><measure number="2"/></part>
<part id="P2"><measure number="1"/><measure number="2"/></part>
</score-partwise>`;

function marksStage(renderer: FakeRenderer = new FakeRenderer()) {
  const ui = new FakeMarksUi();
  return { stage: new ScoreStage([async () => renderer], ui), ui };
}

describe("ScoreStage as a ScoreAnnotator", () => {
  it("draws the take's marks over the page on show, with the printed numbers of its bars", async () => {
    const { stage: s, ui } = marksStage();
    await s.load(XML);
    s.annotate([mark(3)], [4, 5]);
    expect(ui.draws.at(-1)).toMatchObject({
      bars: [1, 2],
      marks: [mark(3)],
      shaded: [4, 5],
      focus: null,
      selected: null,
      scroll: false,
      beatsPerMeasure: 4,
    });
  });

  it("showBar turns to the bar's page, rings it and asks to scroll there once", async () => {
    const { stage: s, ui } = marksStage();
    await s.load(XML);
    s.annotate([mark(3)], []);
    s.showBar([3, 4]);
    expect(ui.shown.at(-1)).toMatchObject({ page: 2 });
    expect(ui.draws.at(-1)).toMatchObject({ bars: [3, 4], focus: [3, 4], scroll: true });
    s.selectMark("m3b1");
    expect(ui.draws.at(-1)).toMatchObject({ focus: [3, 4], selected: "m3b1", scroll: false });
  });

  it("keeps the marks when the cursor turns the page or the score re-flows", async () => {
    const { stage: s, ui } = marksStage();
    await s.load(XML);
    s.annotate([mark(5)], []);
    s.showCursor(5, 1);
    expect(ui.draws.at(-1)).toMatchObject({ bars: [5], marks: [mark(5)] });
    ui.width = 400;
    await s.resize(400);
    expect(ui.draws.at(-1)).toMatchObject({ marks: [mark(5)] });
  });

  it("emphasizes the part's staves of the loaded score and softens the others", async () => {
    const pages = [`<svg>${'<g class="measure"/>'.repeat(2)}</svg>`];
    const { stage: s, ui } = marksStage(new FakeRenderer(pages));
    await s.load(TWO_PARTS);
    s.emphasizePart("P2");
    expect(ui.draws.at(-1)).toMatchObject({ bright: [1], dimmed: [0], beatsPerMeasure: 3 });
    s.emphasizePart(null);
    expect(ui.draws.at(-1)).toMatchObject({ bright: [], dimmed: [] });
  });

  it("remembers the part chosen before the score loads", async () => {
    const pages = [`<svg>${'<g class="measure"/>'.repeat(2)}</svg>`];
    const { stage: s, ui } = marksStage(new FakeRenderer(pages));
    s.emphasizePart("P1");
    await s.load(TWO_PARTS);
    expect(ui.draws.at(-1)).toMatchObject({ bright: [0], dimmed: [1] });
  });

  it("clearMarks drops the marks, the shading, the ringed bars and the selection", async () => {
    const { stage: s, ui } = marksStage();
    await s.load(XML);
    s.annotate([mark(1)], [2]);
    s.showBar([1, 1]);
    s.selectMark("m1b1");
    s.clearMarks();
    expect(ui.draws.at(-1)).toMatchObject({ marks: [], shaded: [], focus: null, selected: null });
  });

  it("tells its listener which mark the singer picked", () => {
    const { stage: s, ui } = marksStage();
    const picked: string[] = [];
    s.onMarkSelected((id) => picked.push(id));
    ui.pick("m2b1");
    expect(picked).toEqual(["m2b1"]);
  });

  it("takes marks without a UI that draws them (the standalone Practice Coach)", async () => {
    const { stage: s, ui } = stage();
    await s.load(XML);
    expect(() => {
      s.emphasizePart("P1");
      s.annotate([mark(1)], []);
      s.showBar([1, 1]);
      s.clearMarks();
    }).not.toThrow();
    expect(ui.shown.at(-1)).toMatchObject({ page: 1 });
  });
});
