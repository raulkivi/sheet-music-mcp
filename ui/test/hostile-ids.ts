// Scores with hostile ids, for the safe-id tests in Vitest and Playwright: the cases of
// render-mcp's tests/test_score_ids.py. Ids are added by scanning tags with indexOf, so the
// builders need no XML parser and no pattern over the score.

import { readFileSync } from "node:fs";

/** Has measures, notes, accidentals and ties: every kind of id Verovio copies into the SVG. */
export const RICH = readFileSync(
  new URL("../../tests/fixtures/scores/satb12_c_minor_44_all_features.musicxml", import.meta.url),
  "utf8",
);

export const HOSTILE: Readonly<Record<string, string>> = {
  "double quote": 'a"b',
  apostrophe: "a'b",
  "angle brackets": "<script>x</script>&amp;",
  javascript: "javascript:alert(1)",
  whitespace: " a measure\tstaff\n",
  long: "A".repeat(5000),
  "page id": "score",
  "renderer id": "E050-x1",
  "non-ascii": "\u00e9\u4e2d\u0416",
  "hidden unicode": "a\u200b\u202e\ufeffb",
  empty: "",
};

/** Elements whose id names a part or an instrument and is not drawn. */
export const KEYED = new Set(["score-part", "part", "score-instrument", "instrument", "midi-instrument", "midi-device"]);

export const SAFE_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

export const escapeAttribute = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

interface StartTag {
  /** Index just after the tag name. */
  nameEnd: number;
  name: string;
  /** Index of the closing `>`. */
  close: number;
}

/** The start tags of `xml` in order (not end tags, declarations, comments or instructions). */
function startTags(xml: string): StartTag[] {
  const tags: StartTag[] = [];
  let from = 0;
  for (;;) {
    const open = xml.indexOf("<", from);
    if (open < 0) return tags;
    const close = xml.indexOf(">", open);
    const first = xml.charAt(open + 1);
    if (close < 0) return tags;
    if (first !== "/" && first !== "!" && first !== "?") {
      let nameEnd = open + 1;
      while (nameEnd < close && !" \t\r\n/".includes(xml.charAt(nameEnd))) nameEnd++;
      tags.push({ nameEnd, name: xml.slice(open + 1, nameEnd), close });
    }
    from = close + 1;
  }
}

/** `xml` with `attribute(tag, index)` added after the name of every start tag it answers for. */
function withAttributes(xml: string, attribute: (tag: StartTag, index: number) => string | undefined): string {
  const pieces: string[] = [];
  let from = 0;
  startTags(xml).forEach((tag, index) => {
    const added = attribute(tag, index);
    if (added === undefined) return;
    pieces.push(xml.slice(from, tag.nameEnd), added);
    from = tag.nameEnd;
  });
  pieces.push(xml.slice(from));
  return pieces.join("");
}

const hasId = (xml: string, tag: StartTag): boolean => xml.slice(tag.nameEnd, tag.close).includes(" id=");

/** `xml` with `value` (made unique by an index) as the id of every drawn element that has none. */
export function withDrawnIds(xml: string, value: string): string {
  return withAttributes(xml, (tag, index) =>
    KEYED.has(tag.name) || hasId(xml, tag) ? undefined : ` id="${escapeAttribute(`${value}${index}`)}"`,
  );
}

/** `xml` with `ids` as the ids of its first measures, in order. */
export function withMeasureIds(xml: string, ids: readonly string[]): string {
  let next = 0;
  return withAttributes(xml, (tag) =>
    tag.name === "measure" && next < ids.length && !hasId(xml, tag) ? ` id="${escapeAttribute(ids[next++]!)}"` : undefined,
  );
}

/** `xml` with `suffix` added to every part id, in the part list and the parts. */
export function withPartIds(xml: string, suffix: string): string {
  const pieces: string[] = [];
  let from = 0;
  for (const tag of startTags(xml)) {
    if (tag.name !== "score-part" && tag.name !== "part") continue;
    const marker = xml.indexOf(' id="', tag.nameEnd);
    const end = xml.indexOf('"', marker + 5);
    if (marker < 0 || end > tag.close) continue;
    pieces.push(xml.slice(from, end), escapeAttribute(suffix));
    from = end;
  }
  pieces.push(xml.slice(from));
  return pieces.join("");
}

/** The id attribute values of `xml` as written; the builders and the rewrite quote them with `"`. */
export function writtenIds(xml: string): string[] {
  const ids: string[] = [];
  let from = 0;
  for (;;) {
    const marker = xml.indexOf(' id="', from);
    if (marker < 0) return ids;
    const end = xml.indexOf('"', marker + 5);
    ids.push(xml.slice(marker + 5, end));
    from = end + 1;
  }
}

/** The id of every start tag named `name`, in order (as written). */
export function idsOf(xml: string, name: string): (string | undefined)[] {
  return startTags(xml)
    .filter((tag) => tag.name === name)
    .map((tag) => {
      const text = xml.slice(tag.nameEnd, tag.close);
      const marker = text.indexOf(' id="');
      return marker < 0 ? undefined : text.slice(marker + 5, text.indexOf('"', marker + 5));
    });
}
