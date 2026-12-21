// The one way score SVG reaches the DOM. The SVG comes from Verovio in the page or from a server
// tool, and a host or server could hand over something else, so it is rebuilt before innerHTML
// sees it, keeping only what is known to be safe (UIP-6):
// - elements on the allow-list (svgAllowList.ts); every other element goes with its content;
// - attributes on the allow-list: never an event handler, links only to `#id` (and inline raster
//   data on image), CSS values only with listed characters and functions (cssAllowList.ts);
// - style elements and attributes only with allowed rules and declarations; style rules only when
//   scoped to the id of a root svg of this document (collected over the whole document first);
// - comments, doctypes and processing instructions dropped, CDATA kept as escaped text.
// Every tag is written again with quoted values, and `<` and `>` are escaped inside them, so what
// the browser parses is what was checked. No DOM needed: it is a small tokenizer, so it runs the
// same in Node tests and in the page.
import { decodeReferences, hasUnknownReference } from "./characterReferences.ts";
import { cleanDeclarations, cleanStyleSheet, cssValueAllowed, scopeIdAllowed } from "./cssAllowList.ts";
import { allowedElement, attributeKind, linkAllowed } from "./svgAllowList.ts";

const WHITESPACE = " \t\n\r\f";
const isSpace = (character: string | undefined): boolean => character !== undefined && WHITESPACE.includes(character);
const isNameStart = (character: string | undefined): boolean => character !== undefined && /^[A-Za-z_]$/.test(character);
const isNameCharacter = (character: string | undefined): boolean => character !== undefined && /^[\w:.-]$/.test(character);
// Characters that end an attribute name, as in the browser's tokenizer (plus the quotes and `<`).
const isAttributeNameCharacter = (character: string | undefined): boolean => character !== undefined && !isSpace(character) && !"=/>\"'<".includes(character);

const escapeText = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// `<` and `>` are escaped too: outside the SVG namespace the browser reads style, title, textarea and
// similar elements as raw text that ends at the first matching end tag, even inside a quoted value.
const quote = (value: string): string => `"${value.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"`;
// For a value built from decoded text: every markup character escaped.
const quoteDecoded = (value: string): string => quote(value.replace(/&/g, "&amp;"));

/** What a browser would see in a link value: references decoded, whitespace and control characters gone, lowercase. */
const effectiveLink = (value: string): string => decodeReferences(value).replace(/[\u0000-\u0020\u007f-\u009f]/g, "").toLowerCase();

/** The attribute as it is written out, or undefined when it is not allowed on `element`. */
function cleanAttribute(element: string, name: string, value: string): string | undefined {
  const allowed = attributeKind(name);
  if (!allowed) return undefined;
  const written = `${allowed.name}=${quote(value)}`;
  if (allowed.kind === "text") return written;
  if (allowed.kind === "link") return linkAllowed(element, effectiveLink(value)) ? written : undefined;
  const text = decodeReferences(value);
  if (text.includes("\\") || hasUnknownReference(text)) return undefined;
  if (allowed.kind === "css") return cssValueAllowed(text) ? written : undefined;
  const declarations = cleanDeclarations(text);
  return declarations ? `style=${quoteDecoded(declarations)}` : undefined;
}

/**
 * A style element's text with only the allowed rules. In SVG the browser decodes character
 * references in style text, so they are decoded before the check and the result is escaped again.
 */
function cleanStyleText(source: string, scopes: ReadonlySet<string>): string {
  const css = decodeReferences(source);
  return hasUnknownReference(css) ? "" : escapeText(cleanStyleSheet(css, scopes));
}

/** The index just after the name that starts at `from`; `from` itself when no name starts there. */
function nameEnd(source: string, from: number): number {
  if (!isNameStart(source[from])) return from;
  let at = from + 1;
  while (isNameCharacter(source[at])) at++;
  return at;
}

type Attribute = { name: string; value: string };
type Tag = { name: string; attributes: Attribute[]; selfClosing: boolean; end: number };

/** One attribute value starting at `from`: quoted or bare; undefined when a quote never closes. */
function readValue(source: string, from: number): { value: string; end: number } | undefined {
  const mark = source[from];
  if (mark === '"' || mark === "'") {
    const close = source.indexOf(mark, from + 1);
    return close === -1 ? undefined : { value: source.slice(from + 1, close), end: close + 1 };
  }
  let at = from;
  while (at < source.length && !isSpace(source[at]) && source[at] !== ">" && source[at] !== "<") at++;
  return { value: source.slice(from, at), end: at };
}

/**
 * The start tag at `from` (`<name ...>`); undefined when it is malformed. A `<` outside a quoted
 * value ends the attempt at once: reading on to the end of the text for every unfinished tag would
 * take time that grows with the square of the input.
 */
function readTag(source: string, from: number): Tag | undefined {
  const end = nameEnd(source, from + 1);
  if (end === from + 1) return undefined;
  const tag: Tag = { name: source.slice(from + 1, end), attributes: [], selfClosing: false, end };
  let at = end;
  for (;;) {
    while (isSpace(source[at])) at++;
    if (at >= source.length) return undefined;
    if (source[at] === ">") return { ...tag, end: at + 1 };
    if (source.startsWith("/>", at)) return { ...tag, selfClosing: true, end: at + 2 };
    if (source[at] === "<") return undefined;
    if (!isAttributeNameCharacter(source[at])) {
      at++;
      continue;
    }
    const nameStart = at;
    while (isAttributeNameCharacter(source[at])) at++;
    const name = source.slice(nameStart, at);
    let after = at;
    while (isSpace(source[after])) after++;
    if (source[after] !== "=") {
      tag.attributes.push({ name, value: "" });
      continue;
    }
    after++;
    while (isSpace(source[after])) after++;
    const value = readValue(source, after);
    if (!value) return undefined;
    tag.attributes.push({ name, value: value.value });
    at = value.end;
  }
}

/** The index just after the end tag that closes the element opened before `from`; the source length if it never closes. */
function skipElement(source: string, from: number, name: string): number {
  const lower = name.toLowerCase();
  let depth = 1;
  let at = from;
  for (let lt = source.indexOf("<", at); lt !== -1; lt = source.indexOf("<", at)) {
    const closing = source[lt + 1] === "/";
    const start = lt + (closing ? 2 : 1);
    const end = nameEnd(source, start);
    const same = end > start && source.slice(start, end).toLowerCase() === lower;
    at = lt + 1;
    if (!same) continue;
    if (closing) {
      const close = source.indexOf(">", end);
      if (close === -1) return source.length;
      at = close + 1;
      if (--depth === 0) return at;
      continue;
    }
    const tag = readTag(source, lt);
    if (tag && !tag.selfClosing) depth++;
    if (tag) at = tag.end;
  }
  return source.length;
}

/** The end of a markup declaration at `from` (`<!...>`, with an internal subset `[...]`). */
function declarationEnd(source: string, from: number): number {
  const close = source.indexOf(">", from);
  if (close === -1) return source.length;
  // Look for the subset bracket only up to the first ">", not through the rest of the text.
  const subset = source.slice(from, close).indexOf("[");
  if (subset === -1) return close + 1;
  const end = source.indexOf("]>", from + subset);
  return end === -1 ? source.length : end + 2;
}

/** The index after the `close` marker that ends a section opened at `from`; the source length if none does. */
function sectionEnd(source: string, from: number, close: string): number {
  const end = source.indexOf(close, from);
  return end === -1 ? source.length : end + close.length;
}

/** The id of a root svg start tag, when it can scope style rules. */
function scopeId(attributes: readonly Attribute[]): string | undefined {
  const id = attributes.find((a) => a.name.toLowerCase() === "id");
  const value = id === undefined ? "" : decodeReferences(id.value);
  return scopeIdAllowed(value) ? value : undefined;
}

/** `svg` with everything that is not known to be safe removed; the drawing itself is kept as it was. */
export function sanitizeSvg(svg: string): string {
  // Output pieces; a style element's text stays raw until the end, when every root svg id is known.
  const out: (string | { css: string })[] = [];
  const scopes = new Set<string>();
  let svgDepth = 0;
  let i = 0;
  // Inside a style element: its text is collected and cleaned as CSS once the document is read; tags
  // inside it are not CSS, so they are dropped with their content and the rules keep their order.
  let styleText: string | undefined;
  const emit = (text: string): void => {
    if (styleText === undefined) out.push(text);
    else styleText += text;
  };
  const endStyle = (): void => {
    out.push({ css: styleText ?? "" });
    styleText = undefined;
  };
  while (i < svg.length) {
    const lt = svg.indexOf("<", i);
    if (lt === -1) {
      emit(svg.slice(i));
      break;
    }
    emit(svg.slice(i, lt));
    i = lt;
    if (svg.startsWith("<!--", i)) {
      i = sectionEnd(svg, i + 4, "-->");
    } else if (svg.startsWith("<![CDATA[", i)) {
      const end = svg.indexOf("]]>", i + 9);
      emit(escapeText(svg.slice(i + 9, end === -1 ? svg.length : end)));
      i = end === -1 ? svg.length : end + 3;
    } else if (svg.startsWith("<?", i)) {
      i = sectionEnd(svg, i + 2, "?>");
    } else if (svg.startsWith("<!", i)) {
      i = declarationEnd(svg, i);
    } else if (svg.startsWith("</", i)) {
      const end = svg.indexOf(">", i);
      const name = svg.slice(i + 2, end === -1 ? svg.length : end).trim();
      i = end === -1 ? svg.length : end + 1;
      const element = nameEnd(name, 0) === name.length ? allowedElement(name) : undefined;
      if (styleText !== undefined && element !== "style") continue;
      if (styleText !== undefined) endStyle();
      if (element === "svg") svgDepth = Math.max(0, svgDepth - 1);
      if (element) out.push(`</${element}>`);
    } else {
      const tag = readTag(svg, i);
      if (!tag) {
        emit("&lt;");
        i += 1;
        continue;
      }
      i = tag.end;
      const element = styleText === undefined ? allowedElement(tag.name) : undefined;
      if (!element) {
        if (!tag.selfClosing) i = skipElement(svg, i, tag.name);
        continue;
      }
      const attributes = tag.attributes.map((a) => cleanAttribute(element, a.name, a.value)).filter((a) => a !== undefined);
      out.push(`<${element}${attributes.map((a) => ` ${a}`).join("")}${tag.selfClosing ? "/" : ""}>`);
      if (element === "style" && !tag.selfClosing) styleText = "";
      if (element !== "svg") continue;
      const id = svgDepth === 0 ? scopeId(tag.attributes) : undefined;
      if (id !== undefined) scopes.add(id);
      if (!tag.selfClosing) svgDepth++;
    }
  }
  if (styleText !== undefined) endStyle();
  return out.map((piece) => (typeof piece === "string" ? piece : cleanStyleText(piece.css, scopes))).join("");
}

/** Puts the sanitized SVG into `target`: the one place score markup is assigned to the DOM. */
export function setSvg(target: Element, svg: string): void {
  target.innerHTML = sanitizeSvg(svg);
}
