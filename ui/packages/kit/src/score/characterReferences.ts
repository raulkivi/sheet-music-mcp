// Character references as the browser decodes them in SVG attribute values and style text, so
// the sanitizer checks the text the browser will act on. Only the names a score could use are
// known; text that still holds another named reference is refused by the callers.

const NAMED_REFERENCES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", colon: ":", tab: "\t", newline: "\n" };
// A named character reference decodeReferences does not know (the browser knows them all, and
// `&lpar;` is `(`).
const UNKNOWN_NAMED_REFERENCE = /&[a-z][a-z0-9]*;/i;

/** `text` with numeric references and the known named ones decoded. */
export function decodeReferences(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return NAMED_REFERENCES[body.toLowerCase()] ?? whole;
  });
}

/** Whether decoded text still holds a named reference that decodeReferences does not know. */
export const hasUnknownReference = (text: string): boolean => UNKNOWN_NAMED_REFERENCE.test(text);
