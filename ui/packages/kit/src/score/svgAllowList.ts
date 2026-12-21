// The SVG elements and attributes a score may carry, as allow-lists. Derived from what Verovio
// writes (svg, g, defs, desc, title, style, path, use, ellipse, text, tspan and their attributes,
// checked against every MusicXML fixture by test/sanitize-svg-fixtures.test.ts) plus the drawing
// elements a score renderer may reasonably add: none of them runs, embeds or fetches. Names are
// matched without regard to case and written back in their SVG spelling.
import { CSS_PROPERTIES } from "./cssAllowList.ts";

const ELEMENTS = [
  "svg", "g", "defs", "symbol", "use", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "title", "desc", "style", "clipPath", "mask", "linearGradient", "radialGradient", "stop",
  // Links only to `#id` (see linkAllowed); inline raster images only.
  "image", "a",
];

/** Every element name the sanitizer keeps, in its SVG spelling. */
export const ALLOWED_ELEMENT_NAMES: readonly string[] = ELEMENTS;

const byLowerCase = (names: readonly string[]): ReadonlyMap<string, string> => new Map(names.map((name) => [name.toLowerCase(), name]));
const ELEMENT_NAMES = byLowerCase(ELEMENTS);

/** The SVG spelling of an allowed element name; undefined for every other element. */
export const allowedElement = (name: string): string | undefined => ELEMENT_NAMES.get(name.toLowerCase());

/**
 * How an allowed attribute's value is checked: `text` is kept as it is (it is never read as CSS or
 * a link), `css` must be a safe CSS value, `link` must be an internal reference, and `style`
 * keeps only its allowed declarations.
 */
export type AttributeKind = "text" | "css" | "link" | "style";

const TEXT_ATTRIBUTES = ["id", "class", "lang", "xml:lang", "xml:space", "version", "type", "role", "xmlns"];
const GEOMETRY_ATTRIBUTES = [
  "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "fr", "dx", "dy", "rotate", "d",
  "points", "pathLength", "width", "height", "viewBox", "preserveAspectRatio", "gradientUnits",
  "gradientTransform", "spreadMethod", "offset", "clipPathUnits", "maskUnits", "maskContentUnits",
  "textLength", "lengthAdjust", "refX", "refY",
];
type AllowedAttribute = { name: string; kind: AttributeKind };
const entry = (name: string, kind: AttributeKind): [string, AllowedAttribute] => [name.toLowerCase(), { name, kind }];
// Presentation attributes are the CSS properties of the same name.
const ATTRIBUTE_KINDS: ReadonlyMap<string, AllowedAttribute> = new Map([
  ...TEXT_ATTRIBUTES.map((name) => entry(name, "text")),
  ...[...GEOMETRY_ATTRIBUTES, ...CSS_PROPERTIES].map((name) => entry(name, "css")),
  entry("href", "link"),
  entry("xlink:href", "link"),
  entry("style", "style"),
]);
// ARIA and data attributes hold text for scripts and assistive technology, never a link or CSS;
// namespace declarations (xmlns:xlink) are inert in HTML.
const TEXT_PREFIXES = ["aria-", "data-", "xmlns:"];

const isLowerAlphanumericOrHyphen = (character: string): boolean => /^[a-z0-9-]$/.test(character);

function prefixedTextAttribute(lower: string): string | undefined {
  const prefix = TEXT_PREFIXES.find((p) => lower.startsWith(p));
  if (!prefix) return undefined;
  const rest = lower.slice(prefix.length);
  return rest !== "" && [...rest].every(isLowerAlphanumericOrHyphen) ? lower : undefined;
}

/** The SVG spelling and check of an allowed attribute; undefined for every other attribute. */
export function attributeKind(name: string): AllowedAttribute | undefined {
  const lower = name.toLowerCase();
  const listed = ATTRIBUTE_KINDS.get(lower);
  if (listed) return listed;
  const prefixed = prefixedTextAttribute(lower);
  return prefixed ? { name: prefixed, kind: "text" } : undefined;
}

const INLINE_IMAGE = /^data:image\/(png|jpe?g|gif|webp)[;,]/;

/**
 * Whether a link may stay: an internal reference (`#id`) anywhere, and inline raster data on an
 * image. `link` is what the browser reads: references decoded, whitespace and controls removed, lower case.
 */
export const linkAllowed = (element: string, link: string): boolean => link.startsWith("#") || (element === "image" && INLINE_IMAGE.test(link));
