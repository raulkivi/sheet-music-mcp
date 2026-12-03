// SMuFL text-font glyphs to Unicode musical symbols, for hosts whose CSP blocks `data:` fonts.
// Verovio draws tempo-mark notes with a woff2 it embeds as a `data:` @font-face, which the MCP
// Apps default CSP (`default-src 'none'`) refuses. Mirrors render-mcp's `smufl_text.py`; both read
// the same table (`smufl-text-map.json`). Pure string work, no DOM.

import table from "./smufl-text-map.json" with { type: "json" };

const FONT_FACE = /@font-face\s*\{[^}]*\}\s*/g;
// The glyph run Verovio emits: a tspan that sets the text font family.
const TEXT_RUN = /(<tspan\b[^>]*?\bfont-family=")Leipzig(")([^>]*>)([^<]*)/g;

const fromHex = (hex: string): string => hex.split(/\s+/).map((cp) => String.fromCodePoint(parseInt(cp, 16))).join("");

const GLYPHS = new Map(table.glyphs.map((g) => [fromHex(g.from), fromHex(g.to)]));

/** `svg` without the embedded text font, its glyphs as Unicode in the system font. */
export function toSystemText(svg: string): string {
  return svg.replace(FONT_FACE, "").replace(TEXT_RUN, (_m, head: string, quote: string, rest: string, text: string) => {
    const mapped = Array.from(text, (c) => GLYPHS.get(c) ?? c).join("");
    return `${head}${table.fontFamily}${quote}${rest}${mapped}`;
  });
}
