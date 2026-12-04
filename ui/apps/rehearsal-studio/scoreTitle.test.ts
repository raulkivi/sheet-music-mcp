import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { musicXmlTitle, normalizeTitle, scoreTitle } from "./scoreTitle.ts";

const SATB = readFileSync(new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url), "utf8");
const ESTONIAN = "Mu isamaa armas õ ä ö ü š ž";

describe("musicXmlTitle", () => {
  it("reads the work title of the fixture", () => {
    expect(musicXmlTitle(SATB)).toBe("Practice SATB");
  });

  it("prefers the movement title", () => {
    expect(
      musicXmlTitle(
        "<score-partwise><work><work-title>Requiem</work-title></work><movement-title>Lacrimosa</movement-title></score-partwise>",
      ),
    ).toBe("Lacrimosa");
  });

  it("falls back to the work title when the movement title is empty", () => {
    expect(
      musicXmlTitle("<score-partwise><work><work-title>Requiem</work-title></work><movement-title> </movement-title></score-partwise>"),
    ).toBe("Requiem");
  });

  it("passes non-ASCII titles through unchanged, written or as character references", () => {
    expect(musicXmlTitle(`<score-partwise><movement-title>${ESTONIAN}</movement-title></score-partwise>`)).toBe(ESTONIAN);
    expect(
      musicXmlTitle("<score-partwise><movement-title>&#245;&#xE4; &amp; &#353;</movement-title></score-partwise>"),
    ).toBe("õä & š");
  });

  it("collapses line breaks in a title to spaces", () => {
    expect(musicXmlTitle("<score-partwise><movement-title>Ave\n  verum</movement-title></score-partwise>")).toBe("Ave verum");
  });

  it("is null without a title", () => {
    expect(musicXmlTitle("<score-partwise/>")).toBeNull();
  });
});

describe("normalizeTitle", () => {
  it("ignores case, whitespace and punctuation but keeps letters with diacritics", () => {
    expect(normalizeTitle("  Ave,  Verum Corpus! ")).toBe("ave verum corpus");
    expect(normalizeTitle(ESTONIAN)).toBe("mu isamaa armas õ ä ö ü š ž");
    expect(normalizeTitle("õ")).toBe(normalizeTitle("õ"));
  });
});

describe("scoreTitle", () => {
  it("leads with the library name and shows a different score title as the subtitle", () => {
    expect(scoreTitle("Ave verum current", "Practice SATB")).toEqual({
      title: "Ave verum current",
      subtitle: "Practice SATB",
    });
  });

  it("hides a subtitle that matches after normalizing case, whitespace and punctuation", () => {
    expect(scoreTitle("Ave verum corpus", "AVE VERUM  CORPUS.")).toEqual({ title: "Ave verum corpus", subtitle: null });
    expect(scoreTitle("Ave verum corpus", "Ave, verum corpus")).toEqual({ title: "Ave verum corpus", subtitle: null });
  });

  it.each(["Untitled score", "Title", "untitled", "  TITLE  "])("hides the placeholder %j", (placeholder) => {
    expect(scoreTitle("Salve Regina", placeholder)).toEqual({ title: "Salve Regina", subtitle: null });
  });

  it("passes an Estonian title through unchanged", () => {
    expect(scoreTitle(ESTONIAN, null)).toEqual({ title: ESTONIAN, subtitle: null });
    expect(scoreTitle("Isamaa", ESTONIAN)).toEqual({ title: "Isamaa", subtitle: ESTONIAN });
  });

  it("uses the score title when the library has no name, and a plain name when neither does", () => {
    expect(scoreTitle(undefined, "Practice SATB")).toEqual({ title: "Practice SATB", subtitle: null });
    expect(scoreTitle(" ", "Untitled score")).toEqual({ title: "Untitled score", subtitle: null });
  });
});
