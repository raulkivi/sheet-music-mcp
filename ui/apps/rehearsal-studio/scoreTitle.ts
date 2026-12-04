// Which name the Studio shows for a score (COACH-05, Coach decision Q5): the library name first,
// and the MusicXML title as a subtitle only when it adds something. Pure: no DOM. Titles keep
// every character (Estonian õ, ä, ö, ü, š, ž included); only runs of whitespace become one space.

export interface ScoreTitle {
  title: string;
  /** The score's own title, when it differs from the library name; else null. */
  subtitle: string | null;
}

const PLACEHOLDERS = new Set(["", "untitled", "untitled score", "title", "score", "work title", "movement title"]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** The score's `movement-title`, else its `work-title`; null when it has neither. */
export function musicXmlTitle(xml: string): string | null {
  return textOf(xml, "movement-title") ?? textOf(xml, "work-title");
}

function textOf(xml: string, tag: string): string | null {
  const open = xml.indexOf(`<${tag}>`);
  if (open < 0) return null;
  const start = open + tag.length + 2;
  const end = xml.indexOf(`</${tag}>`, start);
  if (end < 0) return null;
  const text = clean(decode(xml.slice(start, end)));
  return text === "" ? null : text;
}

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

const clean = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The comparison key: case, whitespace and punctuation ignored; letters, diacritics and digits kept. */
export function normalizeTitle(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const meaningful = (text: string | null | undefined): text is string =>
  text !== null && text !== undefined && !PLACEHOLDERS.has(normalizeTitle(text));

/** Library name first; the score's title as the subtitle only when it says something else. */
export function scoreTitle(libraryName: string | undefined, xmlTitle: string | null): ScoreTitle {
  const name = libraryName === undefined ? "" : clean(libraryName);
  if (name === "") {
    return { title: meaningful(xmlTitle) ? clean(xmlTitle) : "Untitled score", subtitle: null };
  }
  const subtitle = meaningful(xmlTitle) && normalizeTitle(xmlTitle) !== normalizeTitle(name) ? clean(xmlTitle) : null;
  return { title: name, subtitle };
}
