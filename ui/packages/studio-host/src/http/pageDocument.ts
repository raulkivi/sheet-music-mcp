// The Studio page as the host serves it: the built, self-contained dist/rehearsal-studio.html with
// this run's session token in a meta element. The page reads the token once and removes the
// element. The inline scripts' hashes go into the page's Content-Security-Policy.

import { createHash } from "node:crypto";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";

export const SESSION_META_NAME = STUDIO_WIRE.sessionMeta;

// The page is scanned with indexOf, not regular expressions: one pass, no backtracking. Only
// ASCII letters are lowered, so every offset in the lowered copy is the same in the page (a full
// toLowerCase() turns some characters into two code units and shifts what follows).

const TAG_NAME_END = /[\s/>]/;

/** The text with A-Z lowered and every other character as it is: same length, same offsets. */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/** Index of the next `<name` (or `</name`) that is a whole tag name, or -1. `lower` is lower case. */
function findTag(lower: string, opening: string, from: number): number {
  for (let at = lower.indexOf(opening, from); at !== -1; at = lower.indexOf(opening, at + 1)) {
    const next = lower.charAt(at + opening.length);
    if (next !== "" && TAG_NAME_END.test(next)) return at;
  }
  return -1;
}

/**
 * Index of the first `<head` outside comments, or -1; also -1 when a comment before it never ends,
 * so the token is never put where the browser would not see it.
 */
function findHead(lower: string): number {
  let head = findTag(lower, "<head", 0);
  let from = 0;
  while (head !== -1) {
    const comment = lower.indexOf("<!--", from);
    if (comment === -1 || comment > head) return head;
    // "<!-->" and "<!--->" end where they start, as browsers read them.
    const commentEnd = lower.indexOf("-->", comment + 2);
    if (commentEnd === -1) return -1;
    from = commentEnd + 3;
    if (head < from) head = findTag(lower, "<head", from);
  }
  return -1;
}

/** The page with `<meta name="sheet-music-studio-session" content="<token>">` first in its head. */
export function withSessionToken(html: string, token: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("The session token must be URL-safe base64.");
  const lower = asciiLower(html);
  const start = findHead(lower);
  const close = start === -1 ? -1 : lower.indexOf(">", start);
  if (close === -1) throw new Error("The Studio page has no head element.");
  const at = close + 1;
  return `${html.slice(0, at)}<meta name="${SESSION_META_NAME}" content="${token}">${html.slice(at)}`;
}

/** CSP source expressions ('sha256-...') for every inline script of the page. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const lower = asciiLower(html);
  let from = 0;
  for (;;) {
    const start = findTag(lower, "<script", from);
    if (start === -1) break;
    const tagClose = lower.indexOf(">", start);
    if (tagClose === -1) break;
    const endTag = findTag(lower, "</script", tagClose + 1);
    if (endTag === -1) break;
    const endClose = lower.indexOf(">", endTag);
    if (endClose === -1) break;
    from = endClose + 1;
    if (/\ssrc\s*=/i.test(html.slice(start + "<script".length, tagClose))) continue;
    hashes.push(`'sha256-${createHash("sha256").update(html.slice(tagClose + 1, endTag), "utf8").digest("base64")}'`);
  }
  return hashes;
}
