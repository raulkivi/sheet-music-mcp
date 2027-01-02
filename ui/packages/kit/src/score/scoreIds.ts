// Ids in a score as the in-page Verovio may read them and the SVG may carry them; the page's
// counterpart of render-mcp's score_ids.py (FR-3d there).
//
// Verovio copies the `id` of a measure, note, accidental or tie end into the SVG `id` of what it
// draws, and a tie end's id into a `class` token (`id-<id>`), as written: quotes, markup, spaces
// (extra class names such as `measure`, which the pages count), page ids such as `score`, hidden
// Unicode or thousands of characters. It also builds XPath queries from tie ids, so a `"` in a
// tied id makes Verovio throw (before 6.5.0 a `'` in a part id did too). `withSafeIds` rewrites
// the ids first:
//
// - a drawn id (every `id` except those that name a part or an instrument) becomes `ID_PREFIX`
//   plus its characters from [A-Za-z0-9_-], at most `MAX_KEPT` of them, made unique with -2, -3,
//   ... A drawn id already in that form (as render-mcp writes it) is kept when it is unique, so a
//   score that came through render-mcp, or through this function, passes through unchanged;
// - a part or instrument id is kept when it is already safe ([A-Za-z0-9_-], at most
//   `MAX_ID_LENGTH`), so the part ids the pages use stay valid; otherwise it is rewritten the same
//   way, alike wherever it is named. These ids are not drawn.
//
// Verovio writes every reference in the SVG and the timemap from these ids itself, so links, the
// timemap and `pageOf` stay consistent; no page looks up an SVG element by a score's own id.
//
// Only the `id` attributes change, spliced into the text; a score that needs no change is returned
// as the same string. The scan is a small strict tokenizer with indexOf (as parts.ts and
// sanitizeSvg.ts do), not a pattern over the score, so it runs the same in Node tests and in the
// page. Markup it cannot read (an unclosed tag, comment or value, an unquoted value) is a
// ScoreLoadError: the text never reaches Verovio unchecked.

import { ScoreLoadError } from "./ScoreRenderer.ts";

export const ID_PREFIX = "mx-";
export const MAX_KEPT = 32;
/** Prefix, kept characters and a uniqueness suffix ("-" and up to 12 digits). */
export const MAX_ID_LENGTH = ID_PREFIX.length + MAX_KEPT + 13;

const SAFE = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-");
/** Elements whose id names a part or an instrument (an ID or a reference to one), not a drawn object. */
const KEYED = new Set([
  "score-part",
  "part",
  "score-instrument",
  "instrument",
  "midi-instrument",
  "midi-device",
  "play",
  "instrument-change",
  "instrument-link",
]);
const WHITESPACE = " \t\n\r";
/** Characters that end a tag or attribute name. */
const NAME_END = " \t\n\r/>=<\"'";
const REFERENCES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const allSafe = (value: string): boolean => [...value].every((character) => SAFE.has(character));
const isSafeKey = (value: string): boolean => value.length > 0 && value.length <= MAX_ID_LENGTH && allSafe(value);
const isSafeDrawn = (value: string): boolean =>
  value.startsWith(ID_PREFIX) && value.length > ID_PREFIX.length && value.length <= MAX_ID_LENGTH && allSafe(value);

/** One `id="..."` of the score. */
interface IdAttribute {
  element: string;
  /** The value as written, between the quotes. */
  raw: string;
  /** The value the XML stands for: references decoded, whitespace normalized. */
  value: string;
  /** Span of the whole attribute, from its name to its closing quote. */
  start: number;
  end: number;
}

function unreadable(what: string): never {
  throw new ScoreLoadError(`The score is not well-formed XML (${what}).`);
}

/** An attribute value as the XML parser reads it (character and the five named references). */
function decodeValue(raw: string): string {
  let text = "";
  let from = 0;
  for (;;) {
    const amp = raw.indexOf("&", from);
    const literal = (amp < 0 ? raw.slice(from) : raw.slice(from, amp)).replaceAll("\r\n", " ");
    for (const character of literal) text += WHITESPACE.includes(character) ? " " : character;
    if (amp < 0) return text;
    const semicolon = raw.indexOf(";", amp);
    const name = semicolon < 0 ? "" : raw.slice(amp + 1, semicolon);
    text += referenceText(name) ?? (semicolon < 0 ? raw.slice(amp) : raw.slice(amp, semicolon + 1));
    if (semicolon < 0) return text;
    from = semicolon + 1;
  }
}

function referenceText(name: string): string | undefined {
  if (name in REFERENCES) return REFERENCES[name];
  if (!name.startsWith("#")) return undefined;
  const hex = name.startsWith("#x");
  const digits = name.slice(hex ? 2 : 1);
  const code = Number.parseInt(digits, hex ? 16 : 10);
  if (digits.length === 0 || !Number.isFinite(code) || code > 0x10ffff) return undefined;
  return String.fromCodePoint(code);
}

/** The id attributes of `xml` in document order; throws ScoreLoadError on markup it cannot read. */
class IdScanner {
  readonly found: IdAttribute[] = [];
  private at = 0;

  constructor(private readonly xml: string) {}

  scan(): IdAttribute[] {
    for (;;) {
      const open = this.xml.indexOf("<", this.at);
      if (open < 0) return this.found;
      this.at = open;
      this.markup();
    }
  }

  private markup(): void {
    const { xml, at } = this;
    if (xml.startsWith("<!--", at)) this.skipPast("-->", at + 4, "an unclosed comment");
    else if (xml.startsWith("<![CDATA[", at)) this.skipPast("]]>", at + 9, "an unclosed CDATA section");
    else if (xml.startsWith("<?", at)) this.skipPast("?>", at + 2, "an unclosed processing instruction");
    else if (xml.startsWith("<!DOCTYPE", at)) this.documentType(at + 9);
    else if (xml.startsWith("</", at)) this.skipPast(">", at + 2, "an unclosed end tag");
    else this.startTag();
  }

  private skipPast(mark: string, from: number, what: string): void {
    const index = this.xml.indexOf(mark, from);
    if (index < 0) unreadable(what);
    this.at = index + mark.length;
  }

  /** Skips the document type, its internal subset with quoted literals and comments included. */
  private documentType(from: number): void {
    const { xml } = this;
    let depth = 0;
    this.at = from;
    while (this.at < xml.length) {
      const character = xml[this.at]!;
      if (character === '"' || character === "'") this.skipPast(character, this.at + 1, "an unclosed literal");
      else if (xml.startsWith("<!--", this.at)) this.skipPast("-->", this.at + 4, "an unclosed comment");
      else if (character === ">" && depth === 0) {
        this.at += 1;
        return;
      } else {
        if (character === "[") depth += 1;
        if (character === "]") depth -= 1;
        this.at += 1;
      }
    }
    unreadable("an unclosed document type");
  }

  private name(what: string): string {
    const { xml } = this;
    const start = this.at;
    const first = xml[start];
    if (first === undefined || first === "!" || first === "?" || NAME_END.includes(first)) unreadable(what);
    while (this.at < xml.length && !NAME_END.includes(xml[this.at]!)) this.at += 1;
    return xml.slice(start, this.at);
  }

  private skipSpace(): boolean {
    const start = this.at;
    while (WHITESPACE.includes(this.xml[this.at] ?? "x")) this.at += 1;
    return this.at > start;
  }

  private startTag(): void {
    const { xml } = this;
    this.at += 1;
    const element = this.name("a stray '<'");
    for (;;) {
      const spaced = this.skipSpace();
      const character = xml[this.at];
      if (character === ">") {
        this.at += 1;
        return;
      }
      if (character === "/" && xml[this.at + 1] === ">") {
        this.at += 2;
        return;
      }
      if (character === undefined || !spaced) unreadable(`an unclosed or malformed <${element}> tag`);
      this.attribute(element);
    }
  }

  private attribute(element: string): void {
    const { xml } = this;
    const start = this.at;
    const name = this.name(`a malformed attribute in <${element}>`);
    this.skipSpace();
    if (xml[this.at] !== "=") unreadable(`an attribute without a value in <${element}>`);
    this.at += 1;
    this.skipSpace();
    const quote = xml[this.at];
    if (quote !== '"' && quote !== "'") unreadable(`an unquoted attribute value in <${element}>`);
    const close = xml.indexOf(quote, this.at + 1);
    if (close < 0) unreadable(`an unclosed attribute value in <${element}>`);
    const raw = xml.slice(this.at + 1, close);
    if (raw.includes("<")) unreadable(`markup in an attribute value of <${element}>`);
    this.at = close + 1;
    if (name === "id") this.found.push({ element, raw, value: decodeValue(raw), start, end: this.at });
  }
}

/** Unique safe ids; each stem remembers its next suffix, so duplicates cost no rescans. */
class IdAllocator {
  private readonly used = new Set<string>();
  private readonly next = new Map<string, number>();

  has(value: string): boolean {
    return this.used.has(value);
  }

  keep(value: string): string {
    this.used.add(value);
    return value;
  }

  fresh(value: string): string {
    const kept = [...value].filter((character) => SAFE.has(character)).slice(0, MAX_KEPT).join("");
    const stem = ID_PREFIX + (kept || "id");
    let number = this.next.get(stem) ?? 1;
    let candidate = number === 1 ? stem : `${stem}-${number}`;
    while (this.used.has(candidate)) {
      number += 1;
      candidate = `${stem}-${number}`;
    }
    this.next.set(stem, number);
    return this.keep(candidate);
  }
}

/** The new id of each id attribute, in order (see the file comment). */
function newIds(found: readonly IdAttribute[]): string[] {
  const ids = new IdAllocator();
  const keyed = new Map<string, string>();
  const keptDrawn = new Set<IdAttribute>();
  // Kept ids are claimed first, so no rewritten id can take one.
  for (const id of found) {
    if (KEYED.has(id.element) && isSafeKey(id.value)) keyed.set(id.value, ids.keep(id.value));
  }
  for (const id of found) {
    if (!KEYED.has(id.element) && isSafeDrawn(id.value) && !ids.has(id.value)) {
      ids.keep(id.value);
      keptDrawn.add(id);
    }
  }
  return found.map((id) => {
    if (!KEYED.has(id.element)) return keptDrawn.has(id) ? id.value : ids.fresh(id.value);
    let key = keyed.get(id.value);
    if (key === undefined) {
      key = ids.fresh(id.value);
      keyed.set(id.value, key);
    }
    return key;
  });
}

/**
 * `xml` with safe ids (see the file comment); `xml` itself when no id needs to change. Throws
 * ScoreLoadError when the markup cannot be read.
 */
export function withSafeIds(xml: string): string {
  const found = new IdScanner(xml).scan();
  const ids = newIds(found);
  const pieces: string[] = [];
  let from = 0;
  found.forEach((id, index) => {
    const value = ids[index]!;
    if (value === id.raw) return;
    pieces.push(xml.slice(from, id.start), `id="${value}"`);
    from = id.end;
  });
  if (pieces.length === 0) return xml;
  pieces.push(xml.slice(from));
  return pieces.join("");
}
