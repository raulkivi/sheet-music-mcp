import { readFileSync } from "node:fs";
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { beforeAll, describe, expect, it } from "vitest";
import { ScoreLoadError, ScoreView } from "./ScoreView.ts";
import { ScoreLoadError as RendererScoreLoadError, type ScoreRenderer } from "./ScoreRenderer.ts";
import { MAX_ID_LENGTH } from "./scoreIds.ts";
import { HOSTILE, RICH, SAFE_CHARACTERS, withDrawnIds, withPartIds } from "../../../../test/hostile-ids.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../../test/fixtures/${name}`, import.meta.url), "utf8");

const SATB = fixture("satb-4bars.musicxml");
const LONG = fixture("satb-long.musicxml");
const ANNOTATED = fixture("annotated-target.musicxml");
const SAFE = new Set(SAFE_CHARACTERS);

/** Every value of the attribute `name` in Verovio's SVG, which quotes every value with `"`. */
function attributeValues(svg: string, name: string): string[] {
  const values: string[] = [];
  const marker = ` ${name}="`;
  for (let at = svg.indexOf(marker); at >= 0; at = svg.indexOf(marker, at + 1)) {
    values.push(svg.slice(at + marker.length, svg.indexOf('"', at + marker.length)));
  }
  return values;
}

/** Every page of `xml` as Verovio draws it in the page, at 1000 px. */
function pages(view: ScoreView, xml: string): string {
  view.load(xml);
  view.layout(1000);
  return Array.from({ length: view.pageCount }, (_, index) => view.svg(index + 1)).join("");
}

const measureCount = (svg: string): number =>
  attributeValues(svg, "class").filter((value) => value.split(/\s+/).includes("measure")).length;

let view: ScoreView;

beforeAll(async () => {
  view = await ScoreView.create();
});

describe("ScoreView", () => {
  it("loads MusicXML and reports at least one page", () => {
    view.load(SATB);
    view.layout(1000);
    expect(view.pageCount).toBeGreaterThanOrEqual(1);
  });

  it("renders a page as SVG", () => {
    view.load(SATB);
    view.layout(1000);
    expect(view.svg(1)).toContain("<svg");
  });

  it("shows the tempo note as a Unicode symbol with no embedded text font, on svg() and page()", () => {
    const tempo = SATB.replace(
      /(<measure\b[^>]*>)/,
      '$1<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><sound tempo="90"/></direction>',
    );
    view.load(tempo);
    view.layout(1000);
    for (const svg of [view.svg(1), view.page(1).svg]) {
      expect(svg).not.toContain("@font-face");
      expect(svg).not.toContain('font-family="Leipzig"');
      expect(svg).toContain("\u2669");
    }
  });

  it("trims the page height to the music, so a short score leaves no blank page below", () => {
    view.load(SATB);
    view.layout(1000);
    const svg = view.svg(1);
    const width = Number(svg.match(/<svg[^>]* width="(\d+)px"/)?.[1]);
    const height = Number(svg.match(/<svg[^>]* height="(\d+)px"/)?.[1]);
    expect(height).toBeLessThan(width);
  });

  it("clamps out-of-range pages instead of failing", () => {
    view.load(SATB);
    view.layout(1000);
    expect(view.svg(99)).toBe(view.svg(view.pageCount));
  });

  it("zoom(2) increases the scale and changes the SVG", () => {
    view.load(SATB);
    view.layout(1000);
    const before = { scale: view.scale, svg: view.svg(1) };
    view.zoom(2);
    expect(view.zoomFactor).toBe(2);
    expect(view.scale).toBeGreaterThan(before.scale);
    expect(view.svg(1)).not.toBe(before.svg);
  });

  it("re-flows when the container width changes", () => {
    view.load(LONG);
    view.zoom(1);
    view.layout(1600);
    const wide = view.pageCount;
    view.layout(700);
    expect(view.pageCount).toBeGreaterThan(wide);
  });

  it("lays the long fixture out over at least five pages at the e2e width", () => {
    view.load(LONG);
    view.zoom(1);
    view.layout(1000);
    expect(view.pageCount).toBeGreaterThanOrEqual(5);
  });

  it("returns a timemap whose entries have tstamp, and note-on ids", () => {
    view.load(SATB);
    const map = view.timemap();
    expect(map.length).toBeGreaterThan(0);
    for (const entry of map) expect(typeof entry.tstamp).toBe("number");
    expect(map.some((e) => (e.on ?? []).length > 0)).toBe(true);
  });

  it("marks where each bar starts in the timemap, for a playhead that follows bars", () => {
    view.load(SATB);
    const bars = view.timemap().filter((entry) => typeof entry.measureOn === "string");
    expect(bars.length).toBeGreaterThanOrEqual(4);
    expect(new Set(bars.map((entry) => entry.measureOn)).size).toBe(bars.length);
  });

  it("finds the page that holds a note, so a playhead can turn pages", () => {
    view.load(SATB);
    view.layout(1000);
    const first = view.timemap().find((entry) => (entry.on ?? []).length > 0)?.on?.[0] ?? "";
    const last = [...view.timemap()].reverse().find((entry) => (entry.on ?? []).length > 0)?.on?.[0] ?? "";
    expect(view.pageOf(first)).toBe(1);
    expect(view.pageOf(last)).toBe(view.pageCount);
    expect(view.pageOf("no-such-id")).toBe(1);
  });

  it("keeps MusicXML note colours in the SVG (comparer's annotated export)", () => {
    view.load(ANNOTATED);
    view.layout(1000);
    const pages = Array.from({ length: view.pageCount }, (_, i) => view.svg(i + 1)).join("");
    expect(pages).toMatch(/fill="#FF8800"/i);
  });

  it("rejects input that is not a score", () => {
    expect(() => view.load("not music")).toThrow(ScoreLoadError);
  });

  it("is the WASM ScoreRenderer: page() clamps and reports the page count", () => {
    const renderer: ScoreRenderer = view;
    expect(renderer.engine).toBe("wasm");
    view.load(LONG);
    view.zoom(1);
    view.layout(1000);
    const last = view.page(99);
    expect(last).toEqual({ svg: view.svg(view.pageCount), page: view.pageCount, pageCount: view.pageCount });
  });

  it("can be laid out before the first load, as openScore does", async () => {
    const fresh = await ScoreView.create();
    fresh.layout(700);
    fresh.load(LONG);
    expect(fresh.pageCount).toBeGreaterThanOrEqual(5);
  });

  it("throws the shared ScoreLoadError", () => {
    expect(ScoreLoadError).toBe(RendererScoreLoadError);
  });
});

describe("ScoreView with hostile score ids", () => {
  it.each([
    ["a double quote in a tied id", () => withDrawnIds(RICH, 'tie"')],
    ["an apostrophe in a part id", () => withPartIds(RICH, "'")],
  ])("draws a score with %s, which makes Verovio itself throw", (_name, score) => {
    expect(measureCount(pages(view, score()))).toBe(measureCount(pages(view, RICH)));
  });

  it.each(Object.entries(HOSTILE))("puts only safe, bounded, unique ids and class tokens in the SVG: %s", (_name, value) => {
    const svg = pages(view, withDrawnIds(RICH, value));

    const ids = attributeValues(svg, "id");
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id.length <= MAX_ID_LENGTH && [...id].every((c) => SAFE.has(c)), id.slice(0, 80)).toBe(true);
    for (const value of attributeValues(svg, "class")) {
      const tokens = value.split(" ");
      expect(tokens.length, value.slice(0, 80)).toBeLessThanOrEqual(4);
      for (const token of tokens) expect(token.length <= MAX_ID_LENGTH + 3 && [...token].every((c) => SAFE.has(c)), token.slice(0, 80)).toBe(true);
    }
  });

  it("lets no tie id add a measure class, so pages count bars right", () => {
    expect(measureCount(pages(view, withDrawnIds(RICH, " measure staff note ")))).toBe(measureCount(pages(view, RICH)));
  });

  it("keeps the timemap and pageOf consistent with the drawn ids", () => {
    // No repeats: Verovio names the notes of a repeat's second pass apart in the timemap.
    const svg = pages(view, withDrawnIds(LONG, "n'<&"));
    const ids = new Set(attributeValues(svg, "id"));
    const notes = view.timemap().flatMap((entry) => entry.on ?? []);
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) expect(ids.has(note), note).toBe(true);
    expect(view.pageOf(notes.at(-1)!)).toBe(view.pageCount);
  });

  it("rejects markup it cannot read without handing it to Verovio", () => {
    expect(() => view.load('<score-partwise><note id="a b/></score-partwise>')).toThrow(ScoreLoadError);
    expect(measureCount(pages(view, RICH))).toBeGreaterThan(0);
  });
});

describe("Verovio itself (why ScoreView rewrites ids)", () => {
  it("throws on a double quote in a tied id and still reads the next score on the same toolkit", async () => {
    const toolkit = new VerovioToolkit(await createVerovioModule());

    // Verovio 6.5.0 reads an apostrophe in a part id; a double quote in a tied id still throws,
    // now when the page is drawn.
    expect(() => {
      toolkit.loadData(withDrawnIds(RICH, 'tie"'));
      toolkit.renderToSVG(1);
    }).toThrow();
    expect(toolkit.loadData(RICH)).toBeTruthy();
    expect(measureCount(toolkit.renderToSVG(1))).toBeGreaterThan(0);
  });
});
