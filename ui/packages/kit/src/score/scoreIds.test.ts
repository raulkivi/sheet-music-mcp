import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ID_PREFIX, MAX_ID_LENGTH, withSafeIds } from "./scoreIds.ts";
import { ScoreLoadError } from "./ScoreRenderer.ts";
import {
  HOSTILE,
  KEYED,
  RICH,
  SAFE_CHARACTERS,
  escapeAttribute,
  idsOf,
  withDrawnIds,
  withPartIds,
  writtenIds,
} from "../../../../test/hostile-ids.ts";

const SATB = readFileSync(new URL("../../../../test/fixtures/satb-4bars.musicxml", import.meta.url), "utf8");
const SAFE = new Set(SAFE_CHARACTERS);
const isSafe = (value: string): boolean => value.length > 0 && [...value].every((character) => SAFE.has(character));

/** The ids of every start tag of `xml` that is not keyed (part, instrument). */
const drawnIds = (xml: string): string[] =>
  ["score-partwise", "measure", "note", "pitch", "tied", "tie", "accidental", "work", "direction"].flatMap((name) =>
    idsOf(xml, name).filter((id): id is string => id !== undefined),
  );

describe("withSafeIds", () => {
  it("returns a score without drawn ids and with safe part ids unchanged", () => {
    expect(withSafeIds(SATB)).toBe(SATB);
    expect(withSafeIds(RICH)).toBe(RICH);
  });

  it("returns text without markup unchanged", () => {
    expect(withSafeIds("X:1\nK:C\nCDEF|")).toBe("X:1\nK:C\nCDEF|");
  });

  it.each(Object.entries(HOSTILE))("gives drawn ids the prefix and only safe characters: %s", (_name, value) => {
    const safe = withSafeIds(withDrawnIds(RICH, value));

    const ids = drawnIds(safe);
    expect(ids.length).toBeGreaterThan(100);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id.startsWith(ID_PREFIX), id).toBe(true);
      expect(isSafe(id) && id.length <= MAX_ID_LENGTH, id.slice(0, 80)).toBe(true);
    }
    expect(writtenIds(safe).every(isSafe)).toBe(true);
  });

  it.each(Object.entries(HOSTILE))("is idempotent: a rewritten score passes through unchanged: %s", (_name, value) => {
    const once = withSafeIds(withDrawnIds(RICH, value));

    expect(withSafeIds(once)).toBe(once);
  });

  it("keeps drawn ids already in the safe form, as render-mcp writes them", () => {
    const score = withDrawnIds(SATB, `${ID_PREFIX}n`).replace(`id="${ID_PREFIX}n1"`, `id="${ID_PREFIX}n-2"`);

    expect(withSafeIds(score)).toBe(score);
  });

  it("makes duplicate drawn ids unique", () => {
    const score = SATB.split("<note>").join('<note id="same">').replace("<measure ", `<measure id="${ID_PREFIX}same-2" `);

    const ids = drawnIds(withSafeIds(score));
    expect(ids).toContain(`${ID_PREFIX}same`);
    expect(ids).toContain(`${ID_PREFIX}same-2`);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("rewrites many duplicates quickly", () => {
    const score = `<score-partwise>${'<note id="n"/>'.repeat(20000)}</score-partwise>`;
    const started = performance.now();

    expect(new Set(writtenIds(withSafeIds(score))).size).toBe(20000);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("maps an escaped id to the value it stands for", () => {
    expect(withSafeIds('<score-partwise><measure id="m&lt;1&gt;"/></score-partwise>')).toBe(
      `<score-partwise><measure id="${ID_PREFIX}m1"/></score-partwise>`,
    );
  });

  it("keeps safe part and instrument ids", () => {
    const keyed = (xml: string) => [...KEYED].map((name) => idsOf(xml, name));

    expect(keyed(withSafeIds(withDrawnIds(RICH, "x")))).toEqual(keyed(RICH));
  });

  it.each(["'", '"', "<x>", " ", "\u200b", "\u00e9"])("rewrites an unsafe part id alike in the part list and the part: %j", (suffix) => {
    const safe = withSafeIds(withPartIds(SATB, suffix));

    const listed = idsOf(safe, "score-part");
    expect(idsOf(safe, "part")).toEqual(listed);
    expect(new Set(listed).size).toBe(4);
    expect(listed.every((id) => id !== undefined && isSafe(id))).toBe(true);
  });

  it("rewrites an unsafe part id alike however the score escapes it", () => {
    const score = SATB.replace('<score-part id="P1">', '<score-part id="P&apos;1">').replace('<part id="P1">', "<part id=\"P'1\">");

    const safe = withSafeIds(score);
    expect(idsOf(safe, "part")[0]).toBe(idsOf(safe, "score-part")[0]);
    expect(idsOf(safe, "part")[0]).toBe(`${ID_PREFIX}P1`);
  });

  it("rewrites an unsafe instrument id alike wherever it is named", () => {
    const score = RICH.replaceAll('id="I2"', 'id="I&apos;2"');
    expect(score).not.toBe(RICH);

    const safe = withSafeIds(score);
    const named = [...idsOf(safe, "score-instrument"), ...idsOf(safe, "midi-instrument")];
    expect(named.every((id) => id !== undefined && isSafe(id))).toBe(true);
    expect(new Set(named).size).toBe(4);
  });

  it("never gives a drawn id a kept part id", () => {
    const score = SATB.replaceAll('id="P1"', `id="${ID_PREFIX}P1"`).replace("<measure ", '<measure id="P1" ');

    const ids = writtenIds(withSafeIds(score));
    expect(ids.filter((id) => id === `${ID_PREFIX}P1`)).toHaveLength(2);
    expect(new Set(ids).size).toBe(ids.length - 4);
  });

  it("rewrites single-quoted ids and leaves other attributes alone", () => {
    const score = "<score-partwise><note default-x='1' id='a\"b' xml:id='x y' idref=\"q r\"/></score-partwise>";

    expect(withSafeIds(score)).toBe(
      `<score-partwise><note default-x='1' id="${ID_PREFIX}ab" xml:id='x y' idref="q r"/></score-partwise>`,
    );
  });

  it("does not read ids inside comments, CDATA, instructions or the document type", () => {
    const head =
      '<?xml version="1.0"?>\n<!DOCTYPE score-partwise [<!ENTITY q "<note id=\'x y\'>"> <!-- ] > \' --> ]>' +
      "<!-- <note id='a b'> --><?pi <note id='c d'> ?>";
    const score = `${head}<score-partwise><![CDATA[<note id='e f'>]]><note id="g h"/></score-partwise>`;

    expect(withSafeIds(score)).toBe(`${head}<score-partwise><![CDATA[<note id='e f'>]]><note id="${ID_PREFIX}gh"/></score-partwise>`);
  });

  it.each([
    ["an unclosed comment", '<score-partwise><!-- <note id="a b"/></score-partwise>'],
    ["an unclosed tag", '<score-partwise><note id="a b"'],
    ["an unclosed attribute value", '<score-partwise><note id="a b/></score-partwise>'],
    ["an attribute without a value", '<score-partwise><note id/></score-partwise>'],
    ["an unquoted attribute value", "<score-partwise><note id=a/></score-partwise>"],
    ["markup in an attribute value", '<score-partwise><note id="<x"/></score-partwise>'],
    ["a stray less-than sign", "<score-partwise>< note/></score-partwise>"],
    ["an unknown declaration", "<!ELEMENT x ANY><score-partwise/>"],
  ])("rejects %s as an unreadable score", (_name, score) => {
    expect(() => withSafeIds(score)).toThrow(ScoreLoadError);
  });

  it("escapes nothing it did not rewrite", () => {
    const score = `<score-partwise><work-title>a &amp; b</work-title><note id="${escapeAttribute("n<1>")}"/></score-partwise>`;

    expect(withSafeIds(score)).toBe(`<score-partwise><work-title>a &amp; b</work-title><note id="${ID_PREFIX}n1"/></score-partwise>`);
  });
});
