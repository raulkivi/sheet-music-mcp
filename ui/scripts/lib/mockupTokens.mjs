// Pure-ish text operations for the *.dc.html mockups under docs/design/interactive: each board
// copy must carry the same token CSS as the kit, so embed it in a known style block and report drift.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Non-greedy so only the first closing tag ends the block; the id position is fixed by convention.
const TOKENS_STYLE = /<style id="kannel-tokens">[\s\S]*?<\/style>/;
const HEAD_TAG = /<head\b[^>]*>/i;

// Rules the kit scopes to :root; a board frame nested in <body> needs the same values under its own
// attribute, so they are re-emitted with the :root prefix dropped.
const FRAME_RULES = [/:root(\[data-theme="dark"\]\s*\{[^}]*\})/, /:root(\[data-touch="true"\]\s*\{[^}]*\})/];

const frameScoped = (css) => FRAME_RULES.map((re) => css.match(re)?.[1]).filter(Boolean);

/** The block placed inside the style element; trailing newlines trimmed for idempotency. */
const block = (css) => {
  const kit = css.replace(/\n+$/, "");
  const copies = frameScoped(css);
  const frames = copies.length ? `\n\n/* Frame-scoped copies for nested artboards (generated). */\n${copies.join("\n")}` : "";
  return `\n${kit}${frames}\n`;
};

/** Returns html with the kannel-tokens style body replaced by css, inserted after <head> if absent. */
export function embedTokens(html, css) {
  // A replacer function keeps "$" sequences in css literal.
  if (TOKENS_STYLE.test(html)) return html.replace(TOKENS_STYLE, () => `<style id="kannel-tokens">${block(css)}</style>`);
  const head = html.match(HEAD_TAG);
  if (!head) throw new Error("embedTokens: no <head> opening tag to insert the token block after");
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}\n<style id="kannel-tokens">${block(css)}</style>${html.slice(at)}`;
}

/** Basenames of *.dc.html in dir whose embedded tokens differ from css (missing counts as differing). */
export function boardsOutOfDate(dir, css) {
  const stale = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".dc.html")).sort()) {
    const html = readFileSync(join(dir, name), "utf8");
    if (embedTokens(html, css) !== html) stale.push(name);
  }
  return stale;
}
