// The SVG sanitizer's allow-lists against every recorded score SVG in the repository (UIP-6): the
// Verovio pages of every MusicXML fixture (in the page's form, text font replaced, and in
// render-mcp's default form, text font embedded) and the SVG the test hosts and fixtures hand out.
// Sanitizing must lose nothing: the same elements, attributes, values and text, and the same style
// rules up to whitespace and the `svg` the sanitizer puts before each rule's scoping id.
import { readdirSync, readFileSync } from "node:fs";
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { beforeAll, describe, expect, it } from "vitest";
import { sanitizeSvg } from "../packages/kit/src/score/sanitizeSvg.ts";
import { ScoreView } from "../packages/kit/src/score/ScoreView.ts";
import { STUDIO_FIXTURES } from "../packages/kit/src/studio/fixtures.ts";
import { placeholderTools } from "./mock-host/tool-backends.ts";

const REPO = new URL("../../", import.meta.url);
const SCORE_FOLDERS = ["ui/test/fixtures", "tests/fixtures/scores", "pitch-mcp/tests/fixtures", "synth-mcp/tests/fixtures"];
const WIDTHS = [400, 1000];

const musicXmlFixtures = (): { name: string; xml: string }[] =>
  SCORE_FOLDERS.flatMap((folder) =>
    readdirSync(new URL(folder, REPO))
      .filter((file) => file.endsWith(".musicxml"))
      .map((file) => ({ name: `${folder}/${file}`, xml: readFileSync(new URL(`${folder}/${file}`, REPO), "utf8") })),
  );

type Token = { kind: "open" | "close" | "text" | "style"; value: string };

const isNameCharacter = (character: string): boolean => /[\w:.-]/.test(character);

/** Reads `name="value"` pairs up to the end of a tag; recorded score SVG quotes every value. */
function readAttributes(svg: string, from: number): { attributes: string[]; selfClosing: boolean; end: number } {
  const attributes: string[] = [];
  let at = from;
  for (;;) {
    while (svg[at] === " " || svg[at] === "\n" || svg[at] === "\t") at++;
    if (svg[at] === ">") return { attributes, selfClosing: false, end: at + 1 };
    if (svg.startsWith("/>", at)) return { attributes, selfClosing: true, end: at + 2 };
    const equals = svg.indexOf("=", at);
    const open = svg.indexOf('"', equals);
    const close = svg.indexOf('"', open + 1);
    attributes.push(`${svg.slice(at, equals).trim()}=${svg.slice(open, close + 1)}`);
    at = close + 1;
  }
}

/**
 * Score SVG as a list of tags and text runs; a style element's text without whitespace and final
 * semicolons, and with `svg#id` read as `#id` (the sanitizer writes each scoped selector that way).
 */
function tokens(svg: string): Token[] {
  const list: Token[] = [];
  let at = 0;
  let inStyle = false;
  while (at < svg.length) {
    const lt = svg.indexOf("<", at);
    const text = svg.slice(at, lt === -1 ? svg.length : lt);
    if (text && inStyle) list.push({ kind: "style", value: text.replace(/\s/g, "").replaceAll(";}", "}").replaceAll("svg#", "#") });
    else if (text) list.push({ kind: "text", value: text });
    if (lt === -1) break;
    if (svg[lt + 1] === "/") {
      const end = svg.indexOf(">", lt);
      const name = svg.slice(lt + 2, end).trim();
      list.push({ kind: "close", value: name });
      if (name === "style") inStyle = false;
      at = end + 1;
      continue;
    }
    let nameEnd = lt + 1;
    while (isNameCharacter(svg[nameEnd] ?? " ")) nameEnd++;
    const name = svg.slice(lt + 1, nameEnd);
    const tag = readAttributes(svg, nameEnd);
    list.push({ kind: "open", value: [name, ...tag.attributes].join(" ") });
    if (tag.selfClosing) list.push({ kind: "close", value: name });
    else if (name === "style") inStyle = true;
    at = tag.end;
  }
  return list;
}

function counts(list: Token[]): Record<string, number> {
  const tally: Record<string, number> = {};
  for (const token of list.filter((t) => t.kind === "open")) {
    const [name, ...attributes] = token.value.split(/ (?=[^ =]+=")/);
    tally[`<${name}>`] = (tally[`<${name}>`] ?? 0) + 1;
    for (const attribute of attributes) {
      const key = `${name} ${attribute.slice(0, attribute.indexOf("="))}`;
      tally[key] = (tally[key] ?? 0) + 1;
    }
  }
  return tally;
}

function expectNothingLost(name: string, svg: string): void {
  const before = tokens(svg);
  const after = tokens(sanitizeSvg(svg));
  expect(counts(after), name).toEqual(counts(before));
  expect(after, name).toEqual(before);
}

describe("sanitizeSvg on every recorded score SVG", () => {
  const scores = musicXmlFixtures();
  let view: ScoreView;
  let toolkit: VerovioToolkit;
  beforeAll(async () => {
    view = await ScoreView.create();
    toolkit = new VerovioToolkit(await createVerovioModule());
  });

  it("finds the fixtures it claims to check", () => {
    expect(scores.length).toBeGreaterThan(10);
    expect(scores.map((s) => s.name)).toContain("tests/fixtures/scores/satb12_c_minor_44_all_features.musicxml");
  });

  it("loses nothing from the page's Verovio output (text font replaced)", () => {
    for (const score of scores) {
      view.load(score.xml);
      for (const width of WIDTHS) {
        view.layout(width);
        for (let page = 1; page <= view.pageCount; page++) {
          const svg = view.svg(page);
          expectNothingLost(`${score.name} ${width}px page ${page}`, svg);
          const id = /<svg [^>]*id="([^"]+)"/.exec(svg)?.[1];
          expect(sanitizeSvg(svg), score.name).toContain(`svg#${id} g.ending, svg#${id} g.fing`);
        }
      }
    }
  });

  it("loses nothing from render-mcp's default output (text font embedded as data)", () => {
    let fontFaces = 0;
    for (const score of scores) {
      expect(toolkit.loadData(score.xml), score.name).toBeTruthy();
      for (let page = 1; page <= toolkit.getPageCount(); page++) {
        const svg = toolkit.renderToSVG(page);
        expectNothingLost(`${score.name} page ${page}`, svg);
        if (!svg.includes("@font-face")) continue;
        fontFaces++;
        expect(sanitizeSvg(svg)).toContain("@font-face{font-family:'Leipzig';src:url(data:application/font-woff2;");
      }
    }
    expect(fontFaces).toBeGreaterThan(0);
  });

  it("loses nothing from the SVG the test hosts and fixtures hand out", async () => {
    const placeholder = await placeholderTools.callTool({ name: "render_page_svg", arguments: { musicxml: "<score-partwise/>", page: 1, width_px: 800, zoom: 1, text_font: "system" } });
    const recorded = JSON.parse(readFileSync(new URL("fixtures/contracts/render-mcp/render_page_svg.json", import.meta.url), "utf8"));
    const studio = STUDIO_FIXTURES.filter((f) => f.tool === "render_page_svg").map((f) => (f.data as { svg: string }).svg);
    const pages = [(placeholder.structuredContent as { svg: string }).svg, recorded.structuredContent.svg as string, ...studio];
    expect(studio.length).toBeGreaterThan(0);
    for (const svg of pages) expectNothingLost(svg.slice(0, 60), svg);
  });
});
