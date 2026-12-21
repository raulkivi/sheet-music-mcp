// The CSS a score may carry, as an allow-list. Verovio writes one style element per page: rules
// scoped to the page id that set font weight and style, the stroke color of every path (staff
// lines, stems and bar lines have only a stroke width) and the cursor colors; render-mcp's
// default output adds an @font-face with the text font inline as data. Anything else is dropped:
// properties outside the list, values with characters or functions outside the lists, at-rules
// other than @font-face, selectors with characters outside the list, and rules not scoped to a
// root svg of the score (`#<id> ...`, as Verovio writes them; kept as `svg#<id> ...`, so they
// cannot match a page element that shares the id). The input is text with
// character references already decoded; nothing here touches the DOM.

/** Properties a declaration may set, in a style attribute or a style rule. */
export const CSS_PROPERTIES: ReadonlySet<string> = new Set([
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "opacity", "color",
  "font-family", "font-size", "font-style", "font-weight", "font-variant", "font-stretch",
  "text-anchor", "dominant-baseline", "alignment-baseline", "baseline-shift", "letter-spacing",
  "word-spacing", "text-decoration", "writing-mode", "white-space", "visibility", "display", "overflow",
  "clip-path", "clip-rule", "mask", "marker-start", "marker-mid", "marker-end", "stop-color",
  "stop-opacity", "transform", "transform-origin", "transform-box", "paint-order", "vector-effect",
  "shape-rendering", "text-rendering",
]);

// @font-face: only an inline font (src) and the descriptors Verovio writes next to it.
const FONT_FACE_PROPERTIES: ReadonlySet<string> = new Set(["font-family", "font-style", "font-weight", "font-display", "src"]);
// Functions a value may call. url() only with an internal reference (`#id`): it is the one that fetches.
const CSS_FUNCTIONS: ReadonlySet<string> = new Set([
  "rgb", "rgba", "hsl", "hsla", "url", "translate", "translatex", "translatey", "scale", "scalex", "scaley",
  "rotate", "matrix", "skewx", "skewy",
]);
// No colon (so no scheme), backslash (no escapes), at sign, braces, semicolon or angle brackets.
const VALUE_PUNCTUATION = "#.,%+-_()'\"/! \t\n\r\f";
const SELECTOR_PUNCTUATION = "#.,_-*>+~:()[]= \t\n\r\f";
const DATA_PUNCTUATION = "+/=;,:.-_";
const FONT_DATA_TYPES = ["data:font/", "data:application/font-woff2", "data:application/font-woff", "data:application/x-font-woff"];

const isAlphanumeric = (character: string): boolean => {
  const code = character.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
};
const isIdentifierCharacter = (character: string): boolean => isAlphanumeric(character) || character === "-";
const onlyCharacters = (text: string, punctuation: string): boolean => [...text].every((c) => isAlphanumeric(c) || punctuation.includes(c));

/** `text` without one pair of surrounding quotes and the space around them. */
function unquoted(text: string): string {
  const trimmed = text.trim();
  const first = trimmed[0];
  return (first === "'" || first === '"') && trimmed.endsWith(first) && trimmed.length > 1 ? trimmed.slice(1, -1).trim() : trimmed;
}

/** The name of the function whose parenthesis opens at `open`; empty for a plain parenthesis. */
function functionName(text: string, open: number): string {
  let start = open;
  while (start > 0 && isIdentifierCharacter(text[start - 1] as string)) start--;
  return text.slice(start, open).toLowerCase();
}

function functionAllowed(text: string, open: number): boolean {
  const name = functionName(text, open);
  if (name === "") return true;
  if (!CSS_FUNCTIONS.has(name)) return false;
  if (name !== "url") return true;
  const close = text.indexOf(")", open);
  return close !== -1 && unquoted(text.slice(open + 1, close)).startsWith("#");
}

/**
 * Whether a CSS value is safe to keep: only listed characters, closed strings, and calls of listed
 * functions (url() with `#id` only). An empty value is allowed; it sets nothing.
 */
export function cssValueAllowed(value: string): boolean {
  let quote = "";
  for (let at = 0; at < value.length; at++) {
    const character = value[at] as string;
    if (!isAlphanumeric(character) && !VALUE_PUNCTUATION.includes(character)) return false;
    if (quote) {
      if (character === quote) quote = "";
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === "(" && !functionAllowed(value, at)) {
      return false;
    }
  }
  return quote === "";
}

/** `text` split at `separator` where it is outside strings and parentheses. */
function splitOutside(text: string, separator: string): string[] {
  const pieces: string[] = [];
  let quote = "";
  let depth = 0;
  let start = 0;
  for (let at = 0; at < text.length; at++) {
    const character = text[at] as string;
    if (quote) {
      if (character === quote) quote = "";
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === "(") {
      depth++;
    } else if (character === ")") {
      depth = Math.max(0, depth - 1);
    } else if (character === separator && depth === 0) {
      pieces.push(text.slice(start, at));
      start = at + 1;
    }
  }
  pieces.push(text.slice(start));
  return pieces;
}

const skipSpace = (text: string, from: number): number => {
  let at = from;
  while (at < text.length && " \t\n\r\f".includes(text[at] as string)) at++;
  return at;
};

function inlineFont(argument: string): boolean {
  const target = unquoted(argument);
  const lower = target.toLowerCase();
  return FONT_DATA_TYPES.some((type) => lower.startsWith(type)) && onlyCharacters(target, DATA_PUNCTUATION);
}

function formatAllowed(argument: string): boolean {
  const name = unquoted(argument);
  return name.length > 0 && [...name].every(isIdentifierCharacter);
}

/** An @font-face src: one or more `url(<inline font data>)`, each with an optional `format(name)`. */
function fontSourceAllowed(value: string): boolean {
  let at = 0;
  for (;;) {
    at = skipSpace(value, at);
    if (value.slice(at, at + 4).toLowerCase() !== "url(") return false;
    const close = value.indexOf(")", at);
    if (close === -1 || !inlineFont(value.slice(at + 4, close))) return false;
    at = skipSpace(value, close + 1);
    if (value.slice(at, at + 7).toLowerCase() === "format(") {
      const end = value.indexOf(")", at);
      if (end === -1 || !formatAllowed(value.slice(at + 7, end))) return false;
      at = skipSpace(value, end + 1);
    }
    if (at >= value.length) return true;
    if (value[at] !== ",") return false;
    at++;
  }
}

/** One `property: value` declaration, re-written as `property:value`; empty when it is not allowed. */
function cleanDeclaration(text: string, properties: ReadonlySet<string>): string {
  const colon = text.indexOf(":");
  if (colon === -1) return "";
  const property = text.slice(0, colon).trim().toLowerCase();
  const value = text.slice(colon + 1).trim();
  if (!properties.has(property) || value === "") return "";
  const allowed = property === "src" ? fontSourceAllowed(value) : cssValueAllowed(value);
  return allowed ? `${property}:${value}` : "";
}

/** The allowed declarations of a style attribute or rule body, joined with `;`. */
export function cleanDeclarations(text: string, properties: ReadonlySet<string> = CSS_PROPERTIES): string {
  return splitOutside(text, ";")
    .map((declaration) => cleanDeclaration(declaration, properties))
    .filter((declaration) => declaration !== "")
    .join(";");
}

function cleanFontFace(body: string): string {
  const declarations = cleanDeclarations(body, FONT_FACE_PROPERTIES);
  const hasSource = declarations.split(";").some((declaration) => declaration.startsWith("src:"));
  return hasSource ? `@font-face{${declarations}}` : "";
}

const selectorAllowed = (selector: string): boolean => selector !== "" && onlyCharacters(selector, SELECTOR_PUNCTUATION);

/** Whether an id can scope style rules: a plain CSS name, so `#id` means exactly that id. */
export const scopeIdAllowed = (id: string): boolean => /^[A-Za-z_][\w-]*$/.test(id);

/**
 * One selector scoped to a root svg: `#<id>` and then whitespace or the end, written as
 * `svg#<id> ...`; undefined otherwise. A sibling combinator right after the id (`#id ~ p`,
 * `#id + p`) would reach outside the score, so it is refused.
 */
function scopedSelector(selector: string, scopes: ReadonlySet<string>): string | undefined {
  if (!selector.startsWith("#")) return undefined;
  let end = 1;
  while (end < selector.length && !" \t\n\r\f".includes(selector[end] as string)) end++;
  const id = selector.slice(1, end);
  const rest = selector.slice(end).trim();
  if (!scopes.has(id) || rest.startsWith("+") || rest.startsWith("~")) return undefined;
  return rest ? `svg#${id} ${rest}` : `svg#${id}`;
}

/** A selector list with every selector scoped; undefined when any one is not. */
function scopedSelectorList(list: string, scopes: ReadonlySet<string>): string | undefined {
  const selectors = splitOutside(list, ",").map((selector) => scopedSelector(selector.trim(), scopes));
  return selectors.every((selector) => selector !== undefined) ? selectors.join(", ") : undefined;
}

function cleanRule(prelude: string, body: string, scopes: ReadonlySet<string>): string {
  if (prelude.toLowerCase() === "@font-face") return cleanFontFace(body);
  // Any other at-rule fails here: the at sign is not a selector character.
  if (!selectorAllowed(prelude)) return "";
  const selectors = scopedSelectorList(prelude, scopes);
  const declarations = cleanDeclarations(body);
  return selectors && declarations ? `${selectors}{${declarations}}` : "";
}

function withoutComments(css: string): string {
  let out = "";
  let at = 0;
  for (let open = css.indexOf("/*"); open !== -1; open = css.indexOf("/*", at)) {
    out += css.slice(at, open);
    const close = css.indexOf("*/", open + 2);
    if (close === -1) return out;
    at = close + 2;
  }
  return out + css.slice(at);
}

/** The index of the brace that closes the block opened at `open`; the text length if none does. */
function blockEnd(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return at;
  }
  return text.length;
}

/**
 * A style sheet with only allowed rules, written compactly as `selector{property:value;...}`.
 * `scopes` are the ids of the score's root svg elements (see scopedSelector).
 * Statements without a block (`@import ...;`, `@charset ...;`) are dropped, and so is text
 * after the last block. Text with a backslash is dropped whole: a CSS escape can spell any name.
 */
export function cleanStyleSheet(css: string, scopes: ReadonlySet<string>): string {
  if (css.includes("\\")) return "";
  const text = withoutComments(css);
  let out = "";
  let at = 0;
  for (let open = text.indexOf("{", at); open !== -1; open = text.indexOf("{", at)) {
    const close = blockEnd(text, open);
    const statements = splitOutside(text.slice(at, open), ";");
    out += cleanRule((statements.at(-1) as string).trim(), text.slice(open + 1, close), scopes);
    at = close + 1;
  }
  return out;
}
