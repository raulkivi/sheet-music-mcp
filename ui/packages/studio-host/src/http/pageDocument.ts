// The Studio page as the host serves it: the built, self-contained dist/rehearsal-studio.html with
// this run's session token in a meta element. The page reads the token once and removes the
// element. The inline scripts' hashes go into the page's Content-Security-Policy.

import { createHash } from "node:crypto";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";

export const SESSION_META_NAME = STUDIO_WIRE.sessionMeta;

const HEAD = /<head(\s[^>]*)?>/i;
const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/** The page with `<meta name="sheet-music-studio-session" content="<token>">` first in its head. */
export function withSessionToken(html: string, token: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("The session token must be URL-safe base64.");
  const head = HEAD.exec(html);
  if (head === null) throw new Error("The Studio page has no head element.");
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}<meta name="${SESSION_META_NAME}" content="${token}">${html.slice(at)}`;
}

/** CSP source expressions ('sha256-...') for every inline script of the page. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    if (/\ssrc\s*=/i.test(match[1] ?? "")) continue;
    hashes.push(`'sha256-${createHash("sha256").update(match[2] ?? "", "utf8").digest("base64")}'`);
  }
  return hashes;
}
